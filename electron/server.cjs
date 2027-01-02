'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { URL } = require('node:url');
const { ALLOWED_IMAGE_EXT, MIME_MAP } = require('./db.cjs');

const ALLOWED_MD_OPEN_EXT = new Set(['.md', '.markdown', '.txt', '.mdown', '.excalidraw']);

const STATIC_MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
};

function isLocalOrigin(origin) {
  if (!origin) return true;
  return /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(origin);
}

function isLocalHostHeader(hostHeader) {
  if (!hostHeader) return true;
  return /^(127\.0\.0\.1|localhost)(:\d+)?$/i.test(String(hostHeader).trim());
}

function timingSafeEqualStr(a, b) {
  const ba = Buffer.from(String(a || ''), 'utf8');
  const bb = Buffer.from(String(b || ''), 'utf8');
  if (ba.length === 0 || ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

function serveFileWithEtag(req, res, info) {
  let stat;
  try {
    stat = fs.statSync(info.filePath);
  } catch {
    return sendJson(res, 404, { error: '文件不存在' });
  }
  const etag = `W/"${stat.size}-${Math.trunc(stat.mtimeMs)}"`;
  const ifNoneMatch = String(req.headers['if-none-match'] || '').trim();
  const extraSecurityHeaders =
    info.ext === '.svg' || info.mime === 'image/svg+xml'
      ? {
          'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
          'X-Content-Type-Options': 'nosniff',
        }
      : { 'X-Content-Type-Options': 'nosniff' };
  if (ifNoneMatch && (ifNoneMatch === etag || ifNoneMatch.split(',').some((s) => s.trim() === etag))) {
    res.writeHead(304, {
      ETag: etag,
      'Cache-Control': 'no-cache, must-revalidate',
      ...extraSecurityHeaders,
    });
    res.end();
    return;
  }
  res.writeHead(200, {
    'Content-Type': info.mime,
    ETag: etag,
    'Cache-Control': 'no-cache, must-revalidate',
    ...extraSecurityHeaders,
  });
  fs.createReadStream(info.filePath).pipe(res);
}

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readJsonBody(req, maxBytes = 40 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        const err = new Error('请求体过大');
        err.status = 413;
        reject(err);
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) return resolve({});
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(JSON.parse(text));
      } catch {
        const err = new Error('无效的 JSON 请求体');
        err.status = 400;
        reject(err);
      }
    });
    req.on('error', reject);
  });
}

function resolveSafeLocalAsset(baseDir, relPath) {
  if (!baseDir || !relPath) return null;
  let cleanRel;
  try {
    cleanRel = decodeURIComponent(String(relPath)).replace(/^file:\/\/\/?/i, '');
  } catch {
    return null;
  }
  if (!cleanRel || cleanRel.includes('\x00')) return null;
  const resolvedBase = path.resolve(baseDir);
  const candidate = path.isAbsolute(cleanRel)
    ? path.resolve(cleanRel)
    : path.resolve(resolvedBase, cleanRel);

  const ext = path.extname(candidate).toLowerCase();
  if (!ALLOWED_IMAGE_EXT.has(ext)) return null;
  if (!fs.existsSync(candidate)) return null;

  // Strictly require the resolved asset (including symlink targets) to reside inside resolvedBase
  let realBase;
  let realCandidate;
  try {
    realBase = fs.realpathSync(resolvedBase);
    realCandidate = fs.realpathSync(candidate);
  } catch {
    return null;
  }
  const relToBase = path.relative(realBase, realCandidate);
  if (!relToBase || relToBase.startsWith('..') || path.isAbsolute(relToBase)) {
    return null;
  }
  return { filePath: realCandidate, ext, mime: MIME_MAP[ext] || 'application/octet-stream' };
}

