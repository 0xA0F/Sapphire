#!/usr/bin/env python3
"""Lightweight, zero-dependency HTTPS sync server for Sapphire Notes Vault.

Intended to sit behind Nginx (e.g. `location ^~ /sapphire-sync/ { proxy_pass http://127.0.0.1:8787/; }`).
All endpoints except `/health` require `Authorization: Bearer <token>`.
"""

import hashlib
import hmac
import json
import os
import posixpath
import shutil
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

DATA_ROOT = Path(os.environ.get("SAPPHIRE_SYNC_DATA", "/var/lib/sapphire-sync")).resolve()
VAULT_DIR = DATA_ROOT / "vault"
DELETED_DIR = DATA_ROOT / "deleted"
TOMBSTONES_FILE = DATA_ROOT / "tombstones.json"
TOKEN_FILE = Path(os.environ.get("SAPPHIRE_SYNC_TOKEN_FILE", "/etc/sapphire-sync/token"))
HOST = os.environ.get("SAPPHIRE_SYNC_HOST", "127.0.0.1")
PORT = int(os.environ.get("SAPPHIRE_SYNC_PORT", "8787"))
MAX_FILE_BYTES = int(os.environ.get("SAPPHIRE_SYNC_MAX_BYTES", str(50 * 1024 * 1024)))
DELETED_RETENTION_DAYS = 30

LOCK = threading.Lock()
IGNORED_EXACT = {
    ".sapphire/local-ui.json",
    ".sapphire/local-sync.json",
    ".DS_Store",
    "Thumbs.db",
    "desktop.ini",
    ".stignore",
}
IGNORED_TOP_DIRS = {"backups", "note_images", ".stfolder", ".git", "node_modules"}


def load_token() -> str:
    env_tok = os.environ.get("SAPPHIRE_SYNC_TOKEN", "").strip()
    if env_tok:
        return env_tok
    if TOKEN_FILE.exists():
        return TOKEN_FILE.read_text("utf-8").strip()
    raise RuntimeError(f"Sync token not found in {TOKEN_FILE} or SAPPHIRE_SYNC_TOKEN")


TOKEN = load_token()


def normalize_rel_path(raw: str) -> str | None:
    if not raw or "\x00" in raw or "\\" in raw:
        return None
    s = raw.strip().lstrip("/")
    if not s or len(s) > 512:
        return None
    norm = posixpath.normpath(s)
    if norm in ("", ".", "..") or norm.startswith("../") or "/../" in norm or norm.startswith("/"):
        return None
    parts = norm.split("/")
    if any(p in ("", ".", "..") for p in parts):
        return None
    base = parts[-1]
    if is_ignored(norm, parts, base):
        return None
    return norm


def is_ignored(norm: str, parts: list[str] | None = None, base: str | None = None) -> bool:
    if parts is None:
        parts = norm.split("/")
    if base is None:
        base = parts[-1]
    if norm in IGNORED_EXACT:
        return True
    if parts[0] in IGNORED_TOP_DIRS:
        return True
    if parts[0] == "user_notes.db" or base.startswith("user_notes.db"):
        return True
    if base in (".DS_Store", "Thumbs.db", "desktop.ini", ".stignore") or base.startswith("._"):
        return True
    if ".sapphire.tmp-" in base:
        return True
    return False


_SHA_CACHE: dict[str, tuple[int, int, str]] = {}


def sha256_file(path: Path) -> str:
    st = path.stat()
    key = str(path)
    cached = _SHA_CACHE.get(key)
    if cached and cached[0] == st.st_size and cached[1] == st.st_mtime_ns:
        return cached[2]
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    digest = h.hexdigest()
    _SHA_CACHE[key] = (st.st_size, st.st_mtime_ns, digest)
    return digest


def read_tombstones() -> dict[str, int]:
    try:
        if TOMBSTONES_FILE.exists():
            data = json.loads(TOMBSTONES_FILE.read_text("utf-8"))
            if isinstance(data, dict):
                return {str(k): int(v) for k, v in data.items()}
    except Exception:
        pass
    return {}


