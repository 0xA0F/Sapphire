'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { NotebookDB, ALLOWED_IMAGE_EXT, MIME_MAP } = require('./db.cjs');

const DEFAULT_SYNCED_SETTINGS = {
  theme: 'light',
  imageSize: 'medium',
  lastHighlightColor: '#fef08a',
  lastTextColor: '#dc2626',
  ai: {
    provider: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: '',
    model: 'gpt-4o-mini',
    customPrompts: [],
  },
};

const DEFAULT_LOCAL_UI = {
  zoom: 100,
  sidebarWidth: 280,
  sidebarCollapsed: false,
  collapsedFolders: [],
};

const LOCAL_UI_KEYS = new Set(Object.keys(DEFAULT_LOCAL_UI));

const DEFAULT_SETTINGS = {
  ...DEFAULT_SYNCED_SETTINGS,
  ...DEFAULT_LOCAL_UI,
};

const SKIP_DIRS = new Set([
  '.sapphire',
  '.trash',
  '.obsidian',
  '.git',
  '附件',
  'assets',
  'note_images',
  'drawings',
  'backups',
  'node_modules',
]);

function genId(prefix) {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
}

function nowIso() {
  return new Date().toISOString();
}

function sanitizeFileName(raw, fallback = '未命名笔记') {
  let s = String(raw || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '')
    .slice(0, 80);
  if (!s || s === '.' || s === '..') s = fallback;
  return s;
}

function stripHtmlToPlain(html) {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function stripMarkdownToPlain(md) {
  return String(md || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_`~>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function extractImagesFromContent(body) {
  const found = new Set();
  const text = String(body || '');
  const re = /(?:\/note-img\/|附件\/|note_images\/)([a-zA-Z0-9._-]+\.(?:png|jpe?g|gif|webp|svg|bmp))/gi;
  let m;
  while ((m = re.exec(text)) !== null) found.add(m[1]);
  const re2 = /data-note-img="([^"]+)"/gi;
  while ((m = re2.exec(text)) !== null) found.add(m[1]);
  return Array.from(found);
}

function atomicWriteFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.sapphire.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(tmp, content, 'utf8');
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try {
      if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    } catch {
      // ignore
    }
    if (err && (err.code === 'EPERM' || err.code === 'EXDEV' || err.code === 'EACCES')) {
      fs.writeFileSync(filePath, content, 'utf8');
    } else {
      throw err;
    }
  }
}

function yamlEscape(val) {
  const s = String(val ?? '');
  if (s === '' || /[:#\[\]{}&*!|>'"%@`\n\r]/.test(s) || /^\s|\s$/.test(s)) {
    return JSON.stringify(s);
  }
  return s;
}

function serializeFrontmatter(meta) {
  const lines = ['---'];
  for (const [k, v] of Object.entries(meta)) {
    if (v === undefined || v === null || v === '') continue;
    if (typeof v === 'boolean' || typeof v === 'number') {
      lines.push(`${k}: ${v}`);
    } else {
      lines.push(`${k}: ${yamlEscape(v)}`);
    }
  }
  lines.push('---', '');
  return lines.join('\n');
}

function parseYamlValue(raw) {
  const v = String(raw || '').trim();
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
    try {
      if (v.startsWith('"')) return JSON.parse(v);
      return v.slice(1, -1).replace(/''/g, "'");
    } catch {
      return v.slice(1, -1);
    }
  }
  return v;
}

function parseFrontmatter(content) {
  const text = String(content || '');
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { meta: {}, body: text };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const val = line.slice(idx + 1).trim();
    if (key) meta[key] = parseYamlValue(val);
  }
  return { meta, body: text.slice(m[0].length) };
}

function relativePrefixToRoot(relDir) {
  if (!relDir) return '';
  const parts = relDir.split('/').filter(Boolean);
  return '../'.repeat(parts.length);
}

/**
 * Rewrite `/note-img/foo.png` <-> `<prefix>附件/foo.png` so .md files
 * render images natively inside Obsidian/Typora/VS Code AND Sapphire!
 */
function rewriteImagesForDisk(body, relDir) {
  const prefix = `${relativePrefixToRoot(relDir)}附件/`;
  return String(body || '').replace(
    /\/note-img\/([a-zA-Z0-9._-]+)/g,
    `${prefix}$1`
  );
}

function rewriteImagesForEditor(body) {
  return String(body || '')
    .replace(/(?:\.\.\/)*附件\/([a-zA-Z0-9._-]+)/g, '/note-img/$1')
    .replace(/(?:\.\.\/)*note_images\/([a-zA-Z0-9._-]+)/g, '/note-img/$1');
}

function safeCopyDir(src, dst) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dst, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dst, entry.name);
    if (entry.isDirectory()) safeCopyDir(s, d);
    else if (entry.isFile() && !fs.existsSync(d)) fs.copyFileSync(s, d);
  }
}

