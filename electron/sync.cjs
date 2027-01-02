'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const http = require('node:http');
const https = require('node:https');

const IGNORED_EXACT = new Set([
  '.sapphire/local-ui.json',
  '.sapphire/local-sync.json',
  '.sapphire/scratchpad.json',
  '.DS_Store',
  'Thumbs.db',
  'desktop.ini',
  '.stignore',
]);

const IGNORED_TOP_DIRS = new Set(['.trash', 'backups', 'note_images', '.stfolder', '.git', 'node_modules']);

function normalizeSyncRel(rel) {
  return String(rel || '')
    .normalize('NFC')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
}

function isIgnoredRel(rel) {
  if (!rel || typeof rel !== 'string') return true;
  if (rel.includes('\x00')) return true;
  const norm = normalizeSyncRel(rel);
  if (!norm || norm.includes('..') || /^[a-zA-Z]:/.test(norm)) return true;
  const parts = norm.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..')) return true;
  const base = parts[parts.length - 1];
  if (IGNORED_EXACT.has(norm)) return true;
  if (IGNORED_TOP_DIRS.has(parts[0])) return true;
  if (base.startsWith('user_notes.db')) return true;
  if (base === '.DS_Store' || base === 'Thumbs.db' || base === 'desktop.ini' || base === '.stignore') return true;
  if (base.startsWith('._') || base.includes('.sapphire.tmp-') || base.includes('.sync-tmp-')) return true;
  return false;
}

function resolveInsideVault(vaultDir, rel) {
  const root = path.resolve(vaultDir);
  const target = path.resolve(root, rel);
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new Error(`非法同步路径：${rel}`);
  }
  return target;
}

function sha256File(filePath) {
  const h = crypto.createHash('sha256');
  const buf = fs.readFileSync(filePath);
  h.update(buf);
  return h.digest('hex');
}

function formatConflictStamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function atomicWriteBuffer(target, buf, mtimeMs) {
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const tmp = path.join(path.dirname(target), `.${path.basename(target)}.sapphire.tmp-${process.pid}-${Date.now()}`);
  fs.writeFileSync(tmp, buf);
  fs.renameSync(tmp, target);
  if (mtimeMs && Number.isFinite(mtimeMs) && mtimeMs > 946684800000) {
    try {
      const t = mtimeMs / 1000;
      fs.utimesSync(target, t, t);
    } catch {
      // ignore utimes errors
    }
  }
}

const KEEP_ALIVE_HTTP = new http.Agent({ keepAlive: true, maxSockets: 4 });
const KEEP_ALIVE_HTTPS = new https.Agent({ keepAlive: true, maxSockets: 4 });

function httpRequest({ url, method = 'GET', headers = {}, body = null, timeoutMs = 30000 }) {
  return new Promise((resolve, reject) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      reject(new Error('服务器地址格式不正确'));
      return;
    }
    const isHttps = parsed.protocol === 'https:';
    const client = isHttps ? https : http;
    const reqHeaders = { ...headers };
    if (body !== null) {
      reqHeaders['Content-Length'] = Buffer.byteLength(body);
    }
    const req = client.request(
      {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (isHttps ? 443 : 80),
        path: parsed.pathname + parsed.search,
        method,
        headers: reqHeaders,
        agent: isHttps ? KEEP_ALIVE_HTTPS : KEEP_ALIVE_HTTP,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            headers: res.headers || {},
            body: Buffer.concat(chunks),
          });
        });
      }
    );
    req.on('timeout', () => {
      req.destroy(new Error('请求超时'));
    });
    req.on('error', (err) => reject(err));
    if (body !== null) req.write(body);
    req.end();
  });
}

function normalizeServerUrl(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  return s.replace(/\/+$/, '');
}

