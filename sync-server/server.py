#!/usr/bin/env python3
"""Lightweight, zero-dependency HTTPS sync server for Sapphire Notes Vault.

Intended to sit behind Nginx (e.g. `location ^~ /sapphire-sync/ { proxy_pass http://127.0.0.1:8787/; }`).
All endpoints except `/health` require `Authorization: Bearer <token>`.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import posixpath
import secrets
import shutil
import sys
import threading
import time
import unicodedata
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

DATA_ROOT = Path(os.environ.get("SAPPHIRE_SYNC_DATA", "/var/lib/sapphire-sync")).resolve()
VAULT_DIR = (DATA_ROOT / "vault").resolve()
DELETED_DIR = (DATA_ROOT / "deleted").resolve()
TOMBSTONES_FILE = DATA_ROOT / "tombstones.json"
TOKEN_FILE = Path(os.environ.get("SAPPHIRE_SYNC_TOKEN_FILE", "/etc/sapphire-sync/token"))
HOST = os.environ.get("SAPPHIRE_SYNC_HOST", "127.0.0.1")
PORT = int(os.environ.get("SAPPHIRE_SYNC_PORT", "8787"))
MAX_FILE_BYTES = int(os.environ.get("SAPPHIRE_SYNC_MAX_BYTES", str(50 * 1024 * 1024)))
DELETED_RETENTION_DAYS = 30
MAX_CONCURRENT_REQUESTS = int(os.environ.get("SAPPHIRE_SYNC_MAX_CONCURRENCY", "32"))
STREAM_CHUNK_BYTES = 65536

LOCK = threading.Lock()
CONCURRENCY_SEM = threading.BoundedSemaphore(MAX_CONCURRENT_REQUESTS)
_LAST_PURGE_TS = 0.0

IGNORED_EXACT = {
    ".sapphire/local-ui.json",
    ".sapphire/local-sync.json",
    ".sapphire/scratchpad.json",
    ".DS_Store",
    "Thumbs.db",
    "desktop.ini",
    ".stignore",
}
IGNORED_TOP_DIRS = {".trash", "backups", "note_images", ".stfolder", ".git", "node_modules"}


def load_token() -> str:
    env_tok = os.environ.get("SAPPHIRE_SYNC_TOKEN", "").strip()
    if env_tok:
        return env_tok
    if TOKEN_FILE.exists():
        return TOKEN_FILE.read_text("utf-8").strip()
    raise RuntimeError(f"Sync token not found in {TOKEN_FILE} or SAPPHIRE_SYNC_TOKEN")


TOKEN = load_token()
TOKEN_DIGEST = hashlib.sha256(TOKEN.encode("utf-8")).digest()


def normalize_rel_path(raw: str) -> str | None:
    if not raw or "\x00" in raw or "\\" in raw:
        return None
    s = unicodedata.normalize("NFC", raw).strip().lstrip("/")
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
    if ".sapphire.tmp-" in base or ".sync-tmp-" in base:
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
        for chunk in iter(lambda: f.read(STREAM_CHUNK_BYTES), b""):
            h.update(chunk)
    digest = h.hexdigest()
    _SHA_CACHE[key] = (st.st_size, st.st_mtime_ns, digest)
    return digest


def evict_sha_cache(path: Path) -> None:
    _SHA_CACHE.pop(str(path), None)


def read_tombstones() -> dict[str, int]:
    try:
        if TOMBSTONES_FILE.exists():
            data = json.loads(TOMBSTONES_FILE.read_text("utf-8"))
            if isinstance(data, dict):
                out: dict[str, int] = {}
                for k, v in data.items():
                    nk = unicodedata.normalize("NFC", str(k))
                    out[nk] = max(out.get(nk, 0), int(v))
                return out
    except Exception:
        pass
    return {}


def write_tombstones(data: dict[str, int]) -> None:
    TOMBSTONES_FILE.parent.mkdir(parents=True, exist_ok=True)
    tmp = TOMBSTONES_FILE.with_name(f"{TOMBSTONES_FILE.name}.sapphire.tmp-{secrets.token_hex(4)}")
    try:
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), "utf-8")
        os.replace(tmp, TOMBSTONES_FILE)
    except Exception:
        try:
            tmp.unlink(missing_ok=True)
        except OSError:
            pass
        raise


def purge_old_deleted(force: bool = False) -> None:
    global _LAST_PURGE_TS
    now = time.time()
    if not force and (now - _LAST_PURGE_TS) < 86400:
        return
    _LAST_PURGE_TS = now
    if not DELETED_DIR.exists():
        return
    cutoff = now - DELETED_RETENTION_DAYS * 86400
    for child in DELETED_DIR.iterdir():
        try:
            if child.stat().st_mtime < cutoff:
                if child.is_dir():
                    shutil.rmtree(child)
                else:
                    child.unlink()
        except Exception:
            pass


def safe_resolve(rel: str) -> Path | None:
    try:
        target = (VAULT_DIR / rel).resolve()
        target.relative_to(VAULT_DIR)
        return target
    except (ValueError, OSError):
        return None


def build_manifest() -> dict:
    files = []
    seen_paths: set[str] = set()
    VAULT_DIR.mkdir(parents=True, exist_ok=True)
    for root, dirs, filenames in os.walk(VAULT_DIR, followlinks=False):
        rel_root = Path(root).relative_to(VAULT_DIR).as_posix()
        if rel_root == ".":
            dirs[:] = [d for d in dirs if d not in IGNORED_TOP_DIRS and not (Path(root) / d).is_symlink()]
        else:
            dirs[:] = [d for d in dirs if not (Path(root) / d).is_symlink()]
        for fn in filenames:
            raw_rel = fn if rel_root == "." else f"{rel_root}/{fn}"
            rel = unicodedata.normalize("NFC", raw_rel)
            parts = rel.split("/")
            if is_ignored(rel, parts, parts[-1]):
                continue
            full = Path(root) / fn
            if full.is_symlink() or not full.is_file():
                continue
            resolved = safe_resolve(raw_rel)
            if not resolved:
                continue
            seen_paths.add(str(resolved))
            try:
                st = resolved.stat()
                files.append({
                    "path": rel,
                    "size": st.st_size,
                    "mtimeMs": int(st.st_mtime * 1000),
                    "sha256": sha256_file(resolved),
                })
            except OSError:
                continue
    # Prune stale _SHA_CACHE entries for deleted files
    for stale_key in list(_SHA_CACHE.keys()):
        if stale_key not in seen_paths:
            _SHA_CACHE.pop(stale_key, None)
    files.sort(key=lambda x: x["path"])
    return {
        "files": files,
        "tombstones": read_tombstones(),
        "serverTimeMs": int(time.time() * 1000),
    }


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
    server_version = "SapphireSync/1.1"
    timeout = 30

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
        provided_digest = hashlib.sha256(provided.encode("utf-8", "surrogateescape")).digest()
        if not hmac.compare_digest(provided_digest, TOKEN_DIGEST):
            self.send_json(401, {"error": "invalid token"})
            return False
        return True

    def do_GET(self) -> None:
        if not CONCURRENCY_SEM.acquire(blocking=False):
            return self.send_json(503, {"error": "server busy"})
        try:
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
                if not target:
                    return self.send_json(404, {"error": "not found"})
                with LOCK:
                    if target.is_symlink() or not target.is_file():
                        return self.send_json(404, {"error": "not found"})
                    try:
                        st = target.stat()
                        data = target.read_bytes()
                    except OSError:
                        return self.send_json(404, {"error": "not found"})
                digest = hashlib.sha256(data).hexdigest()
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
        finally:
            CONCURRENCY_SEM.release()

    def do_PUT(self) -> None:
        if not CONCURRENCY_SEM.acquire(blocking=False):
            return self.send_json(503, {"error": "server busy"})
        tmp_path: Path | None = None
        try:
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
            if self.headers.get("Transfer-Encoding"):
                return self.send_json(400, {"error": "chunked transfer-encoding not supported"})
            raw_len = self.headers.get("Content-Length")
            if raw_len is None:
                return self.send_json(411, {"error": "content-length required"})
            try:
                length = int(raw_len)
            except ValueError:
                return self.send_json(400, {"error": "invalid content-length"})
            if length < 0 or length > MAX_FILE_BYTES:
                return self.send_json(413, {"error": "file too large"})

            # Stream directly into a staging temp file outside VAULT_DIR to bound RAM and avoid polluting manifests
            staging_dir = DATA_ROOT / "staging"
            staging_dir.mkdir(parents=True, exist_ok=True)
            tmp_path = staging_dir / f".sapphire.tmp-{secrets.token_hex(8)}"
            hasher = hashlib.sha256()
            remaining = length
            written = 0
            try:
                with tmp_path.open("wb") as out:
                    while remaining > 0:
                        chunk = self.rfile.read(min(STREAM_CHUNK_BYTES, remaining))
                        if not chunk:
                            break
                        out.write(chunk)
                        hasher.update(chunk)
                        written += len(chunk)
                        remaining -= len(chunk)
            except OSError:
                return self.send_json(400, {"error": "upload read failed"})

            if written != length:
                return self.send_json(400, {"error": "incomplete body"})

            new_sha = hasher.hexdigest()
            expected_sha = self.headers.get("X-Sapphire-Content-Sha256", "").strip().lower()
            if expected_sha and expected_sha != new_sha:
                return self.send_json(400, {"error": "content sha256 mismatch"})

            base_sha = self.headers.get("X-Sapphire-Base-Sha256", "").strip()
            mtime_hdr = self.headers.get("X-Sapphire-Mtime", "").strip()

            with LOCK:
                if target.is_dir():
                    return self.send_json(409, {"error": "target path is a directory"})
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

                try:
                    target.parent.mkdir(parents=True, exist_ok=True)
                    os.replace(tmp_path, target)
                    tmp_path = None
                except OSError as exc:
                    return self.send_json(409, {"error": f"write failed: {exc.strerror or 'os error'}"})

                evict_sha_cache(target)
                if mtime_hdr.isdigit():
                    try:
                        t_sec = int(mtime_hdr) / 1000.0
                        if 946684800 < t_sec < time.time() + 86400:
                            os.utime(target, (t_sec, t_sec))
                    except OSError:
                        pass

                tomb = read_tombstones()
                if rel in tomb:
                    del tomb[rel]
                    write_tombstones(tomb)

                st = target.stat()
                _SHA_CACHE[str(target)] = (st.st_size, st.st_mtime_ns, new_sha)
                return self.send_json(200, {
                    "path": rel,
                    "sha256": new_sha,
                    "size": st.st_size,
                    "mtimeMs": int(st.st_mtime * 1000),
                })
        finally:
            if tmp_path is not None:
                try:
                    tmp_path.unlink(missing_ok=True)
                except OSError:
                    pass
            CONCURRENCY_SEM.release()

    def do_DELETE(self) -> None:
        if not CONCURRENCY_SEM.acquire(blocking=False):
            return self.send_json(503, {"error": "server busy"})
        try:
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
                if target.is_dir():
                    return self.send_json(409, {"error": "target path is a directory"})
                if target.is_file():
                    cur_sha = sha256_file(target)
                    if base_sha and base_sha != cur_sha:
                        return self.send_json(409, {
                            "error": "conflict",
                            "path": rel,
                            "serverSha256": cur_sha,
                        })
                    now_ms = int(time.time() * 1000) % 1000
                    stamp = f"{time.strftime('%Y%m%d-%H%M%S', time.gmtime())}-{now_ms:03d}-{secrets.token_hex(3)}"
                    backup_target = DELETED_DIR / stamp / rel
                    try:
                        backup_target.parent.mkdir(parents=True, exist_ok=True)
                        shutil.move(str(target), str(backup_target))
                        evict_sha_cache(target)
                        cleanup_empty_parents(target)
                    except OSError as exc:
                        return self.send_json(409, {"error": f"delete failed: {exc.strerror or 'os error'}"})

                tomb = read_tombstones()
                tomb[rel] = int(time.time() * 1000)
                cutoff_ms = int((time.time() - 90 * 86400) * 1000)
                tomb = {k: v for k, v in tomb.items() if v >= cutoff_ms}
                write_tombstones(tomb)
                purge_old_deleted(force=False)
                return self.send_json(200, {"ok": True, "path": rel})
        finally:
            CONCURRENCY_SEM.release()


def main() -> None:
    VAULT_DIR.mkdir(parents=True, exist_ok=True)
    DELETED_DIR.mkdir(parents=True, exist_ok=True)
    purge_old_deleted(force=True)
    srv = ThreadingHTTPServer((HOST, PORT), Handler)
    srv.daemon_threads = True
    sys.stderr.write(f"[sapphire-sync] listening on http://{HOST}:{PORT} vault={VAULT_DIR}\n")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