def write_tombstones(data: dict[str, int]) -> None:
    TOMBSTONES_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = TOMBSTONES_FILE.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), "utf-8")
    os.replace(tmp, TOMBSTONES_FILE)


def purge_old_deleted() -> None:
    if not DELETED_DIR.exists():
        return
    cutoff = time.time() - DELETED_RETENTION_DAYS * 86400
    for child in DELETED_DIR.iterdir():
        try:
            if child.stat().st_mtime < cutoff:
                if child.is_dir():
                    shutil.rmtree(child)
                else:
                    child.unlink()
        except Exception:
            pass


def build_manifest() -> dict:
    files = []
    VAULT_DIR.mkdir(parents=True, exist_ok=True)
    for root, dirs, filenames in os.walk(VAULT_DIR):
        rel_root = Path(root).relative_to(VAULT_DIR).as_posix()
        if rel_root == ".":
            dirs[:] = [d for d in dirs if d not in IGNORED_TOP_DIRS]
        for fn in filenames:
            rel = fn if rel_root == "." else f"{rel_root}/{fn}"
            parts = rel.split("/")
            if is_ignored(rel, parts, fn):
                continue
            full = VAULT_DIR / rel
            if not full.is_file():
                continue
            try:
                st = full.stat()
                files.append({
                    "path": rel,
                    "size": st.st_size,
                    "mtimeMs": int(st.st_mtime * 1000),
                    "sha256": sha256_file(full),
                })
            except OSError:
                continue
    files.sort(key=lambda x: x["path"])
    return {
        "files": files,
        "tombstones": read_tombstones(),
        "serverTimeMs": int(time.time() * 1000),
    }


def safe_resolve(rel: str) -> Path | None:
    target = (VAULT_DIR / rel).resolve()
    try:
        target.relative_to(VAULT_DIR)
    except ValueError:
        return None
    return target


def cleanup_empty_parents(path: Path) -> None:
    cur = path.parent
    while cur != VAULT_DIR:
        try:
            if cur.exists() and not any(cur.iterdir()):
                cur.rmdir()
                cur = cur.parent
            else:
                break
        except OSError:
            break