function resolveChatCompletionsUrl(rawBaseUrl) {
  const cleaned = String(rawBaseUrl || '').trim().replace(/\/+$/, '');
  if (!cleaned) {
    const err = new Error('请填写 AI 接口地址 (Base URL)');
    err.status = 400;
    throw err;
  }
  let parsed;
  try {
    parsed = new URL(cleaned);
  } catch {
    const err = new Error('接口地址格式无效，必须以 http:// 或 https:// 开头');
    err.status = 400;
    throw err;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    const err = new Error('接口地址必须以 http:// 或 https:// 开头');
    err.status = 400;
    throw err;
  }
  if (cleaned.endsWith('/chat/completions')) return cleaned;
  return `${cleaned}/chat/completions`;
}

function formatAiUpstreamError(status, rawBody) {
  let detail = '';
  if (rawBody) {
    try {
      const parsed = JSON.parse(rawBody);
      detail = parsed?.error?.message || parsed?.message || '';
    } catch {
      detail = String(rawBody).slice(0, 140).trim();
    }
  }
  let prefix = `AI 接口请求失败 (${status})`;
  if (status === 401) prefix = 'API Token 无效或已过期';
  else if (status === 402) prefix = '账户余额不足，请检查服务商额度';
  else if (status === 403) prefix = '没有访问该模型的权限';
  else if (status === 404) prefix = '接口地址或模型名称不存在';
  else if (status === 429) prefix = '请求过于频繁或触发限流，请稍后再试';
  else if (status >= 500) prefix = 'AI 服务商暂时不可用';
  return detail ? `${prefix}：${detail}` : prefix;
}

function mergeAiConfig(saved, override) {
  const base = saved && typeof saved === 'object' ? saved : {};
  const ov = override && typeof override === 'object' ? override : {};
  const provider = String(ov.provider ?? base.provider ?? 'deepseek').trim() || 'deepseek';
  const apiKey = String(ov.apiKey ?? base.apiKey ?? '').trim();
  const baseUrl = String(ov.baseUrl ?? base.baseUrl ?? '').trim();
  const model = String(ov.model ?? base.model ?? '').trim();
  return { provider, apiKey, baseUrl, model };
}