class SyncManager {
  constructor({ userDataDir, getVaultDir, onRemoteUpdated }) {
    this.userDataDir = userDataDir;
    this.getVaultDir = getVaultDir;
    this.onRemoteUpdated = typeof onRemoteUpdated === 'function' ? onRemoteUpdated : () => {};
    this.configFile = path.join(userDataDir, 'sync-config.json');

    this._timer = null;
    this._startupTimer = null;
    this._debounceTimer = null;
    this._syncing = false;
    this._pendingRun = false;

    this.state = {
      syncing: false,
      pendingPush: false,
      lastSyncAt: null,
      lastError: null,
      lastSummary: null,
      fileCount: 0,
      conflicts: 0,
      latencyMs: null,
    };
    this._lastCheckMs = 0;
  }

  getConfig() {
    try {
      if (fs.existsSync(this.configFile)) {
        const raw = JSON.parse(fs.readFileSync(this.configFile, 'utf8'));
        return {
          enabled: Boolean(raw.enabled),
          serverUrl: normalizeServerUrl(raw.serverUrl || ''),
          token: String(raw.token || '').trim(),
          autoSyncIntervalS: Math.max(30, Math.min(3600, Number(raw.autoSyncIntervalS) || 300)),
          vaultPath: raw.vaultPath ? path.resolve(String(raw.vaultPath)) : '',
        };
      }
    } catch {
      // ignore corrupted config
    }
    return {
      enabled: false,
      serverUrl: '',
      token: '',
      autoSyncIntervalS: 300,
      vaultPath: '',
    };
  }

  saveConfig(partial) {
    const cur = this.getConfig();
    const next = {
      enabled: partial.enabled !== undefined ? Boolean(partial.enabled) : cur.enabled,
      serverUrl: partial.serverUrl !== undefined ? normalizeServerUrl(partial.serverUrl) : cur.serverUrl,
      token: partial.token !== undefined ? String(partial.token || '').trim() : cur.token,
      autoSyncIntervalS:
        partial.autoSyncIntervalS !== undefined
          ? Math.max(30, Math.min(3600, Number(partial.autoSyncIntervalS) || 300))
          : cur.autoSyncIntervalS,
      vaultPath:
        partial.vaultPath !== undefined
          ? (partial.vaultPath ? path.resolve(String(partial.vaultPath)) : '')
          : (cur.vaultPath || (this.getVaultDir ? path.resolve(this.getVaultDir()) : '')),
    };
    fs.mkdirSync(this.userDataDir, { recursive: true });
    fs.writeFileSync(this.configFile, JSON.stringify(next, null, 2), { mode: 0o600 });
    try {
      fs.chmodSync(this.configFile, 0o600);
    } catch {
      // ignore on windows
    }
    this.restartTimer();
    if (next.enabled && next.serverUrl && next.token) {
      this.scheduleDebouncedSync(400);
    }
    return next;
  }

  isActiveVaultSynced(cfg, vaultDir) {
    if (!cfg.enabled || !cfg.serverUrl || !cfg.token) return false;
    if (!cfg.vaultPath) return true;
    const a = path.resolve(cfg.vaultPath);
    const b = path.resolve(vaultDir);
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  }

  syncOnFocus() {
    const cfg = this.getConfig();
    if (!this.isActiveVaultSynced(cfg, this.getVaultDir())) return;
    if (Date.now() - this._lastCheckMs < 15000) return;
    void this.runSync('focus');
  }

  getStateFile(vaultDir) {
    const hash = crypto.createHash('sha1').update(path.resolve(vaultDir)).digest('hex').slice(0, 12);
    return path.join(this.userDataDir, `sync-state-${hash}.json`);
  }

  readSnapshot(vaultDir) {
    const fp = this.getStateFile(vaultDir);
    try {
      if (fs.existsSync(fp)) {
        const d = JSON.parse(fs.readFileSync(fp, 'utf8'));
        if (d && typeof d === 'object') return d;
      }
    } catch {
      // ignore
    }
    return {};
  }