class VaultStore {
  constructor(dataDir, options = {}) {
    this.dataDir = path.resolve(dataDir);
    this.metaDir = path.join(this.dataDir, '.sapphire');
    this.trashDir = path.join(this.dataDir, '.trash');
    this.attachDir = path.join(this.dataDir, '附件');
    this.drawingsDir = path.join(this.dataDir, 'drawings');
    this.backupsDir = path.join(this.dataDir, 'backups');
    this.settingsFile = path.join(this.metaDir, 'settings.json');
    this.localUiFile = path.join(this.metaDir, 'local-ui.json');
    this.foldersFile = path.join(this.metaDir, 'folders.json');
    this.scratchpadFile = path.join(this.metaDir, 'scratchpad.json');
    this.migrationMarker = path.join(this.metaDir, 'migrated-from-sqlite.json');

    this.ensureDirs();
    this.migrateSplitSettings();

    if (options.initialSettings) {
      this.saveSettings(options.initialSettings);
    }

    // One-time lossless auto-migration if an existing SQLite user_notes.db is present
    const legacyDbPath = path.join(this.dataDir, 'user_notes.db');
    if (fs.existsSync(legacyDbPath) && !fs.existsSync(this.migrationMarker)) {
      this.migrateFromLegacySqlite(legacyDbPath);
    }

    // Purge expired trash (> 7 days) cleanly on startup & periodically
    this.purgeExpiredTrash(7);
    this._trashTimer = setInterval(() => {
      try {
        this.purgeExpiredTrash(7);
      } catch {
        // ignore
      }
    }, 30 * 60 * 1000);
    if (typeof this._trashTimer.unref === 'function') this._trashTimer.unref();

    // Seed welcome note on brand-new empty vault (unless skipWelcomeSeed)
    if (!options.skipWelcomeSeed) {
      this.seedWelcomeIfNeeded();
    }
  }

  ensureDirs() {
    for (const d of [
      this.dataDir,
      this.metaDir,
      this.trashDir,
      this.attachDir,
      this.drawingsDir,
    ]) {
      fs.mkdirSync(d, { recursive: true });
    }
  }

  close() {
    if (this._trashTimer) {
      clearInterval(this._trashTimer);
      this._trashTimer = null;
    }
  }

  // ===== Settings (split: .sapphire/settings.json synced, .sapphire/local-ui.json per-device) =====
  readJsonSafe(filePath) {
    try {
      if (fs.existsSync(filePath)) {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
      }
    } catch {
      // ignore corrupted file
    }
    return {};
  }

  migrateSplitSettings() {
    if (!fs.existsSync(this.settingsFile)) return;
    const raw = this.readJsonSafe(this.settingsFile);
    let hasLegacyLocal = false;
    const extractedLocal = {};
    const pureSynced = {};
    for (const [k, v] of Object.entries(raw)) {
      if (LOCAL_UI_KEYS.has(k)) {
        hasLegacyLocal = true;
        extractedLocal[k] = v;
      } else {
        pureSynced[k] = v;
      }
    }
    if (!hasLegacyLocal) return;
    const curLocal = this.readJsonSafe(this.localUiFile);
    const nextLocal = { ...DEFAULT_LOCAL_UI, ...extractedLocal, ...curLocal };
    atomicWriteFile(this.localUiFile, JSON.stringify(nextLocal, null, 2));
    atomicWriteFile(this.settingsFile, JSON.stringify(pureSynced, null, 2));
  }

  getSettings() {
    const rawSynced = this.readJsonSafe(this.settingsFile);
    const rawLocal = this.readJsonSafe(this.localUiFile);
    const synced = {};
    const fallbackLocal = {};
    for (const [k, v] of Object.entries(rawSynced)) {
      if (LOCAL_UI_KEYS.has(k)) fallbackLocal[k] = v;
      else synced[k] = v;
    }
    return {
      ...DEFAULT_SYNCED_SETTINGS,
      ...synced,
      ...DEFAULT_LOCAL_UI,
      ...fallbackLocal,
      ...rawLocal,
      ai: {
        ...DEFAULT_SYNCED_SETTINGS.ai,
        ...(synced.ai && typeof synced.ai === 'object' ? synced.ai : {}),
      },
    };
  }

  saveSettings(partial) {
    if (!partial || typeof partial !== 'object') return this.getSettings();
    const cur = this.getSettings();

    const syncedPatch = {};
    const localPatch = {};
    let hasSynced = false;
    let hasLocal = false;
    for (const [k, v] of Object.entries(partial)) {
      if (LOCAL_UI_KEYS.has(k)) {
        localPatch[k] = v;
        hasLocal = true;
      } else {
        syncedPatch[k] = v;
        hasSynced = true;
      }
    }

    if (hasSynced) {
      const existingSynced = {};
      for (const [k, v] of Object.entries(this.readJsonSafe(this.settingsFile))) {
        if (!LOCAL_UI_KEYS.has(k)) existingSynced[k] = v;
      }
      const nextSynced = { ...DEFAULT_SYNCED_SETTINGS, ...existingSynced, ...syncedPatch };
      if (syncedPatch.ai && typeof syncedPatch.ai === 'object') {
        nextSynced.ai = { ...cur.ai, ...syncedPatch.ai };
      } else {
        nextSynced.ai = cur.ai;
      }
      atomicWriteFile(this.settingsFile, JSON.stringify(nextSynced, null, 2));
    }

    if (hasLocal) {
      const existingLocal = { ...DEFAULT_LOCAL_UI, ...this.readJsonSafe(this.localUiFile) };
      const nextLocal = { ...existingLocal, ...localPatch };
      atomicWriteFile(this.localUiFile, JSON.stringify(nextLocal, null, 2));
    }

    return this.getSettings();
  }

  // ===== Folders (.sapphire/folders.json synced with real OS folders) =====
  readFoldersMeta() {
    try {
      if (fs.existsSync(this.foldersFile)) {
        const arr = JSON.parse(fs.readFileSync(this.foldersFile, 'utf8'));
        if (Array.isArray(arr)) return arr;
      }
    } catch {
      // ignore
    }
    return [];
  }

  writeFoldersMeta(folders) {
    atomicWriteFile(this.foldersFile, JSON.stringify(folders, null, 2));
  }