class Handler(BaseHTTPRequestHandler):
    server_version = "SapphireSync/1.0"

    def log_message(self, fmt: str, *args) -> None:
        # Keep logs concise and never print query tokens/headers
        sys.stderr.write(f"[sapphire-sync] {self.command} {urlparse(self.path).path} {args[1] if len(args) > 1 else ''}\n")

    def send_json(self, code: int, payload: dict) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def require_auth(self) -> bool:
        auth = self.headers.get("Authorization", "")
        if not auth.startswith("Bearer "):
            self.send_json(401, {"error": "missing bearer token"})
            return False
        provided = auth[7:].strip()
        if not hmac.compare_digest(provided, TOKEN):
            self.send_json(401, {"error": "invalid token"})
            return False
        return True

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path in ("/health", "/v1/health"):
            return self.send_json(200, {"ok": True, "service": "sapphire-sync"})
        if not self.require_auth():
            return
        if parsed.path == "/v1/manifest":
            with LOCK:
                return self.send_json(200, build_manifest())
        if parsed.path == "/v1/file":
            q = parse_qs(parsed.query)
            rel = normalize_rel_path((q.get("path") or [""])[0])
            if not rel:
                return self.send_json(400, {"error": "invalid path"})
            target = safe_resolve(rel)
            if not target or not target.is_file():
                return self.send_json(404, {"error": "not found"})
            try:
                digest = sha256_file(target)
                st = target.stat()
                data = target.read_bytes()
            except OSError:
                return self.send_json(404, {"error": "not found"})
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Sapphire-Sha256", digest)
            self.send_header("X-Sapphire-Mtime", str(int(st.st_mtime * 1000)))
            self.end_headers()
            self.wfile.write(data)
            return
        self.send_json(404, {"error": "unknown endpoint"})

    def do_PUT(self) -> None:
        parsed = urlparse(self.path)
        if not self.require_auth():
            return
        if parsed.path != "/v1/file":
            return self.send_json(404, {"error": "unknown endpoint"})
        q = parse_qs(parsed.query)
        rel = normalize_rel_path((q.get("path") or [""])[0])
        if not rel:
            return self.send_json(400, {"error": "invalid path"})
        target = safe_resolve(rel)
        if not target:
            return self.send_json(400, {"error": "invalid path"})
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return self.send_json(400, {"error": "invalid content-length"})
        if length < 0 or length > MAX_FILE_BYTES:
            return self.send_json(413, {"error": "file too large"})

        body = self.rfile.read(length) if length > 0 else b""
        new_sha = hashlib.sha256(body).hexdigest()
        base_sha = self.headers.get("X-Sapphire-Base-Sha256", "").strip()
        mtime_hdr = self.headers.get("X-Sapphire-Mtime", "").strip()

        with LOCK:
            if target.is_file():
                cur_sha = sha256_file(target)
                if cur_sha == new_sha:
                    st = target.stat()
                    return self.send_json(200, {
                        "path": rel,
                        "sha256": cur_sha,
                        "size": st.st_size,
                        "mtimeMs": int(st.st_mtime * 1000),
                        "unchanged": True,
                    })
                if base_sha and base_sha != cur_sha:
                    return self.send_json(409, {
                        "error": "conflict",
                        "path": rel,
                        "serverSha256": cur_sha,
                    })

            target.parent.mkdir(parents=True, exist_ok=True)
            tmp = target.parent / f".{target.name}.sync-tmp-{os.getpid()}-{int(time.time() * 1000)}"
            tmp.write_bytes(body)
            os.replace(tmp, target)
            if mtime_hdr.isdigit():
                try:
                    t_sec = int(mtime_hdr) / 1000.0
                    # Clamp absurd future timestamps slightly
                    if 946684800 < t_sec < time.time() + 86400:
                        os.utime(target, (t_sec, t_sec))
                except OSError:
                    pass

            tomb = read_tombstones()
            if rel in tomb:
                del tomb[rel]
                write_tombstones(tomb)

            st = target.stat()
            return self.send_json(200, {
                "path": rel,
                "sha256": new_sha,
                "size": st.st_size,
                "mtimeMs": int(st.st_mtime * 1000),
            })

    def do_DELETE(self) -> None:
        parsed = urlparse(self.path)
        if not self.require_auth():
            return
        if parsed.path != "/v1/file":
            return self.send_json(404, {"error": "unknown endpoint"})
        q = parse_qs(parsed.query)
        rel = normalize_rel_path((q.get("path") or [""])[0])
        if not rel:
            return self.send_json(400, {"error": "invalid path"})
        target = safe_resolve(rel)
        if not target:
            return self.send_json(400, {"error": "invalid path"})
        base_sha = self.headers.get("X-Sapphire-Base-Sha256", "").strip()

        with LOCK:
            if target.is_file():
                cur_sha = sha256_file(target)
                if base_sha and base_sha != cur_sha:
                    return self.send_json(409, {
                        "error": "conflict",
                        "path": rel,
                        "serverSha256": cur_sha,
                    })
                stamp = time.strftime("%Y%m%d-%H%M%S", time.gmtime())
                backup_target = DELETED_DIR / stamp / rel
                backup_target.parent.mkdir(parents=True, exist_ok=True)
                shutil.move(str(target), str(backup_target))
                cleanup_empty_parents(target)

            tomb = read_tombstones()
            tomb[rel] = int(time.time() * 1000)
            # Prune tombstones older than 90 days
            cutoff_ms = int((time.time() - 90 * 86400) * 1000)
            tomb = {k: v for k, v in tomb.items() if v >= cutoff_ms}
            write_tombstones(tomb)
            return self.send_json(200, {"ok": True, "path": rel})


def main() -> None:
    VAULT_DIR.mkdir(parents=True, exist_ok=True)
    DELETED_DIR.mkdir(parents=True, exist_ok=True)
    purge_old_deleted()
    srv = ThreadingHTTPServer((HOST, PORT), Handler)
    sys.stderr.write(f"[sapphire-sync] listening on http://{HOST}:{PORT} vault={VAULT_DIR}\n")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