function createNotebookServer(dbOrController, distDir, options = {}) {
  const sessionToken = typeof options.sessionToken === 'string' ? options.sessionToken : '';
  const storageController =
    dbOrController && typeof dbOrController.getDb === 'function'
      ? dbOrController
      : { getDb: () => dbOrController };
  const syncManager = storageController.syncManager || null;
  const blogManager = storageController.blogManager || null;
  const triggerSync = (delayMs = 3000) => {
    if (syncManager && typeof syncManager.scheduleDebouncedSync === 'function') {
      syncManager.scheduleDebouncedSync(delayMs);
    }
  };

  const server = http.createServer(async (req, res) => {
    const db = storageController.getDb();
    const rawHost = req.headers.host || '127.0.0.1';
    if (!isLocalHostHeader(rawHost)) {
      return sendJson(res, 403, { error: 'Forbidden host' });
    }
    const origin = req.headers.origin;
    if (origin && !isLocalOrigin(origin)) {
      return sendJson(res, 403, { error: 'Forbidden origin' });
    }
    if (origin && isLocalOrigin(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Sapphire-Token');
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const host = rawHost;
    const url = new URL(req.url || '/', `http://${host}`);
    const pathname = url.pathname;

    // Require per-launch session token & JSON Content-Type for API routes (blocks CSRF & cross-app access)
    if (pathname.startsWith('/api/') && pathname !== '/api/local-asset') {
      if (sessionToken) {
        const providedToken = req.headers['x-sapphire-token'];
        if (!timingSafeEqualStr(providedToken, sessionToken)) {
          return sendJson(res, 403, { error: 'Unauthorized local API request' });
        }
      }
      if (['POST', 'PUT', 'PATCH'].includes(req.method || '')) {
        const ct = String(req.headers['content-type'] || '').toLowerCase();
        const cl = Number(req.headers['content-length'] || 0);
        const hasBody = cl > 0 || Boolean(req.headers['transfer-encoding']);
        if ((ct && !ct.includes('application/json')) || (hasBody && !ct.includes('application/json'))) {
          return sendJson(res, 415, { error: 'Content-Type must be application/json' });
        }
      }
    }

    try {
      // ===== Health =====
      if (pathname === '/api/health' && req.method === 'GET') {
        const addr = server.address();
        return sendJson(res, 200, {
          ok: true,
          port: addr && typeof addr === 'object' ? addr.port : 8899,
          dataDir: db.dataDir,
        });
      }

      // ===== Storage / Vault Management =====
      if (pathname === '/api/storage' && req.method === 'GET') {
        if (typeof storageController.getStorageInfo === 'function') {
          return sendJson(res, 200, storageController.getStorageInfo());
        }
        return sendJson(res, 200, {
          dataDir: db.dataDir,
          defaultDataDir: db.dataDir,
          isDefault: true,
          recentDirs: [],
        });
      }
      if (pathname === '/api/storage/migrate' && req.method === 'POST') {
        if (typeof storageController.migrateDataDir !== 'function') {
          return sendJson(res, 501, { error: '当前运行模式不支持迁移目录' });
        }
        const body = await readJsonBody(req, 1024 * 1024);
        return sendJson(res, 200, await storageController.migrateDataDir(body.targetDir));
      }
      if (pathname === '/api/storage/switch' && req.method === 'POST') {
        if (typeof storageController.switchDataDir !== 'function') {
          return sendJson(res, 501, { error: '当前运行模式不支持切换笔记库' });
        }
        const body = await readJsonBody(req, 1024 * 1024);
        return sendJson(res, 200, await storageController.switchDataDir(body.targetDir));
      }
      if (pathname === '/api/storage/remove-recent' && req.method === 'POST') {
        if (typeof storageController.removeRecentDir !== 'function') {
          return sendJson(res, 501, { error: '当前运行模式不支持管理最近目录' });
        }
        const body = await readJsonBody(req, 1024 * 1024);
        return sendJson(res, 200, storageController.removeRecentDir(body.targetDir));
      }

      // ===== Cloud Sync (built-in, no background daemon) =====
      if (pathname === '/api/sync/status' && req.method === 'GET') {
        if (!syncManager) return sendJson(res, 200, { enabled: false, serverUrl: '', hasToken: false, autoSyncIntervalS: 60, syncing: false, lastSyncAt: null, lastError: null, lastSummary: null, fileCount: 0, conflicts: 0 });
        return sendJson(res, 200, syncManager.getStatus());
      }
      if (pathname === '/api/sync/config') {
        if (!syncManager) return sendJson(res, 501, { error: '当前运行模式不支持云同步' });
        if (req.method === 'GET') return sendJson(res, 200, syncManager.getConfig());
        if (req.method === 'PUT' || req.method === 'POST') {
          const body = await readJsonBody(req);
          const next = syncManager.saveConfig(body);
          return sendJson(res, 200, { config: next, status: syncManager.getStatus() });
        }
      }
      if (pathname === '/api/sync/test' && req.method === 'POST') {
        if (!syncManager) return sendJson(res, 501, { error: '当前运行模式不支持云同步' });
        const body = await readJsonBody(req);
        const result = await syncManager.testConnection(body);
        return sendJson(res, 200, result);
      }
      if (pathname === '/api/sync/run' && req.method === 'POST') {
        if (!syncManager) return sendJson(res, 501, { error: '当前运行模式不支持云同步' });
        const status = await syncManager.runSync('manual');
        return sendJson(res, 200, status);
      }

      // ===== WordPress Blog Mode =====
      if (pathname === '/api/blog/config') {
        if (!blogManager) return sendJson(res, 501, { error: '当前运行模式不支持博客连接' });
        if (req.method === 'GET') return sendJson(res, 200, blogManager.getPublicConfig());
        if (req.method === 'PUT' || req.method === 'POST') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, blogManager.saveConfig(body));
        }
      }
      if (pathname === '/api/blog/test' && req.method === 'POST') {
        if (!blogManager) return sendJson(res, 501, { error: '当前运行模式不支持博客连接' });
        const body = await readJsonBody(req);
        return sendJson(res, 200, await blogManager.testConnection(body));
      }
      if (pathname === '/api/blog/categories' && req.method === 'GET') {
        if (!blogManager) return sendJson(res, 501, { error: '当前运行模式不支持博客连接' });
        return sendJson(res, 200, await blogManager.listCategories());
      }
      if (pathname === '/api/blog/posts' && req.method === 'GET') {
        if (!blogManager) return sendJson(res, 501, { error: '当前运行模式不支持博客连接' });
        const status = url.searchParams.get('status') || 'any';
        const search = url.searchParams.get('q') || '';
        const type = url.searchParams.get('type') === 'shuoshuo' ? 'shuoshuo' : 'post';
        return sendJson(res, 200, await blogManager.listPosts({ type, status, search }));
      }
      if (pathname === '/api/blog/posts' && req.method === 'POST') {
        if (!blogManager) return sendJson(res, 501, { error: '当前运行模式不支持博客连接' });
        const body = await readJsonBody(req);
        return sendJson(res, 200, await blogManager.savePost(body));
      }
      if (pathname.startsWith('/api/blog/posts/')) {
        if (!blogManager) return sendJson(res, 501, { error: '当前运行模式不支持博客连接' });
        const postId = decodeURIComponent(pathname.slice('/api/blog/posts/'.length));
        const type = url.searchParams.get('type') === 'shuoshuo' ? 'shuoshuo' : 'post';
        if (req.method === 'GET') return sendJson(res, 200, await blogManager.getPost(postId, type));
        if (req.method === 'PUT' || req.method === 'PATCH') {
          const body = await readJsonBody(req);
          return sendJson(res, 200, await blogManager.savePost({ ...body, id: postId, type: body.type || type }));
        }
        if (req.method === 'DELETE') {
          return sendJson(res, 200, await blogManager.deletePost(postId, type));
        }
      }
      if (pathname === '/api/blog/media' && req.method === 'POST') {
        if (!blogManager) return sendJson(res, 501, { error: '当前运行模式不支持博客连接' });
        const body = await readJsonBody(req, 30 * 1024 * 1024);
        const dataUrl = String(body.data || body.base64 || '');
        const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/s);
        const mime = match ? match[1] : body.mime || 'image/png';
        const b64 = match ? match[2] : dataUrl;
        const buffer = Buffer.from(b64, 'base64');
        return sendJson(res, 200, await blogManager.uploadMedia({
          buffer,
          fileName: body.fileName || 'image.png',
          mime,
        }));
      }

      // ===== Settings =====
      if (pathname === '/api/settings') {
        if (req.method === 'GET') return sendJson(res, 200, db.getSettings());
        if (req.method === 'PUT' || req.method === 'POST') {
          const body = await readJsonBody(req);
          const saved = db.saveSettings(body);
          const localOnly = new Set(['zoom', 'sidebarWidth', 'sidebarCollapsed', 'collapsedFolders']);
          if (body && Object.keys(body).some((k) => !localOnly.has(k))) {
            triggerSync(3000);
          }
          return sendJson(res, 200, saved);
        }
      }

      // ===== Folders =====
      if (pathname === '/api/folders/reorder' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const out = db.reorderFolders(body.parent_id, body.ordered_folder_ids);
        triggerSync(3000);
        return sendJson(res, 200, out);
      }
      if (pathname === '/api/folders' && req.method === 'GET') {
        return sendJson(res, 200, db.listFolders());
      }
      if (pathname === '/api/folders' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const out = db.saveFolder(body);
        triggerSync(3000);
        return sendJson(res, 200, out);
      }
      if (pathname.startsWith('/api/folders/')) {
        const folderId = decodeURIComponent(pathname.slice('/api/folders/'.length));
        if (req.method === 'PATCH' || req.method === 'PUT') {
          const body = await readJsonBody(req);
          const out = db.updateFolder(folderId, body);
          triggerSync(3000);
          return sendJson(res, 200, out);
        }
        if (req.method === 'DELETE') {
          const out = db.deleteFolderSafely(folderId);
          triggerSync(3000);
          return sendJson(res, 200, out);
        }
      }

      // ===== Notes =====
      if (pathname === '/api/notes/reorder' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const out = db.reorderNotes(body.folder_id, body.ordered_note_ids);
        triggerSync(3000);
        return sendJson(res, 200, out);
      }
      if (pathname === '/api/notes/trash' && req.method === 'DELETE') {
        const out = db.emptyTrash();
        triggerSync(2500);
        return sendJson(res, 200, out);
      }
      if (pathname === '/api/notes' && req.method === 'GET') {
        const q = url.searchParams.get('q') || '';
        const important = url.searchParams.get('important') === '1' || url.searchParams.get('important') === 'true';
        const trash = url.searchParams.get('trash') === '1' || url.searchParams.get('trash') === 'true';
        return sendJson(res, 200, db.listNotes({ q, important, trash }));
      }
      if (pathname === '/api/notes' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const out = db.saveNote(body);
        triggerSync(3000);
        return sendJson(res, 200, out);
      }
      if (pathname.startsWith('/api/notes/')) {
        const rest = pathname.slice('/api/notes/'.length);
        if (rest.endsWith('/restore') && req.method === 'POST') {
          const noteId = decodeURIComponent(rest.slice(0, -'/restore'.length));
          const out = db.restoreNote(noteId);
          triggerSync(2500);
          return sendJson(res, 200, out);
        }
        const noteId = decodeURIComponent(rest);
        if (req.method === 'GET') {
          const note = db.getNote(noteId);
          if (!note) return sendJson(res, 404, { error: '笔记不存在' });
          return sendJson(res, 200, note);
        }
        if (req.method === 'PUT' || req.method === 'PATCH') {
          const body = await readJsonBody(req);
          const out = db.saveNote({ ...body, note_id: noteId });
          triggerSync(3000);
          return sendJson(res, 200, out);
        }
        if (req.method === 'DELETE') {
          const permanent = url.searchParams.get('permanent') === '1';
          const out = db.deleteNote(noteId, permanent);
          triggerSync(2500);
          return sendJson(res, 200, out);
        }
      }

      // ===== Images =====
      if (pathname === '/api/images' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const dataUrl = String(body.data || body.base64 || '');
        const match = dataUrl.match(/^data:([^;]+);base64,(.+)$/s);
        const mime = match ? match[1] : body.mime || 'image/png';
        const b64 = match ? match[2] : dataUrl;
        const buffer = Buffer.from(b64, 'base64');
        const saved = db.saveImageBuffer({
          buffer,
          originalName: body.fileName || body.file_name || 'image.png',
          mime,
          ownerId: body.ownerId || body.owner_id || '',
        });
        triggerSync(3000);
        return sendJson(res, 200, saved);
      }
      if (pathname.startsWith('/note-img/') && req.method === 'GET') {
        const rawName = decodeURIComponent(pathname.slice('/note-img/'.length));
        const info = db.getImagePath(rawName);
        if (!info) return sendJson(res, 404, { error: '图片不存在' });
        serveFileWithEtag(req, res, info);
        return;
      }

      // ===== Drawings (MacBrush Vector Studio) =====
      if (pathname === '/api/drawings' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const out = db.saveDrawing(body);
        triggerSync(3000);
        return sendJson(res, 200, out);
      }
      if (pathname.startsWith('/api/drawings/') && req.method === 'GET') {
        const drawingId = decodeURIComponent(pathname.slice('/api/drawings/'.length));
        const drawing = db.getDrawing(drawingId);
        if (!drawing) return sendJson(res, 404, { error: '绘图记录不存在' });
        return sendJson(res, 200, drawing);
      }

      // ===== External .md File Endpoints =====
      if (pathname === '/api/md/open' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const fp = String(body.filePath || '').trim();
        if (!fp || !fs.existsSync(fp)) {
          return sendJson(res, 404, { error: '文件不存在: ' + fp });
        }
        const resolved = path.resolve(fp);
        const ext = path.extname(resolved).toLowerCase();
        if (!ALLOWED_MD_OPEN_EXT.has(ext)) {
          return sendJson(res, 400, { error: '仅支持打开 Markdown、Excalidraw 或纯文本文件' });
        }
        const stat = fs.statSync(resolved);
        if (!stat.isFile()) return sendJson(res, 400, { error: '路径不是文件' });
        const content = fs.readFileSync(resolved, 'utf8');
        return sendJson(res, 200, {
          filePath: resolved,
          fileName: path.basename(resolved),
          baseDir: path.dirname(resolved),
          content,
        });
      }
      if (pathname === '/api/md/save' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const fp = String(body.filePath || '').trim();
        if (!fp) return sendJson(res, 400, { error: '缺少文件路径' });
        const resolved = path.resolve(fp);
        const ext = path.extname(resolved).toLowerCase();
        if (!['.md', '.markdown', '.txt', '.mdown'].includes(ext)) {
          return sendJson(res, 400, { error: '仅支持保存 Markdown 或纯文本文件' });
        }
        const text = String(body.content || '');
        const tmpPath = `${resolved}.sapphire.tmp-${process.pid}-${Date.now()}`;
        try {
          fs.writeFileSync(tmpPath, text, 'utf8');
          fs.renameSync(tmpPath, resolved);
        } catch (err) {
          try {
            if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
          } catch {
            // ignore cleanup error
          }
          if (err && (err.code === 'EPERM' || err.code === 'EXDEV' || err.code === 'EACCES')) {
            fs.writeFileSync(resolved, text, 'utf8');
          } else {
            throw err;
          }
        }
        return sendJson(res, 200, { ok: true, filePath: resolved, savedAt: new Date().toISOString() });
      }
      if (pathname === '/api/md/import-asset' && req.method === 'POST') {
        const body = await readJsonBody(req);
        let info = resolveSafeLocalAsset(body.baseDir, body.relPath);
        if (!info && body.fallbackSearch && body.baseDir && body.relPath) {
          const baseName = path.basename(decodeURIComponent(String(body.relPath)));
          const ext = path.extname(baseName).toLowerCase();
          if (baseName && baseName !== '.' && baseName !== '..' && ALLOWED_IMAGE_EXT.has(ext)) {
            const subDirs = ['', '附件', 'attachments', 'assets', 'Excalidraw', 'images'];
            let cur = path.resolve(body.baseDir);
            outer: for (let depth = 0; depth < 4; depth++) {
              for (const sub of subDirs) {
                const cand = sub ? path.join(cur, sub, baseName) : path.join(cur, baseName);
                if (fs.existsSync(cand) && fs.statSync(cand).isFile()) {
                  info = { filePath: cand, ext, mime: MIME_MAP[ext] || 'application/octet-stream' };
                  break outer;
                }
              }
              const parent = path.dirname(cur);
              if (parent === cur) break;
              cur = parent;
            }
          }
        }
        if (!info) return sendJson(res, 404, { error: '找不到本地图片资源' });
        const buffer = fs.readFileSync(info.filePath);
        const saved = db.saveImageBuffer({
          buffer,
          originalName: path.basename(info.filePath),
          mime: info.mime,
          ownerId: body.ownerId || 'md_import',
        });
        return sendJson(res, 200, saved);
      }
      if (pathname === '/api/local-asset' && req.method === 'GET') {
        const baseDir = url.searchParams.get('base') || '';
        const relPath = url.searchParams.get('rel') || '';
        const info = resolveSafeLocalAsset(baseDir, relPath);
        if (!info) return sendJson(res, 404, { error: '资源不存在' });
        serveFileWithEtag(req, res, info);
        return;
      }

      // ===== Export note HTML/MD helper (reads images for single-file HTML / assets folder) =====
      if (pathname === '/api/export/note-assets' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const names = Array.isArray(body.fileNames) ? body.fileNames : [];
        const assets = {};
        for (const n of names) {
          const info = db.getImagePath(n);
          if (info) {
            const buf = fs.readFileSync(info.filePath);
            assets[n] = {
              mime: info.mime,
              base64: buf.toString('base64'),
            };
          }
        }
        return sendJson(res, 200, { assets });
      }

      // ===== AI Assistant Proxy (DeepSeek / OpenAI-compatible) =====
      if (pathname === '/api/ai/test' && req.method === 'POST') {
        const body = await readJsonBody(req, 1024 * 1024);
        const cfg = mergeAiConfig(db.getSettings().ai, body);
        const chatUrl = resolveChatCompletionsUrl(cfg.baseUrl);
        if (!cfg.model) return sendJson(res, 400, { error: '请填写模型名称 (Model)' });
        if (cfg.provider !== 'ollama' && !cfg.apiKey) {
          return sendJson(res, 400, { error: '请先填写 API Token' });
        }
        const headers = { 'Content-Type': 'application/json' };
        if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15000);
        const t0 = Date.now();
        try {
          const upstream = await fetch(chatUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify({
              model: cfg.model,
              messages: [{ role: 'user', content: '回复 OK' }],
              max_tokens: 16,
              stream: false,
            }),
            signal: controller.signal,
          });
          const latencyMs = Date.now() - t0;
          const rawText = await upstream.text();
          if (!upstream.ok) {
            return sendJson(
              res,
              upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502,
              { error: formatAiUpstreamError(upstream.status, rawText) }
            );
          }
          let reply = 'OK';
          try {
            const parsed = JSON.parse(rawText);
            const c = parsed?.choices?.[0]?.message?.content;
            if (typeof c === 'string' && c.trim()) reply = c.trim().slice(0, 80);
          } catch {
            // keep default reply
          }
          return sendJson(res, 200, { ok: true, latencyMs, model: cfg.model, reply });
        } catch (err) {
          if (err && err.name === 'AbortError') {
            return sendJson(res, 504, { error: '连接 AI 服务超时（15 秒），请检查网络或接口地址' });
          }
          return sendJson(res, 502, {
            error: `无法连接 AI 服务：${err && err.message ? err.message : '网络异常'}`,
          });
        } finally {
          clearTimeout(timer);
        }
      }

      if (pathname === '/api/ai/chat' && req.method === 'POST') {
        const body = await readJsonBody(req, 4 * 1024 * 1024);
        const cfg = mergeAiConfig(db.getSettings().ai, body.ai);
        const chatUrl = resolveChatCompletionsUrl(cfg.baseUrl);
        if (!cfg.model) return sendJson(res, 400, { error: '请先在设置中填写模型名称' });
        if (cfg.provider !== 'ollama' && !cfg.apiKey) {
          return sendJson(res, 400, { error: '请先在设置中填写 API Token' });
        }
        if (!Array.isArray(body.messages) || body.messages.length === 0) {
          return sendJson(res, 400, { error: '缺少对话内容 messages' });
        }

        const headers = { 'Content-Type': 'application/json' };
        if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 90000);
        let clientClosed = false;
        req.on('close', () => {
          if (!res.writableEnded) {
            clientClosed = true;
            controller.abort();
          }
        });

        try {
          const payload = {
            model: cfg.model,
            messages: body.messages,
            stream: true,
          };
          if (typeof body.temperature === 'number' && Number.isFinite(body.temperature)) {
            payload.temperature = body.temperature;
          }
          const upstream = await fetch(chatUrl, {
            method: 'POST',
            headers,
            body: JSON.stringify(payload),
            signal: controller.signal,
          });
          if (!upstream.ok) {
            const errText = await upstream.text().catch(() => '');
            return sendJson(
              res,
              upstream.status >= 400 && upstream.status < 600 ? upstream.status : 502,
              { error: formatAiUpstreamError(upstream.status, errText) }
            );
          }

          res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no',
          });
          const writeEvent = (obj) => {
            if (!res.writableEnded && !clientClosed) {
              res.write(`data: ${JSON.stringify(obj)}\n\n`);
            }
          };

          const ctype = upstream.headers.get('content-type') || '';
          if (ctype.includes('application/json') || !upstream.body) {
            const rawText = await upstream.text();
            try {
              const parsed = JSON.parse(rawText);
              const content = parsed?.choices?.[0]?.message?.content;
              if (typeof content === 'string' && content) {
                writeEvent({ type: 'delta', text: content });
              }
              writeEvent({ type: 'done' });
            } catch {
              writeEvent({ type: 'error', error: '解析 AI 响应失败' });
            }
            if (!res.writableEnded) res.end();
            return;
          }

          const reader = upstream.body.getReader();
          const decoder = new TextDecoder('utf-8');
          let buffer = '';
          let sentReasoningNotice = false;
          let finished = false;

          while (!clientClosed) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() ?? '';

            for (const line of lines) {
              const trimmed = line.trim();
              if (!trimmed || !trimmed.startsWith('data:')) continue;
              const dataStr = trimmed.slice(5).trim();
              if (!dataStr) continue;
              if (dataStr === '[DONE]') {
                writeEvent({ type: 'done' });
                finished = true;
                break;
              }
              try {
                const chunk = JSON.parse(dataStr);
                const delta = chunk?.choices?.[0]?.delta;
                if (delta?.reasoning_content && !sentReasoningNotice) {
                  sentReasoningNotice = true;
                  writeEvent({ type: 'reasoning' });
                }
                if (typeof delta?.content === 'string' && delta.content.length > 0) {
                  writeEvent({ type: 'delta', text: delta.content });
                } else if (typeof chunk?.choices?.[0]?.text === 'string' && chunk.choices[0].text.length > 0) {
                  writeEvent({ type: 'delta', text: chunk.choices[0].text });
                }
              } catch {
                // ignore partial/comment SSE chunk
              }
            }
            if (finished) break;
          }

          if (!finished && !clientClosed) writeEvent({ type: 'done' });
          if (!res.writableEnded) res.end();
          return;
        } catch (err) {
          if (clientClosed) {
            if (!res.writableEnded) res.end();
            return;
          }
          const msg =
            err && err.name === 'AbortError'
              ? 'AI 响应超时（90 秒），请稍后重试'
              : `AI 请求中断：${err && err.message ? err.message : '网络异常'}`;
          if (res.headersSent) {
            if (!res.writableEnded) {
              res.write(`data: ${JSON.stringify({ type: 'error', error: msg })}\n\n`);
              res.end();
            }
            return;
          }
          return sendJson(res, err && err.name === 'AbortError' ? 504 : 502, { error: msg });
        } finally {
          clearTimeout(timer);
        }
      }

      // ===== Static Frontend =====
      if (distDir && fs.existsSync(distDir)) {
        const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^\/+/, '');
        const resolvedDist = path.resolve(distDir);
        const target = path.resolve(resolvedDist, rel);
        if (target.startsWith(resolvedDist) && fs.existsSync(target) && fs.statSync(target).isFile()) {
          const ext = path.extname(target).toLowerCase();
          res.writeHead(200, {
            'Content-Type': STATIC_MIME[ext] || 'application/octet-stream',
            'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
          });
          fs.createReadStream(target).pipe(res);
          return;
        }
        // SPA fallback
        const indexPath = path.join(resolvedDist, 'index.html');
        if (fs.existsSync(indexPath)) {
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' });
          fs.createReadStream(indexPath).pipe(res);
          return;
        }
      }

      sendJson(res, 404, { error: 'Not Found' });
    } catch (err) {
      const status = err && typeof err.status === 'number' ? err.status : 500;
      sendJson(res, status, { error: err && err.message ? err.message : '服务器内部错误' });
    }
  });

  return server;
}

function listenWithFallback(server, host = '127.0.0.1', startPort = 8899, endPort = 8920) {
  return new Promise((resolve, reject) => {
    let port = startPort;
    const onListening = () => {
      server.removeListener('error', onError);
      resolve(port);
    };
    const onError = (err) => {
      if (err && err.code === 'EADDRINUSE' && port < endPort) {
        port += 1;
        server.listen(port, host);
        return;
      }
      server.removeListener('listening', onListening);
      server.removeListener('error', onError);
      reject(err);
    };
    server.on('error', onError);
    server.once('listening', onListening);
    server.listen(port, host);
  });
}

module.exports = {
  createNotebookServer,
  listenWithFallback,
};