  listFolders() {
    const meta = this.readFoldersMeta();
    const byPath = new Map();
    for (const f of meta) {
      if (f && f.folder_id && f.name) byPath.set(f.folder_id, f);
    }

    // Discover any folders created externally in Finder / Obsidian!
    const valid = meta.filter((f) => {
      if (!f?.folder_id) return false;
      return true;
    });
    const relPathSet = new Set();
    const pathMap = this.buildFolderPathMap(valid);
    for (const f of valid) {
      const p = pathMap.get(f.folder_id);
      if (p) relPathSet.add(p);
    }

    let changed = false;
    const scanDirs = (absDir, relPrefix, parentId) => {
      let entries = [];
      try {
        entries = fs.readdirSync(absDir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        if (!ent.isDirectory()) continue;
        if (SKIP_DIRS.has(ent.name) || ent.name.startsWith('.')) continue;
        const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
        let existing = valid.find((f) => pathMap.get(f.folder_id) === rel);
        if (!existing) {
          existing = {
            folder_id: genId('fld'),
            name: ent.name,
            parent_id: parentId,
            sort_order: valid.filter((f) => (f.parent_id || '') === parentId).length,
            created_at: nowIso(),
          };
          valid.push(existing);
          pathMap.set(existing.folder_id, rel);
          changed = true;
        }
        scanDirs(path.join(absDir, ent.name), rel, existing.folder_id);
      }
    };
    scanDirs(this.dataDir, '', '');
    if (changed) this.writeFoldersMeta(valid);

    return valid.sort((a, b) => {
      const pa = a.parent_id || '';
      const pb = b.parent_id || '';
      if (pa !== pb) return pa.localeCompare(pb);
      return (a.sort_order || 0) - (b.sort_order || 0) || a.name.localeCompare(b.name, 'zh-CN');
    });
  }

  buildFolderPathMap(foldersInput) {
    const folders = foldersInput || this.readFoldersMeta();
    const byId = new Map(folders.map((f) => [f.folder_id, f]));
    const cache = new Map();
    const resolve = (fid, seen = new Set()) => {
      if (!fid || seen.has(fid)) return '';
      if (cache.has(fid)) return cache.get(fid);
      const f = byId.get(fid);
      if (!f) return '';
      seen.add(fid);
      const parentPath = f.parent_id ? resolve(f.parent_id, seen) : '';
      const full = parentPath ? `${parentPath}/${f.name}` : f.name;
      cache.set(fid, full);
      return full;
    };
    for (const f of folders) resolve(f.folder_id);
    return cache;
  }

  wouldCreateFolderCycle(folderId, targetParentId) {
    if (!targetParentId) return false;
    if (folderId === targetParentId) return true;
    const byId = new Map(this.readFoldersMeta().map((f) => [f.folder_id, f]));
    let cur = targetParentId;
    const seen = new Set();
    while (cur && !seen.has(cur)) {
      if (cur === folderId) return true;
      seen.add(cur);
      const f = byId.get(cur);
      cur = f ? f.parent_id || '' : '';
    }
    return false;
  }

  saveFolder({ folder_id, name, parent_id = '', sort_order }) {
    const cleanName = sanitizeFileName(name, '新建分组');
    const folders = this.readFoldersMeta();
    const fid = folder_id || genId('fld');
    const pid = parent_id || '';
    const existing = folders.find((f) => f.folder_id === fid);
    if (existing) {
      return this.updateFolder(fid, { name: cleanName, parent_id: pid });
    }
    const order =
      typeof sort_order === 'number'
        ? sort_order
        : folders.filter((f) => (f.parent_id || '') === pid).length;
    const next = {
      folder_id: fid,
      name: cleanName,
      parent_id: pid,
      sort_order: order,
      created_at: nowIso(),
    };
    folders.push(next);
    const pathMap = this.buildFolderPathMap(folders);
    const relDir = pathMap.get(fid);
    if (relDir) fs.mkdirSync(path.join(this.dataDir, relDir), { recursive: true });
    this.writeFoldersMeta(folders);
    return next;
  }

  updateFolder(folderId, { name, parent_id }) {
    const folders = this.readFoldersMeta();
    const idx = folders.findIndex((f) => f.folder_id === folderId);
    if (idx < 0) throw new Error('分组不存在');
    const oldMap = this.buildFolderPathMap(folders);
    const oldRel = oldMap.get(folderId) || '';
    const cur = folders[idx];
    const nextName = name !== undefined ? sanitizeFileName(name, cur.name) : cur.name;
    const nextParent = parent_id !== undefined ? parent_id || '' : cur.parent_id || '';
    if (this.wouldCreateFolderCycle(folderId, nextParent)) {
      throw new Error('不能把分组移动到自身或子分组下面');
    }
    folders[idx] = { ...cur, name: nextName, parent_id: nextParent };
    const newMap = this.buildFolderPathMap(folders);
    const newRel = newMap.get(folderId) || '';

    if (oldRel && newRel && oldRel !== newRel) {
      const srcAbs = path.join(this.dataDir, oldRel);
      const dstAbs = path.join(this.dataDir, newRel);
      if (fs.existsSync(srcAbs)) {
        fs.mkdirSync(path.dirname(dstAbs), { recursive: true });
        if (!fs.existsSync(dstAbs)) {
          fs.renameSync(srcAbs, dstAbs);
        } else {
          safeCopyDir(srcAbs, dstAbs);
          fs.rmSync(srcAbs, { recursive: true, force: true });
        }
      }
      // Rewrite relative image paths for any .md inside moved folder if nesting depth changed
      if (fs.existsSync(dstAbs)) {
        this._rewriteDepthForFolderTree(dstAbs, newRel);
      }
    }
    this.writeFoldersMeta(folders);
    return folders[idx];
  }

  _rewriteDepthForFolderTree(absDir, relDir) {
    for (const ent of fs.readdirSync(absDir, { withFileTypes: true })) {
      const p = path.join(absDir, ent.name);
      if (ent.isDirectory()) {
        this._rewriteDepthForFolderTree(p, `${relDir}/${ent.name}`);
      } else if (ent.isFile() && ent.name.endsWith('.md')) {
        const raw = fs.readFileSync(p, 'utf8');
        const { meta, body } = parseFrontmatter(raw);
        const normalized = rewriteImagesForEditor(body);
        const nextBody = rewriteImagesForDisk(normalized, relDir);
        if (nextBody !== body) {
          atomicWriteFile(p, serializeFrontmatter(meta) + nextBody);
        }
      }
    }
  }

  reorderFolders(parentId, orderedFolderIds) {
    const pid = parentId || '';
    const folders = this.readFoldersMeta();
    const orderSet = new Map();
    (orderedFolderIds || []).forEach((id, i) => orderSet.set(id, i));
    const oldMap = this.buildFolderPathMap(folders);

    for (const f of folders) {
      if (orderSet.has(f.folder_id)) {
        if ((f.parent_id || '') !== pid && !this.wouldCreateFolderCycle(f.folder_id, pid)) {
          const oldRel = oldMap.get(f.folder_id);
          f.parent_id = pid;
          const newMap = this.buildFolderPathMap(folders);
          const newRel = newMap.get(f.folder_id);
          if (oldRel && newRel && oldRel !== newRel) {
            const srcAbs = path.join(this.dataDir, oldRel);
            const dstAbs = path.join(this.dataDir, newRel);
            if (fs.existsSync(srcAbs) && !fs.existsSync(dstAbs)) {
              fs.mkdirSync(path.dirname(dstAbs), { recursive: true });
              fs.renameSync(srcAbs, dstAbs);
              this._rewriteDepthForFolderTree(dstAbs, newRel);
            }
          }
        }
        f.sort_order = orderSet.get(f.folder_id);
      }
    }
    this.writeFoldersMeta(folders);
    return { ok: true };
  }

  deleteFolderSafely(folderId) {
    const folders = this.readFoldersMeta();
    const target = folders.find((f) => f.folder_id === folderId);
    if (!target) throw new Error('分组不存在');
    const pathMap = this.buildFolderPathMap(folders);
    const parentId = target.parent_id || '';
    const targetRel = pathMap.get(folderId) || '';
    const parentRel = parentId ? pathMap.get(parentId) || '' : '';
    const targetAbs = path.join(this.dataDir, targetRel);
    const parentAbs = parentRel ? path.join(this.dataDir, parentRel) : this.dataDir;

    let movedFolders = 0;
    let movedNotes = 0;

    // Move child folders up one level safely
    for (const f of folders) {
      if ((f.parent_id || '') === folderId) {
        f.parent_id = parentId;
        movedFolders++;
      }
    }

    // Move direct notes and child dirs on disk into parentAbs
    if (targetRel && fs.existsSync(targetAbs)) {
      fs.mkdirSync(parentAbs, { recursive: true });
      for (const ent of fs.readdirSync(targetAbs, { withFileTypes: true })) {
        const src = path.join(targetAbs, ent.name);
        let dst = path.join(parentAbs, ent.name);
        if (fs.existsSync(dst) && ent.isFile()) {
          const ext = path.extname(ent.name);
          const base = path.basename(ent.name, ext);
          let c = 2;
          while (fs.existsSync(dst)) {
            dst = path.join(parentAbs, `${base} (${c++})${ext}`);
          }
        }
        if (ent.isFile() && ent.name.endsWith('.md')) {
          const raw = fs.readFileSync(src, 'utf8');
          const { meta, body } = parseFrontmatter(raw);
          const nextBody = rewriteImagesForDisk(rewriteImagesForEditor(body), parentRel);
          atomicWriteFile(dst, serializeFrontmatter(meta) + nextBody);
          fs.unlinkSync(src);
          movedNotes++;
        } else if (ent.isDirectory() && !fs.existsSync(dst)) {
          fs.renameSync(src, dst);
          this._rewriteDepthForFolderTree(dst, parentRel ? `${parentRel}/${ent.name}` : ent.name);
        }
      }
      try {
        fs.rmSync(targetAbs, { recursive: true, force: true });
      } catch {
        // ignore
      }
    }

    const remaining = folders.filter((f) => f.folder_id !== folderId);
    this.writeFoldersMeta(remaining);
    return { ok: true, movedFolders, movedNotes };
  }

  // ===== Note file scanning & indexing =====
  _scanMarkdownFiles(isTrash = false) {
    const results = [];
    const folders = isTrash ? [] : this.listFolders();
    const pathMap = isTrash ? new Map() : this.buildFolderPathMap(folders);
    const folderIdByRel = new Map();
    for (const [fid, rel] of pathMap.entries()) folderIdByRel.set(rel, fid);

    const walk = (absDir, relDir) => {
      let entries = [];
      try {
        entries = fs.readdirSync(absDir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        const abs = path.join(absDir, ent.name);
        if (ent.isDirectory()) {
          if (!isTrash && (SKIP_DIRS.has(ent.name) || ent.name.startsWith('.'))) continue;
          const nextRel = relDir ? `${relDir}/${ent.name}` : ent.name;
          walk(abs, nextRel);
        } else if (ent.isFile() && ent.name.toLowerCase().endsWith('.md') && !ent.name.startsWith('.')) {
          results.push({
            absPath: abs,
            relDir,
            folderId: isTrash ? '' : folderIdByRel.get(relDir) || '',
            folderPath: isTrash ? '' : relDir,
            fileName: ent.name,
          });
        }
      }
    };

    if (isTrash) walk(this.trashDir, '');
    else walk(this.dataDir, '');
    return results;
  }

  _readNoteFromDisk(entry, isTrash = false) {
    const raw = fs.readFileSync(entry.absPath, 'utf8');
    const stat = fs.statSync(entry.absPath);
    const { meta, body } = parseFrontmatter(raw);
    const id = meta.id ? String(meta.id) : `md_${crypto.createHash('sha1').update((isTrash ? 'trash:' : '') + entry.relDir + '/' + entry.fileName).digest('hex').slice(0, 12)}`;
    const baseTitle = entry.fileName.replace(/\.md$/i, '');
    const title = meta.title ? String(meta.title) : baseTitle;
    const isHtmlBody = meta.body_format === 'html' || /^\s*<(p|h[1-6]|div|ul|ol|table|blockquote|pre|img)\b/i.test(body.trim());
    const editorBody = rewriteImagesForEditor(body);
    const plain = isHtmlBody ? stripHtmlToPlain(editorBody) : stripMarkdownToPlain(editorBody);
    const images = extractImagesFromContent(body);
    const createdAt = meta.created ? String(meta.created) : stat.birthtime.toISOString();
    const updatedAt = meta.updated ? String(meta.updated) : stat.mtime.toISOString();
    const deletedAt = isTrash ? (meta.deleted_at ? String(meta.deleted_at) : stat.mtime.toISOString()) : null;

    return {
      note_id: id,
      folder_id: entry.folderId,
      folder: entry.folderPath || (meta.folder ? String(meta.folder) : ''),
      title,
      important: Boolean(meta.important),
      pinned: Boolean(meta.pinned),
      remark: meta.remark ? String(meta.remark) : '',
      sort_order: typeof meta.order === 'number' ? meta.order : 0,
      created_at: createdAt,
      updated_at: updatedAt,
      deleted_at: deletedAt,
      html: isHtmlBody ? editorBody : '',
      markdown: isHtmlBody ? '' : editorBody,
      body_format: isHtmlBody ? 'html' : 'markdown',
      plain_text: plain,
      images_json: JSON.stringify(images),
      image_count: images.length,
      snippet: plain.replace(/\s+/g, ' ').trim().slice(0, 90),
      _absPath: entry.absPath,
      _relDir: entry.relDir,
      _meta: meta,
    };
  }

  _findNoteFileById(noteId, includeTrash = false) {
    for (const entry of this._scanMarkdownFiles(false)) {
      const n = this._readNoteFromDisk(entry, false);
      if (n.note_id === noteId) return { note: n, isTrash: false };
    }
    if (includeTrash) {
      for (const entry of this._scanMarkdownFiles(true)) {
        const n = this._readNoteFromDisk(entry, true);
        if (n.note_id === noteId) return { note: n, isTrash: true };
      }
    }
    return null;
  }

  _uniqueNotePath(absDir, title, excludeAbsPath = '') {
    const base = sanitizeFileName(title, '未命名笔记');
    let candidate = path.join(absDir, `${base}.md`);
    let n = 2;
    while (
      fs.existsSync(candidate) &&
      path.resolve(candidate) !== path.resolve(excludeAbsPath || '')
    ) {
      candidate = path.join(absDir, `${base} (${n++}).md`);
    }
    return candidate;
  }

  // ===== Trash 7-day auto-purge =====
  purgeExpiredTrash(retentionDays = 7) {
    const cutoff = Date.now() - retentionDays * 86400_000;
    let purged = 0;
    for (const entry of this._scanMarkdownFiles(true)) {
      try {
        const n = this._readNoteFromDisk(entry, true);
        const ts = new Date(n.deleted_at || 0).getTime();
        if (Number.isFinite(ts) && ts < cutoff) {
          fs.unlinkSync(entry.absPath);
          purged++;
        }
      } catch {
        // ignore
      }
    }
    return purged;
  }

  // ===== Public Notes API (exact NotebookDB compatibility!) =====
  listNotes({ q = '', important = false, trash = false } = {}) {
    if (trash) this.purgeExpiredTrash(7);
    const entries = this._scanMarkdownFiles(Boolean(trash));
    const query = String(q || '').trim().toLowerCase();
    let list = entries.map((e) => {
      const n = this._readNoteFromDisk(e, Boolean(trash));
      return {
        note_id: n.note_id,
        folder: n.folder,
        folder_id: n.folder_id,
        title: n.title,
        important: n.important,
        pinned: n.pinned,
        remark: n.remark,
        sort_order: n.sort_order,
        created_at: n.created_at,
        updated_at: n.updated_at,
        deleted_at: n.deleted_at,
        snippet: n.snippet,
        image_count: n.image_count,
        _plain: n.plain_text,
      };
    });

    if (important) list = list.filter((n) => n.important);
    if (query) {
      list = list.filter(
        (n) =>
          n.title.toLowerCase().includes(query) ||
          n.folder.toLowerCase().includes(query) ||
          n.remark.toLowerCase().includes(query) ||
          n._plain.toLowerCase().includes(query)
      );
    }

    list.sort((a, b) => {
      if (trash) {
        return new Date(b.deleted_at || 0).getTime() - new Date(a.deleted_at || 0).getTime();
      }
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if ((a.folder_id || '') !== (b.folder_id || '')) {
        return (a.folder_id || '').localeCompare(b.folder_id || '');
      }
      if (a.sort_order !== b.sort_order) return a.sort_order - b.sort_order;
      return new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime();
    });

    return list.map(({ _plain, ...rest }) => rest);
  }

  getNote(noteId) {
    const found = this._findNoteFileById(noteId, true);
    if (!found) return null;
    const { _absPath, _relDir, _meta, ...clean } = found.note;
    return clean;
  }

  saveNote(payload) {
    const id = payload.note_id || genId('note');
    const existingFound = payload.note_id ? this._findNoteFileById(id, true) : null;
    const existing = existingFound?.note || null;
    const isTrash = Boolean(existingFound?.isTrash);

    const folders = this.listFolders();
    const pathMap = this.buildFolderPathMap(folders);
    const folderId =
      payload.folder_id !== undefined ? payload.folder_id || '' : existing?.folder_id || '';
    const relDir = isTrash ? '' : folderId ? pathMap.get(folderId) || '' : '';
    const absDir = isTrash ? this.trashDir : relDir ? path.join(this.dataDir, relDir) : this.dataDir;
    fs.mkdirSync(absDir, { recursive: true });

    const title = payload.title !== undefined ? String(payload.title || '未命名笔记') : existing?.title || '未命名笔记';
    const createdAt = payload.created_at || existing?.created_at || nowIso();
    // Preserve updated_at when caller only toggles metadata like pinned/important/remark/folder_id
    const contentChanged =
      payload.html !== undefined ||
      payload.markdown !== undefined ||
      (payload.title !== undefined && existing && payload.title !== existing.title);
    const updatedAt = payload.updated_at || (contentChanged || !existing ? nowIso() : existing.updated_at);

    const pinned = payload.pinned !== undefined ? Boolean(payload.pinned) : Boolean(existing?.pinned);
    const important = payload.important !== undefined ? Boolean(payload.important) : Boolean(existing?.important);
    const remark = payload.remark !== undefined ? String(payload.remark) : existing?.remark || '';
    const sortOrder =
      payload.sort_order !== undefined
        ? Number(payload.sort_order)
        : existing
          ? existing.sort_order
          : this._scanMarkdownFiles(false).filter((e) => e.folderId === folderId).length;

    // Decide body & format: prefer clean markdown when supplied; otherwise keep HTML safely lossless
    let bodyFormat = existing?.body_format || 'html';
    let bodyContent = existing ? (existing.body_format === 'markdown' ? existing.markdown : existing.html) : '<p></p>';
    if (payload.markdown !== undefined && typeof payload.markdown === 'string') {
      bodyFormat = 'markdown';
      bodyContent = payload.markdown;
    } else if (payload.html !== undefined) {
      bodyFormat = 'html';
      bodyContent = payload.html;
    }

    const diskBody = rewriteImagesForDisk(bodyContent, relDir);
    const meta = {
      id,
      title,
      created: createdAt,
      updated: updatedAt,
      pinned,
      important,
      order: sortOrder,
      ...(remark ? { remark } : {}),
      ...(bodyFormat === 'html' ? { body_format: 'html' } : {}),
      ...(isTrash && existing?.deleted_at ? { deleted_at: existing.deleted_at } : {}),
    };

    const nextAbsPath = this._uniqueNotePath(absDir, title, existing?._absPath || '');
    atomicWriteFile(nextAbsPath, serializeFrontmatter(meta) + diskBody.replace(/^\n+/, ''));

    if (existing?._absPath && path.resolve(existing._absPath) !== path.resolve(nextAbsPath)) {
      try {
        if (fs.existsSync(existing._absPath)) fs.unlinkSync(existing._absPath);
      } catch {
        // ignore
      }
    }

    return this.getNote(id);
  }

  reorderNotes(folderId, orderedNoteIds) {
    const targetFolderId = folderId || '';
    (orderedNoteIds || []).forEach((nid, idx) => {
      const found = this._findNoteFileById(nid, false);
      if (!found) return;
      const cur = found.note;
      this.saveNote({
        note_id: nid,
        folder_id: targetFolderId,
        sort_order: idx,
        updated_at: cur.updated_at,
      });
    });
    return { ok: true };
  }

  deleteNote(noteId, permanent = false) {
    const found = this._findNoteFileById(noteId, true);
    if (!found) return { ok: false, error: '笔记不存在' };
    if (permanent || found.isTrash) {
      fs.unlinkSync(found.note._absPath);
      return { ok: true, permanent: true };
    }
    const raw = fs.readFileSync(found.note._absPath, 'utf8');
    const { meta, body } = parseFrontmatter(raw);
    meta.id = found.note.note_id;
    meta.title = found.note.title;
    meta.folder = found.note.folder;
    meta.deleted_at = nowIso();
    const trashBody = rewriteImagesForDisk(rewriteImagesForEditor(body), '');
    const dst = this._uniqueNotePath(this.trashDir, found.note.title, '');
    atomicWriteFile(dst, serializeFrontmatter(meta) + trashBody);
    fs.unlinkSync(found.note._absPath);
    return { ok: true, permanent: false };
  }

  emptyTrash() {
    let deleted = 0;
    for (const entry of this._scanMarkdownFiles(true)) {
      try {
        fs.unlinkSync(entry.absPath);
        deleted++;
      } catch {
        // ignore
      }
    }
    return { ok: true, deleted };
  }

  restoreNote(noteId) {
    const found = this._findNoteFileById(noteId, true);
    if (!found || !found.isTrash) throw new Error('回收站中未找到该笔记');
    const raw = fs.readFileSync(found.note._absPath, 'utf8');
    const { meta, body } = parseFrontmatter(raw);
    delete meta.deleted_at;
    const origFolder = meta.folder ? String(meta.folder) : '';
    const folders = this.listFolders();
    const pathMap = this.buildFolderPathMap(folders);
    let targetRel = '';
    for (const rel of pathMap.values()) {
      if (rel === origFolder) {
        targetRel = rel;
        break;
      }
    }
    delete meta.folder;
    const absDir = targetRel ? path.join(this.dataDir, targetRel) : this.dataDir;
    fs.mkdirSync(absDir, { recursive: true });
    const nextBody = rewriteImagesForDisk(rewriteImagesForEditor(body), targetRel);
    const dst = this._uniqueNotePath(absDir, String(meta.title || found.note.title), '');
    atomicWriteFile(dst, serializeFrontmatter(meta) + nextBody);
    fs.unlinkSync(found.note._absPath);
    return { ok: true };
  }

  // ===== Images (附件/) & Drawings (drawings/*.json + 附件/*.png) =====
  saveImageBuffer({ buffer, originalName = 'image.png', mime = 'image/png', ownerId = '', fixedFileName = '' }) {
    if (!buffer || !buffer.length) throw new Error('图片数据为空');
    const rawExt = path.extname(originalName || '').toLowerCase();
    const ext = ALLOWED_IMAGE_EXT.has(rawExt) ? rawExt : '.png';
    const fileName = fixedFileName || `img_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${ext}`;
    const filePath = path.join(this.attachDir, fileName);
    fs.writeFileSync(filePath, buffer);
    return {
      file_name: fileName,
      mime: MIME_MAP[ext] || mime || 'image/png',
      byte_size: buffer.length,
      url: `/note-img/${fileName}`,
      owner_id: ownerId,
    };
  }

  getImagePath(fileName) {
    const clean = path.basename(String(fileName || ''));
    if (!clean || clean === '.' || clean === '..') return null;
    const ext = path.extname(clean).toLowerCase();
    if (!ALLOWED_IMAGE_EXT.has(ext)) return null;
    const candidates = [
      path.join(this.attachDir, clean),
      path.join(this.dataDir, 'note_images', clean),
    ];
    for (const fp of candidates) {
      if (fs.existsSync(fp) && fs.statSync(fp).isFile()) {
        return { filePath: fp, ext, mime: MIME_MAP[ext] || 'application/octet-stream' };
      }
    }
    return null;
  }

  getScratchpad() {
    const fallbackNote = {
      id: genId('sp'),
      content: '',
      updatedAt: nowIso(),
    };
    const fallback = {
      activeId: fallbackNote.id,
      pinned: true,
      notes: [fallbackNote],
      updatedAt: fallbackNote.updatedAt,
    };
    if (!fs.existsSync(this.scratchpadFile)) return fallback;
    try {
      const parsed = JSON.parse(fs.readFileSync(this.scratchpadFile, 'utf8'));
      const rawNotes = Array.isArray(parsed?.notes) ? parsed.notes : [];
      const notes = rawNotes
        .filter((n) => n && typeof n === 'object')
        .map((n) => ({
          id: typeof n.id === 'string' && n.id.trim() ? n.id.trim() : genId('sp'),
          content: typeof n.content === 'string' ? n.content : '',
          updatedAt: typeof n.updatedAt === 'string' && n.updatedAt ? n.updatedAt : nowIso(),
        }));
      if (notes.length === 0) return fallback;
      const activeId = notes.some((n) => n.id === parsed?.activeId) ? parsed.activeId : notes[0].id;
      return {
        activeId,
        pinned: parsed?.pinned !== false,
        notes,
        updatedAt: typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : notes[0].updatedAt,
      };
    } catch {
      return fallback;
    }
  }

  saveScratchpad(payload = {}) {
    const rawNotes = Array.isArray(payload?.notes) ? payload.notes : [];
    const notes = rawNotes
      .filter((n) => n && typeof n === 'object')
      .slice(0, 50)
      .map((n) => ({
        id: typeof n.id === 'string' && n.id.trim() ? n.id.trim().slice(0, 80) : genId('sp'),
        content: typeof n.content === 'string' ? n.content : '',
        updatedAt: typeof n.updatedAt === 'string' && n.updatedAt ? n.updatedAt : nowIso(),
      }));
    if (notes.length === 0) {
      notes.push({ id: genId('sp'), content: '', updatedAt: nowIso() });
    }
    const activeId = notes.some((n) => n.id === payload?.activeId) ? payload.activeId : notes[0].id;
    const saved = {
      activeId,
      pinned: payload?.pinned !== false,
      notes,
      updatedAt: nowIso(),
    };
    atomicWriteFile(this.scratchpadFile, JSON.stringify(saved, null, 2));
    return saved;
  }

  promoteScratchpadNote({ content = '', title = '' } = {}) {
    const text = String(content || '');
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    const firstNonEmpty = (lines.find((l) => l.trim()) || '').trim();
    const derivedTitle = String(title || '').trim() || firstNonEmpty.slice(0, 40) || '随手记';
    const esc = (s) =>
      String(s)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
    const html = lines
      .map((line) => (line.trim() === '' ? '<p></p>' : `<p>${esc(line)}</p>`))
      .join('');
    return this.saveNote({
      title: derivedTitle,
      content: html || '<p></p>',
      folder_id: '',
    });
  }

  getDrawing(drawingId) {
    const clean = path.basename(String(drawingId || ''));
    if (!clean) return null;
    const jsonPath = path.join(this.drawingsDir, `${clean}.json`);
    if (!fs.existsSync(jsonPath)) return null;
    try {
      return JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
    } catch {
      return null;
    }
  }

  saveDrawing({
    drawing_id,
    note_id = '',
    png_base64,
    base_image_file_name = '',
    board_mode = 'whiteboard',
    canvas_width = 1200,
    canvas_height = 720,
    elements = [],
  }) {
    if (!png_base64 || typeof png_base64 !== 'string') {
      throw new Error('缺少绘图 PNG 数据');
    }
    const b64 = png_base64.replace(/^data:image\/png;base64,/, '');
    const buffer = Buffer.from(b64, 'base64');
    // Strict PNG magic byte & minimum size validation (prevents saving broken 0KB/3-byte files)
    if (
      buffer.length < 64 ||
      buffer[0] !== 0x89 ||
      buffer[1] !== 0x50 ||
      buffer[2] !== 0x4e ||
      buffer[3] !== 0x47
    ) {
      throw new Error('导出的绘图 PNG 数据无效或为空，已阻止覆盖原图');
    }

    const id = drawing_id || `drw_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const existing = this.getDrawing(id);
    const pngFileName = existing?.png_file_name || `${id}.png`;
    this.saveImageBuffer({
      buffer,
      originalName: pngFileName,
      mime: 'image/png',
      ownerId: note_id || id,
      fixedFileName: pngFileName,
    });

    const record = {
      drawing_id: id,
      note_id,
      png_file_name: pngFileName,
      base_image_file_name: base_image_file_name || '',
      board_mode: board_mode || 'whiteboard',
      canvas_width: Number(canvas_width) || 1200,
      canvas_height: Number(canvas_height) || 720,
      elements: Array.isArray(elements) ? elements : [],
      version: (existing?.version || 0) + 1,
      updated_at: nowIso(),
    };
    atomicWriteFile(path.join(this.drawingsDir, `${id}.json`), JSON.stringify(record, null, 2));
    return {
      drawing_id: id,
      png_file_name: pngFileName,
      base_image_file_name: record.base_image_file_name,
      url: `/note-img/${pngFileName}`,
      version: record.version,
    };
  }

  // ===== One-time lossless auto-migration from legacy SQLite (user_notes.db) =====
  migrateFromLegacySqlite(legacyDbPath) {
    console.log('[Sapphire Vault] Migrating legacy SQLite database to .md Vault...');
    fs.mkdirSync(this.backupsDir, { recursive: true });
    const bakPath = path.join(this.backupsDir, 'user_notes.db.pre-vault.bak');
    if (!fs.existsSync(bakPath)) {
      fs.copyFileSync(legacyDbPath, bakPath);
    }

    const legacy = new NotebookDB(this.dataDir, { skipWelcomeSeed: true });
    let migratedNotes = 0;
    let migratedDrawings = 0;
    try {
      // 1. Copy settings
      const settings = legacy.getSettings();
      this.saveSettings(settings);

      // 2. Copy all images into 附件/
      safeCopyDir(path.join(this.dataDir, 'note_images'), this.attachDir);

      // 3. Migrate folders
      const folders = legacy.listFolders();
      this.writeFoldersMeta(folders);
      const pathMap = this.buildFolderPathMap(folders);
      for (const rel of pathMap.values()) {
        fs.mkdirSync(path.join(this.dataDir, rel), { recursive: true });
      }

      // 4. Migrate all drawings into drawings/*.json
      const drwRows = legacy.db.prepare('SELECT * FROM note_drawings').all();
      for (const row of drwRows) {
        let elements = [];
        try {
          elements = JSON.parse(row.elements_json || '[]');
        } catch {
          elements = [];
        }
        const rec = {
          drawing_id: row.drawing_id,
          note_id: row.note_id || '',
          png_file_name: row.png_file_name,
          base_image_file_name: row.base_image_file_name || '',
          board_mode: row.board_mode || 'whiteboard',
          canvas_width: row.canvas_width || 1200,
          canvas_height: row.canvas_height || 720,
          elements,
          version: row.version || 1,
          updated_at: row.updated_at || nowIso(),
        };
        atomicWriteFile(path.join(this.drawingsDir, `${row.drawing_id}.json`), JSON.stringify(rec, null, 2));
        migratedDrawings++;
      }

      // 5. Migrate active + trashed notes cleanly to .md files
      const noteRows = legacy.db.prepare('SELECT * FROM custom_notes').all();
      for (const row of noteRows) {
        const isTrash = Boolean(row.deleted_at);
        const relDir = isTrash ? '' : row.folder_id ? pathMap.get(row.folder_id) || '' : '';
        const absDir = isTrash ? this.trashDir : relDir ? path.join(this.dataDir, relDir) : this.dataDir;
        fs.mkdirSync(absDir, { recursive: true });
        const meta = {
          id: row.note_id,
          title: row.title || '未命名笔记',
          created: row.created_at || nowIso(),
          updated: row.updated_at || nowIso(),
          pinned: Boolean(row.pinned),
          important: Boolean(row.important),
          order: typeof row.sort_order === 'number' ? row.sort_order : 0,
          ...(row.remark ? { remark: row.remark } : {}),
          body_format: 'html',
          ...(isTrash ? { folder: row.folder || '', deleted_at: row.deleted_at } : {}),
        };
        const diskBody = rewriteImagesForDisk(row.html || '<p></p>', relDir);
        const dst = this._uniqueNotePath(absDir, row.title || '未命名笔记', '');
        atomicWriteFile(dst, serializeFrontmatter(meta) + diskBody);
        migratedNotes++;
      }

      atomicWriteFile(
        this.migrationMarker,
        JSON.stringify(
          {
            migratedAt: nowIso(),
            migratedNotes,
            migratedDrawings,
            migratedFolders: folders.length,
            backupPath: bakPath,
          },
          null,
          2
        )
      );
      console.log(
        `[Sapphire Vault] Migration complete: ${folders.length} folders, ${migratedNotes} notes, ${migratedDrawings} drawings.`
      );
    } finally {
      legacy.close();
    }
  }

  seedWelcomeIfNeeded() {
    if (this._scanMarkdownFiles(false).length > 0 || this._scanMarkdownFiles(true).length > 0) {
      return;
    }
    const f = this.saveFolder({ name: '使用指南', parent_id: '' });
    this.saveNote({
      folder_id: f.folder_id,
      title: '欢迎使用蓝宝石（点击体验）',
      important: true,
      html: `<p>这是一份完全基于本地 <strong>.md 文件夹库</strong> 的所见即所得笔记：写作时选中文字即可点按钮加粗、变色、涂荧光笔，无需记忆任何 Markdown 语法；同时可随时放入 iCloud / 网盘 / Git 自由同步，零数据库锁死。</p>`,
    });
  }
}

module.exports = {
  VaultStore,
  ALLOWED_IMAGE_EXT,
  MIME_MAP,
};