  writeSnapshot(vaultDir, snap) {
    const fp = this.getStateFile(vaultDir);
    fs.mkdirSync(this.userDataDir, { recursive: true });
    const tmp = `${fp}.tmp-${process.pid}-${Date.now()}`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(snap, null, 2), 'utf8');
      fs.renameSync(tmp, fp);
    } catch {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
      } catch {
        // ignore
      }
      fs.writeFileSync(fp, JSON.stringify(snap, null, 2), 'utf8');
    }
  }

  scanLocal(vaultDir, prevSnap = {}) {
    const out = {};
    if (!fs.existsSync(vaultDir)) return out;
    const walk = (dir, relBase) => {
      let entries;
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        if (ent.isSymbolicLink()) continue;
        const cleanName = ent.name.normalize('NFC');
        const rel = relBase ? `${relBase}/${cleanName}` : cleanName;
        if (isIgnoredRel(rel)) continue;
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          walk(full, rel);
        } else if (ent.isFile()) {
          try {
            const st = fs.statSync(full);
            const mtimeMs = Math.floor(st.mtimeMs);
            const cached = prevSnap && prevSnap[rel];
            // Fast path: reuse cached SHA-256 when size & mtimeMs are unchanged (zero redundant disk reads)
            const sha =
              cached && cached.size === st.size && cached.mtimeMs === mtimeMs && cached.sha256
                ? cached.sha256
                : sha256File(full);
            out[rel] = {
              path: rel,
              size: st.size,
              mtimeMs,
              sha256: sha,
            };
          } catch {
            // ignore transient file errors
          }
        }
      }
    };
    walk(vaultDir, '');
    return out;
  }

  getStatus() {
    const cfg = this.getConfig();
    const activeMatches = this.isActiveVaultSynced(cfg, this.getVaultDir());
    return {
      enabled: activeMatches,
      serverUrl: cfg.serverUrl,
      hasToken: Boolean(cfg.token),
      autoSyncIntervalS: cfg.autoSyncIntervalS,
      syncing: this.state.syncing,
      pendingPush: this.state.pendingPush,
      lastSyncAt: this.state.lastSyncAt,
      lastError: this.state.lastError,
      lastSummary: this.state.lastSummary,
      fileCount: this.state.fileCount,
      conflicts: this.state.conflicts,
      latencyMs: this.state.latencyMs,
    };
  }

  start() {
    this.stop();
    const cfg = this.getConfig();
    if (!cfg.enabled || !cfg.serverUrl || !cfg.token) return;
    this._startupTimer = setTimeout(() => {
      this._startupTimer = null;
      void this.runSync('startup');
    }, 1500);
    if (typeof this._startupTimer.unref === 'function') this._startupTimer.unref();
    this.restartTimer();
  }

  restartTimer() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
    const cfg = this.getConfig();
    if (!cfg.enabled || !cfg.serverUrl || !cfg.token) return;
    this._timer = setInterval(() => {
      void this.runSync('interval');
    }, cfg.autoSyncIntervalS * 1000);
    if (typeof this._timer.unref === 'function') this._timer.unref();
  }

  stop() {
    if (this._startupTimer) {
      clearTimeout(this._startupTimer);
      this._startupTimer = null;
    }
    if (this._debounceTimer) {
      clearTimeout(this._debounceTimer);
      this._debounceTimer = null;
    }
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  scheduleDebouncedSync(delayMs = 3000) {
    const cfg = this.getConfig();
    if (!this.isActiveVaultSynced(cfg, this.getVaultDir())) return;
    this.state.pendingPush = true;
    if (this._debounceTimer) clearTimeout(this._debounceTimer);
    this._debounceTimer = setTimeout(() => {
      this._debounceTimer = null;
      void this.runSync('save');
    }, delayMs);
    if (typeof this._debounceTimer.unref === 'function') this._debounceTimer.unref();
  }

  async testConnection(override) {
    const cur = this.getConfig();
    const serverUrl = normalizeServerUrl(override?.serverUrl ?? cur.serverUrl);
    const token = String(override?.token ?? cur.token ?? '').trim();
    if (!serverUrl) throw new Error('请先填写服务器地址');
    if (!token) throw new Error('请先填写同步密钥');

    const t0 = Date.now();
    const health = await httpRequest({
      url: `${serverUrl}/health`,
      method: 'GET',
      timeoutMs: 12000,
    });
    const latencyMs = Math.max(1, Date.now() - t0);
    if (health.status !== 200) {
      throw new Error(`无法连接同步服务 (HTTP ${health.status})`);
    }
    const manifest = await httpRequest({
      url: `${serverUrl}/v1/manifest`,
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      timeoutMs: 15000,
    });
    if (manifest.status === 401) {
      throw new Error('同步密钥不正确 (401)');
    }
    if (manifest.status !== 200) {
      throw new Error(`校验失败 (HTTP ${manifest.status})`);
    }
    this.state.latencyMs = latencyMs;
    const data = JSON.parse(manifest.body.toString('utf8'));
    return {
      ok: true,
      serverFileCount: Array.isArray(data.files) ? data.files.length : 0,
      latencyMs,
    };
  }

  moveLocalToTrash(vaultDir, rel) {
    const src = path.join(vaultDir, rel);
    if (!fs.existsSync(src)) return;
    const trashDir = path.join(vaultDir, '.trash');
    fs.mkdirSync(trashDir, { recursive: true });
    const safeName = `${formatConflictStamp()}_${rel.replace(/\//g, '__')}`;
    const dst = path.join(trashDir, safeName);
    try {
      fs.renameSync(src, dst);
    } catch {
      fs.copyFileSync(src, dst);
      fs.unlinkSync(src);
    }
    // Remove empty parent folders
    let cur = path.dirname(src);
    while (cur !== path.resolve(vaultDir)) {
      try {
        if (fs.existsSync(cur) && fs.readdirSync(cur).length === 0) {
          fs.rmdirSync(cur);
          cur = path.dirname(cur);
        } else {
          break;
        }
      } catch {
        break;
      }
    }
  }

  saveConflictCopy(vaultDir, rel) {
    const src = path.join(vaultDir, rel);
    if (!fs.existsSync(src)) return null;
    const ext = path.extname(rel);
    const stem = rel.slice(0, rel.length - ext.length);
    const stamp = formatConflictStamp();
    const conflictRel = `${stem}.sync-conflict-${stamp}${ext}`;
    const dst = path.join(vaultDir, conflictRel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    if (ext.toLowerCase() === '.md') {
      try {
        let raw = fs.readFileSync(src, 'utf8');
        const newId = `note_conflict_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
        const shortLabel = `${stamp.slice(4, 6)}-${stamp.slice(6, 8)} ${stamp.slice(9, 11)}:${stamp.slice(11, 13)}`;
        if (/^---\r?\n[\s\S]*?\r?\n---/.test(raw)) {
          raw = raw.replace(/^(---\r?\n[\s\S]*?)(\r?\n---)/, (_m, head, tail) => {
            let nextHead = head;
            if (/^id:/m.test(nextHead)) {
              nextHead = nextHead.replace(/^id:\s*.+$/m, `id: ${newId}`);
            } else {
              nextHead += `\nid: ${newId}`;
            }
            if (/^title:/m.test(nextHead)) {
              nextHead = nextHead.replace(/^title:\s*(["']?)(.*?)\1$/m, (_tm, q, val) => `title: ${q}${val} (冲突副本 ${shortLabel})${q}`);
            }
            return `${nextHead}${tail}`;
          });
        }
        fs.writeFileSync(dst, raw, 'utf8');
        return conflictRel;
      } catch {
        // fall through to raw copy
      }
    }
    fs.copyFileSync(src, dst);
    return conflictRel;
  }

  async downloadFile(serverUrl, token, vaultDir, rel) {
    const cleanRel = normalizeSyncRel(rel);
    if (isIgnoredRel(cleanRel)) throw new Error(`拒绝下载非法路径：${rel}`);
    const target = resolveInsideVault(vaultDir, cleanRel);
    const res = await httpRequest({
      url: `${serverUrl}/v1/file?path=${encodeURIComponent(cleanRel)}`,
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
      timeoutMs: 60000,
    });
    if (res.status !== 200) {
      throw new Error(`下载失败 ${cleanRel} (HTTP ${res.status})`);
    }
    const expectedSha = String(res.headers['x-sapphire-sha256'] || '').trim().toLowerCase();
    const actualSha = crypto.createHash('sha256').update(res.body).digest('hex');
    if (expectedSha && expectedSha !== actualSha) {
      throw new Error(`下载校验失败（SHA-256 不一致）：${cleanRel}`);
    }
    const mtimeMs = Number(res.headers['x-sapphire-mtime'] || 0) || Date.now();
    atomicWriteBuffer(target, res.body, mtimeMs);
    return {
      path: cleanRel,
      size: res.body.length,
      mtimeMs,
      sha256: actualSha,
    };
  }

  async uploadFile(serverUrl, token, vaultDir, rel, localMeta, baseSha) {
    const cleanRel = normalizeSyncRel(rel);
    const full = resolveInsideVault(vaultDir, cleanRel);
    const body = fs.readFileSync(full);
    const bodySha = crypto.createHash('sha256').update(body).digest('hex');
    const headers = {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/octet-stream',
      'X-Sapphire-Mtime': String(localMeta.mtimeMs),
      'X-Sapphire-Content-Sha256': bodySha,
    };
    if (baseSha) headers['X-Sapphire-Base-Sha256'] = baseSha;
    const res = await httpRequest({
      url: `${serverUrl}/v1/file?path=${encodeURIComponent(cleanRel)}`,
      method: 'PUT',
      headers,
      body,
      timeoutMs: 60000,
    });
    if (res.status === 409) {
      return { conflict: true };
    }
    if (res.status !== 200) {
      throw new Error(`上传失败 ${cleanRel} (HTTP ${res.status})`);
    }
    const json = JSON.parse(res.body.toString('utf8'));
    return {
      conflict: false,
      meta: {
        path: cleanRel,
        size: json.size ?? body.length,
        mtimeMs: json.mtimeMs ?? localMeta.mtimeMs,
        sha256: json.sha256 ?? bodySha,
      },
    };
  }

  async deleteRemoteFile(serverUrl, token, rel, baseSha) {
    const headers = { Authorization: `Bearer ${token}` };
    if (baseSha) headers['X-Sapphire-Base-Sha256'] = baseSha;
    const res = await httpRequest({
      url: `${serverUrl}/v1/file?path=${encodeURIComponent(rel)}`,
      method: 'DELETE',
      headers,
      timeoutMs: 20000,
    });
    if (res.status === 409) return { conflict: true };
    if (res.status !== 200 && res.status !== 404) {
      throw new Error(`删除远程失败 ${rel} (HTTP ${res.status})`);
    }
    return { conflict: false };
  }

  async runSync(_reason = 'manual') {
    const cfg = this.getConfig();
    const vaultDir = this.getVaultDir();
    if (!this.isActiveVaultSynced(cfg, vaultDir)) {
      return this.getStatus();
    }
    if (this._syncing) {
      this._pendingRun = true;
      return this.getStatus();
    }

    this._syncing = true;
    this.state.syncing = true;
    this.state.pendingPush = false;
    this.state.lastError = null;
    this._lastCheckMs = Date.now();

    let uploaded = 0;
    let downloaded = 0;
    let deletedRemote = 0;
    let deletedLocal = 0;
    let conflicts = 0;
    let remoteChanged = false;

    try {
      const t0 = Date.now();
      const manifestRes = await httpRequest({
        url: `${cfg.serverUrl}/v1/manifest`,
        method: 'GET',
        headers: { Authorization: `Bearer ${cfg.token}` },
        timeoutMs: 20000,
      });
      this.state.latencyMs = Math.max(1, Date.now() - t0);
      if (manifestRes.status === 401) {
        throw new Error('同步密钥无效 (401)，请在设置中检查');
      }
      if (manifestRes.status !== 200) {
        throw new Error(`同步服务器异常 (HTTP ${manifestRes.status})`);
      }
      const manifest = JSON.parse(manifestRes.body.toString('utf8'));
      const remoteMap = {};
      for (const f of manifest.files || []) {
        const cleanRel = normalizeSyncRel(f.path);
        if (!isIgnoredRel(cleanRel)) remoteMap[cleanRel] = { ...f, path: cleanRel };
      }
      const tombstones = {};
      for (const [k, v] of Object.entries(manifest.tombstones || {})) {
        const cleanKey = normalizeSyncRel(k);
        if (cleanKey) tombstones[cleanKey] = Number(v) || 0;
      }
      const rawPrevSnap = this.readSnapshot(vaultDir);
      const prevSnap = {};
      for (const [k, v] of Object.entries(rawPrevSnap)) {
        const cleanKey = normalizeSyncRel(k);
        if (cleanKey && !isIgnoredRel(cleanKey)) prevSnap[cleanKey] = { ...v, path: cleanKey };
      }
      const localMap = this.scanLocal(vaultDir, prevSnap);
      // Track live progressive snapshot so mid-sync errors never lose already-synced file baselines
      const workingSnap = { ...prevSnap };
      const nextSnap = {};
      let partialMutations = false;

      const allPaths = new Set([
        ...Object.keys(localMap),
        ...Object.keys(remoteMap),
        ...Object.keys(prevSnap),
      ]);

      try {
      for (const rel of allPaths) {
        if (isIgnoredRel(rel)) continue;
        const loc = localMap[rel];
        const rem = remoteMap[rel];
        const base = prevSnap[rel];

        // Case 1: Both exist
        if (loc && rem) {
          if (loc.sha256 === rem.sha256) {
            const m = { path: rel, sha256: loc.sha256, mtimeMs: loc.mtimeMs, size: loc.size };
            nextSnap[rel] = m;
            workingSnap[rel] = m;
            continue;
          }
          const locChanged = !base || loc.sha256 !== base.sha256;
          const remChanged = !base || rem.sha256 !== base.sha256;

          if (locChanged && !remChanged) {
            const up = await this.uploadFile(cfg.serverUrl, cfg.token, vaultDir, rel, loc, base?.sha256 || '');
            if (up.conflict) {
              const conflictRel = this.saveConflictCopy(vaultDir, rel);
              const dl = await this.downloadFile(cfg.serverUrl, cfg.token, vaultDir, rel);
              nextSnap[rel] = dl;
              workingSnap[rel] = dl;
              if (conflictRel) {
                const cMeta = { path: conflictRel, size: fs.statSync(path.join(vaultDir, conflictRel)).size, mtimeMs: Date.now(), sha256: sha256File(path.join(vaultDir, conflictRel)) };
                await this.uploadFile(cfg.serverUrl, cfg.token, vaultDir, conflictRel, cMeta, '');
                nextSnap[conflictRel] = cMeta;
                workingSnap[conflictRel] = cMeta;
              }
              conflicts++;
              remoteChanged = true;
              partialMutations = true;
            } else {
              nextSnap[rel] = up.meta;
              workingSnap[rel] = up.meta;
              uploaded++;
              partialMutations = true;
            }
          } else if (!locChanged && remChanged) {
            const dl = await this.downloadFile(cfg.serverUrl, cfg.token, vaultDir, rel);
            nextSnap[rel] = dl;
            workingSnap[rel] = dl;
            downloaded++;
            remoteChanged = true;
            partialMutations = true;
          } else {
            // Both modified -> preserve local conflict copy & pull server copy
            const conflictRel = this.saveConflictCopy(vaultDir, rel);
            const dl = await this.downloadFile(cfg.serverUrl, cfg.token, vaultDir, rel);
            nextSnap[rel] = dl;
            workingSnap[rel] = dl;
            if (conflictRel) {
              const cFull = path.join(vaultDir, conflictRel);
              const cMeta = { path: conflictRel, size: fs.statSync(cFull).size, mtimeMs: Date.now(), sha256: sha256File(cFull) };
              const upc = await this.uploadFile(cfg.serverUrl, cfg.token, vaultDir, conflictRel, cMeta, '');
              if (!upc.conflict) {
                nextSnap[conflictRel] = upc.meta;
                workingSnap[conflictRel] = upc.meta;
              }
            }
            conflicts++;
            remoteChanged = true;
            partialMutations = true;
          }
          continue;
        }

        // Case 2: Local only
        if (loc && !rem) {
          const tombMs = Number(tombstones[rel] || 0);
          const deletedOnServer = Boolean(base && tombMs > 0 && loc.sha256 === base.sha256);
          if (deletedOnServer) {
            this.moveLocalToTrash(vaultDir, rel);
            delete workingSnap[rel];
            deletedLocal++;
            remoteChanged = true;
            partialMutations = true;
          } else {
            const up = await this.uploadFile(cfg.serverUrl, cfg.token, vaultDir, rel, loc, '');
            if (!up.conflict) {
              nextSnap[rel] = up.meta;
              workingSnap[rel] = up.meta;
              uploaded++;
              partialMutations = true;
            }
          }
          continue;
        }

        // Case 3: Remote only
        if (!loc && rem) {
          if (base && rem.sha256 === base.sha256) {
            // Was previously synced and removed locally -> propagate delete to server
            const del = await this.deleteRemoteFile(cfg.serverUrl, cfg.token, rel, base.sha256);
            if (del.conflict) {
              const dl = await this.downloadFile(cfg.serverUrl, cfg.token, vaultDir, rel);
              nextSnap[rel] = dl;
              workingSnap[rel] = dl;
              downloaded++;
              remoteChanged = true;
              partialMutations = true;
            } else {
              delete workingSnap[rel];
              deletedRemote++;
              partialMutations = true;
            }
          } else {
            // New on server or modified after local delete -> download
            const dl = await this.downloadFile(cfg.serverUrl, cfg.token, vaultDir, rel);
            nextSnap[rel] = dl;
            workingSnap[rel] = dl;
            downloaded++;
            remoteChanged = true;
            partialMutations = true;
          }
          continue;
        }

        // Case 4: Gone on both sides -> drop from snapshot
        delete workingSnap[rel];
      }
      } catch (loopErr) {
        if (partialMutations) {
          try {
            this.writeSnapshot(vaultDir, workingSnap);
          } catch {
            // ignore snapshot write error
          }
        }
        throw loopErr;
      }

      // Zero SSD writes when nothing actually changed!
      const prevKeys = Object.keys(prevSnap);
      const nextKeys = Object.keys(nextSnap);
      let snapDirty =
        uploaded > 0 ||
        downloaded > 0 ||
        deletedRemote > 0 ||
        deletedLocal > 0 ||
        conflicts > 0 ||
        prevKeys.length !== nextKeys.length;
      if (!snapDirty) {
        for (const k of nextKeys) {
          const a = prevSnap[k];
          const b = nextSnap[k];
          if (!a || !b || a.sha256 !== b.sha256 || a.size !== b.size || a.mtimeMs !== b.mtimeMs) {
            snapDirty = true;
            break;
          }
        }
      }
      if (snapDirty) {
        this.writeSnapshot(vaultDir, nextSnap);
      }
      this.state.lastSyncAt = new Date().toISOString();
      this.state.fileCount = nextKeys.length;
      this.state.conflicts = conflicts;
      this.state.lastSummary = { uploaded, downloaded, deletedRemote, deletedLocal, conflicts };

      if (remoteChanged) {
        try {
          this.onRemoteUpdated(this.state.lastSummary);
        } catch {
          // ignore listener errors
        }
      }
    } catch (err) {
      this.state.lastError = err && err.message ? err.message : '同步失败';
    } finally {
      this._syncing = false;
      this.state.syncing = false;
      if (this._pendingRun) {
        this._pendingRun = false;
        this.scheduleDebouncedSync(1200);
      }
    }
    return this.getStatus();
  }
}

module.exports = { SyncManager, isIgnoredRel };
