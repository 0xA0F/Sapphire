'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const SAFE_NAME_RE = /^[a-zA-Z0-9._-]+$/;
const ALLOWED_IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.bmp']);

const MIME_MAP = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.bmp': 'image/bmp',
};

const EXT_FROM_MIME = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/svg+xml': '.svg',
  'image/bmp': '.bmp',
};

function detectImageMimeFromBuffer(buf, fallbackExt = '') {
  if (buf && buf.length >= 4) {
    if (
      buf.length >= 8 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a
    ) {
      return 'image/png';
    }
    if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
      return 'image/jpeg';
    }
    if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) {
      return 'image/gif';
    }
    if (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      return 'image/webp';
    }
    const headText = buf.subarray(0, Math.min(buf.length, 128)).toString('utf8').trimStart();
    if (headText.startsWith('<svg') || (headText.startsWith('<?xml') && headText.includes('<svg'))) {
      return 'image/svg+xml';
    }
  }
  return MIME_MAP[(fallbackExt || '').toLowerCase()] || 'application/octet-stream';
}

function replaceImageExtWithPng(fileName) {
  const stem = path.basename(fileName, path.extname(fileName));
  return `${stem}.png`;
}

function nowIso() {
  return new Date().toISOString();
}

function makeId(prefix) {
  return `${prefix}_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
}

function isSafeFileName(name) {
  if (typeof name !== 'string' || !name || name.length > 180) return false;
  if (name.includes('..') || name.includes('/') || name.includes('\\')) return false;
  return SAFE_NAME_RE.test(name);
}

function sanitizeExt(ext, mime) {
  const lower = (ext || '').toLowerCase();
  if (ALLOWED_IMAGE_EXT.has(lower)) return lower;
  if (mime && EXT_FROM_MIME[mime.toLowerCase()]) return EXT_FROM_MIME[mime.toLowerCase()];
  return '.png';
}

function normalizeNoteHtmlForStorage(html) {
  if (typeof html !== 'string') return '';
  // Strip local server host prefix from /note-img/ URLs so DB remains portable across ports/machines
  return html.replace(
    /https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/note-img\/([a-zA-Z0-9._-]+(?:\?[^"'\s>]*)?)/gi,
    '/note-img/$1'
  );
}

function stripHtmlToPlainText(html) {
  if (typeof html !== 'string') return '';
  return html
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
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

function extractImageNamesFromHtml(html) {
  if (typeof html !== 'string') return [];
  const found = new Set();
  const re1 = /data-note-img=["']([a-zA-Z0-9._-]+)["']/gi;
  let m;
  while ((m = re1.exec(html)) !== null) {
    if (isSafeFileName(m[1])) found.add(m[1]);
  }
  const re2 = /\/note-img\/([a-zA-Z0-9._-]+)/gi;
  while ((m = re2.exec(html)) !== null) {
    if (isSafeFileName(m[1])) found.add(m[1]);
  }
  return Array.from(found);
}

function formatBackupStamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  );
}

class NotebookDB {
  constructor(dataDir, options = {}) {
    this.dataDir = dataDir;
    this.dbPath = path.join(dataDir, 'user_notes.db');
    this.imagesDir = path.join(dataDir, 'note_images');
    this.backupsDir = path.join(dataDir, 'backups');

    fs.mkdirSync(this.dataDir, { recursive: true });
    fs.mkdirSync(this.imagesDir, { recursive: true });
    fs.mkdirSync(this.backupsDir, { recursive: true });

    this.createRollingBackupIfDue();

    this.db = new DatabaseSync(this.dbPath);
    this.initSchema();
    this.repairMismatchedSvgDrawings();
    this.purgeExpiredTrash();
    if (options && options.skipWelcomeSeed) {
      this.db
        .prepare("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('seeded', 'true')")
        .run();
      if (options.initialSettings && typeof options.initialSettings === 'object') {
        this.saveSettings(options.initialSettings);
      }
    } else {
      this.seedWelcomeIfNeeded();
    }
    // Periodically check hourly rolling backups & 7-day trash retention during long multi-day sessions
    this.backupTimer = setInterval(() => {
      this.createRollingBackupIfDue();
      this.purgeExpiredTrash();
    }, 30 * 60 * 1000);
    if (typeof this.backupTimer.unref === 'function') this.backupTimer.unref();
  }

  repairMismatchedSvgDrawings() {
    try {
      const svgRows = this.db
        .prepare("SELECT file_name FROM note_images WHERE lower(file_name) LIKE '%.svg'")
        .all();
      for (const row of svgRows) {
        const oldName = row.file_name;
        if (!isSafeFileName(oldName)) continue;
        const oldPath = path.resolve(path.join(this.imagesDir, oldName));
        if (!oldPath.startsWith(path.resolve(this.imagesDir) + path.sep)) continue;
        if (!fs.existsSync(oldPath)) continue;

        const fd = fs.openSync(oldPath, 'r');
        const head = Buffer.alloc(16);
        try {
          fs.readSync(fd, head, 0, 16, 0);
        } finally {
          fs.closeSync(fd);
        }
        const detected = detectImageMimeFromBuffer(head, '.svg');
        if (detected !== 'image/png') continue;

        const newName = replaceImageExtWithPng(oldName);
        if (!isSafeFileName(newName) || newName === oldName) continue;
        const newPath = path.resolve(path.join(this.imagesDir, newName));
        if (!newPath.startsWith(path.resolve(this.imagesDir) + path.sep)) continue;

        fs.renameSync(oldPath, newPath);
        const stat = fs.statSync(newPath);

        this.runInTransaction(() => {
          this.db.prepare('DELETE FROM note_images WHERE file_name = ?').run(oldName);
          this.db
            .prepare(
              `INSERT INTO note_images (file_name, owner_id, file_path, mime, byte_size, created_at)
               VALUES (?, '', ?, 'image/png', ?, ?)
               ON CONFLICT(file_name) DO UPDATE SET
                 file_path = excluded.file_path,
                 mime = 'image/png',
                 byte_size = excluded.byte_size`
            )
            .run(newName, newName, stat.size, nowIso());

          this.db
            .prepare('UPDATE note_drawings SET png_file_name = ? WHERE png_file_name = ?')
            .run(newName, oldName);
          this.db
            .prepare('UPDATE note_drawings SET base_image_file_name = ? WHERE base_image_file_name = ?')
            .run(newName, oldName);

          const notes = this.db
            .prepare('SELECT note_id, html, images_json FROM custom_notes')
            .all();
          const updNote = this.db.prepare(
            'UPDATE custom_notes SET html = ?, images_json = ? WHERE note_id = ?'
          );
          for (const n of notes) {
            const hasRef =
              (n.html && n.html.includes(oldName)) ||
              (n.images_json && n.images_json.includes(oldName));
            if (!hasRef) continue;
            const nextHtml = String(n.html || '').split(oldName).join(newName);
            const nextImgs = String(n.images_json || '[]').split(oldName).join(newName);
            updNote.run(nextHtml, nextImgs, n.note_id);
          }
        });
        console.log(`[InkBrush] Auto-repaired mismatched drawing: ${oldName} -> ${newName}`);
      }
    } catch (err) {
      console.error('[InkBrush] Failed to repair mismatched SVG drawings:', err);
    }
  }

  close() {
    if (this.backupTimer) {
      clearInterval(this.backupTimer);
      this.backupTimer = null;
    }
    if (this.db) {
      try {
        this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      } catch {
        // ignore checkpoint error
      }
      try {
        this.db.close();
      } catch {
        // ignore close error
      }
      this.db = null;
    }
  }

  createRollingBackupIfDue() {
    try {
      if (!fs.existsSync(this.dbPath)) return;
      const stat = fs.statSync(this.dbPath);
      if (stat.size === 0) return;

      const existing = fs
        .readdirSync(this.backupsDir)
        .filter((f) => f.startsWith('user_notes-') && f.endsWith('.db'))
        .sort()
        .reverse();

      if (existing.length > 0) {
        const latestPath = path.join(this.backupsDir, existing[0]);
        const ageMs = Date.now() - fs.statSync(latestPath).mtimeMs;
        if (ageMs < 60 * 60 * 1000) {
          return; // max once per hour
        }
      }

      if (this.db) {
        try {
          this.db.exec('PRAGMA wal_checkpoint(PASSIVE)');
        } catch {
          // ignore checkpoint error before backup copy
        }
      }

      const target = path.join(this.backupsDir, `user_notes-${formatBackupStamp()}.db`);
      fs.copyFileSync(this.dbPath, target);

      const all = fs
        .readdirSync(this.backupsDir)
        .filter((f) => f.startsWith('user_notes-') && f.endsWith('.db'))
        .sort()
        .reverse();
      for (const old of all.slice(10)) {
        try {
          fs.unlinkSync(path.join(this.backupsDir, old));
        } catch {
          // ignore
        }
      }
    } catch {
      // backup failure should never prevent startup
    }
  }

  initSchema() {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = OFF;
      PRAGMA busy_timeout = 5000;

      CREATE TABLE IF NOT EXISTS custom_folders (
        folder_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        parent_id TEXT NOT NULL DEFAULT '',
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS custom_notes (
        note_id TEXT PRIMARY KEY,
        folder TEXT NOT NULL DEFAULT '',
        folder_id TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL DEFAULT '未命名笔记',
        html TEXT NOT NULL DEFAULT '',
        plain_text TEXT NOT NULL DEFAULT '',
        images_json TEXT NOT NULL DEFAULT '[]',
        important INTEGER NOT NULL DEFAULT 0,
        pinned INTEGER NOT NULL DEFAULT 0,
        remark TEXT NOT NULL DEFAULT '',
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT DEFAULT NULL
      );

      CREATE TABLE IF NOT EXISTS note_images (
        file_name TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL DEFAULT '',
        file_path TEXT NOT NULL,
        mime TEXT NOT NULL,
        byte_size INTEGER NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS note_drawings (
        drawing_id TEXT PRIMARY KEY,
        note_id TEXT NOT NULL DEFAULT '',
        png_file_name TEXT NOT NULL,
        base_image_file_name TEXT NOT NULL DEFAULT '',
        board_mode TEXT NOT NULL DEFAULT 'whiteboard',
        canvas_width INTEGER NOT NULL DEFAULT 1200,
        canvas_height INTEGER NOT NULL DEFAULT 760,
        elements_json TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS app_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS notes_fts USING fts5(
        note_id UNINDEXED,
        title,
        plain_text,
        remark,
        folder_path,
        tokenize = 'unicode61'
      );
    `);

    // Safe schema migration for existing vaults created before `pinned`
    const noteCols = this.db.prepare('PRAGMA table_info(custom_notes)').all();
    if (!noteCols.some((c) => c.name === 'pinned')) {
      this.db.exec('ALTER TABLE custom_notes ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0');
    }

    // Add useful indexes safely
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_notes_folder_sort ON custom_notes(folder_id, sort_order);
      CREATE INDEX IF NOT EXISTS idx_notes_folder_pinned_sort ON custom_notes(folder_id, pinned, sort_order);
      CREATE INDEX IF NOT EXISTS idx_folders_parent_sort ON custom_folders(parent_id, sort_order);
    `);
  }

  runInTransaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // ignore rollback error
      }
      throw err;
    }
  }

  // ===== Settings =====
  getSettings() {
    const rows = this.db.prepare('SELECT key, value FROM app_settings').all();
    const out = {
      theme: 'system',
      lastLightTheme: 'sapphire-light',
      lastDarkTheme: 'obsidian-dark',
      zoom: 100,
      imageSize: 'medium',
      sidebarWidth: 280,
      sidebarCollapsed: false,
      collapsedFolders: [],
      lastHighlightColor: '#fef08a',
      lastTextColor: '#dc2626',
      ai: {
        provider: 'deepseek',
        apiKey: '',
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
        customSystemPrompt: '',
      },
    };
    for (const row of rows) {
      if (row.key === 'seeded') continue;
      try {
        out[row.key] = JSON.parse(row.value);
      } catch {
        out[row.key] = row.value;
      }
    }
    return out;
  }

  saveSettings(partial) {
    const stmt = this.db.prepare(
      'INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
    );
    this.runInTransaction(() => {
      for (const [k, v] of Object.entries(partial || {})) {
        if (k === 'seeded' || typeof k !== 'string') continue;
        stmt.run(k, JSON.stringify(v));
      }
    });
    return this.getSettings();
  }

  // ===== Folder helpers =====
  listFolders() {
    return this.db
      .prepare('SELECT folder_id, name, parent_id, sort_order, created_at FROM custom_folders ORDER BY sort_order ASC, created_at ASC')
      .all();
  }

  buildFolderPathMap(foldersInput) {
    const folders = foldersInput || this.listFolders();
    const byId = new Map(folders.map((f) => [f.folder_id, f]));
    const cache = new Map();

    const resolvePath = (id) => {
      if (!id || !byId.has(id)) return '';
      if (cache.has(id)) return cache.get(id);
      const parts = [];
      const seen = new Set();
      let cur = id;
      while (cur && byId.has(cur) && !seen.has(cur)) {
        seen.add(cur);
        const f = byId.get(cur);
        parts.unshift(f.name);
        cur = f.parent_id;
      }
      const full = parts.join(' / ');
      cache.set(id, full);
      return full;
    };

    for (const f of folders) resolvePath(f.folder_id);
    return cache;
  }

  wouldCreateFolderCycle(folderId, targetParentId) {
    if (!targetParentId) return false;
    if (targetParentId === folderId) return true;
    const folders = this.listFolders();
    const byId = new Map(folders.map((f) => [f.folder_id, f]));
    const seen = new Set();
    let cur = targetParentId;
    while (cur && !seen.has(cur)) {
      if (cur === folderId) return true;
      seen.add(cur);
      const row = byId.get(cur);
      cur = row ? row.parent_id : '';
    }
    return false;
  }

  saveFolder({ folder_id, name, parent_id = '', sort_order }) {
    const cleanName = String(name || '').trim();
    if (!cleanName) {
      const err = new Error('分组名称不能为空');
      err.status = 400;
      throw err;
    }
    const cleanParent = String(parent_id || '').trim();
    if (cleanParent) {
      const parentExists = this.db
        .prepare('SELECT folder_id FROM custom_folders WHERE folder_id = ?')
        .get(cleanParent);
      if (!parentExists) {
        const err = new Error('父级分组不存在');
        err.status = 400;
        throw err;
      }
    }

    if (folder_id) {
      const existing = this.db
        .prepare('SELECT * FROM custom_folders WHERE folder_id = ?')
        .get(folder_id);
      if (existing) {
        if (this.wouldCreateFolderCycle(folder_id, cleanParent)) {
          const err = new Error('不能将分组移动到自身或其子分组下');
          err.status = 400;
          throw err;
        }
        const nextOrder =
          typeof sort_order === 'number' ? sort_order : existing.sort_order;
        this.runInTransaction(() => {
          this.db
            .prepare(
              'UPDATE custom_folders SET name = ?, parent_id = ?, sort_order = ? WHERE folder_id = ?'
            )
            .run(cleanName, cleanParent, nextOrder, folder_id);
          this.rebuildFtsForAllNotes();
        });
        return this.db
          .prepare('SELECT * FROM custom_folders WHERE folder_id = ?')
          .get(folder_id);
      }
    }

    const newId = folder_id || makeId('fld');
    const maxRow = this.db
      .prepare(
        'SELECT COALESCE(MAX(sort_order), -1) AS m FROM custom_folders WHERE parent_id = ?'
      )
      .get(cleanParent);
    const order =
      typeof sort_order === 'number' ? sort_order : Number(maxRow.m) + 1;
    const createdAt = nowIso();
    this.db
      .prepare(
        'INSERT INTO custom_folders (folder_id, name, parent_id, sort_order, created_at) VALUES (?, ?, ?, ?, ?)'
      )
      .run(newId, cleanName, cleanParent, order, createdAt);
    return {
      folder_id: newId,
      name: cleanName,
      parent_id: cleanParent,
      sort_order: order,
      created_at: createdAt,
    };
  }

  updateFolder(folderId, { name, parent_id }) {
    const existing = this.db
      .prepare('SELECT * FROM custom_folders WHERE folder_id = ?')
      .get(folderId);
    if (!existing) {
      const err = new Error('分组不存在');
      err.status = 404;
      throw err;
    }
    const nextName =
      name !== undefined ? String(name).trim() : existing.name;
    if (!nextName) {
      const err = new Error('分组名称不能为空');
      err.status = 400;
      throw err;
    }
    const nextParent =
      parent_id !== undefined ? String(parent_id || '').trim() : existing.parent_id;
    if (nextParent) {
      const pRow = this.db
        .prepare('SELECT folder_id FROM custom_folders WHERE folder_id = ?')
        .get(nextParent);
      if (!pRow) {
        const err = new Error('目标分组不存在');
        err.status = 400;
        throw err;
      }
    }
    if (this.wouldCreateFolderCycle(folderId, nextParent)) {
      const err = new Error('不能将分组移动到自身或其子分组下');
      err.status = 400;
      throw err;
    }

    this.runInTransaction(() => {
      this.db
        .prepare(
          'UPDATE custom_folders SET name = ?, parent_id = ? WHERE folder_id = ?'
        )
        .run(nextName, nextParent, folderId);

      // Update cached folder path label in notes belonging to this subtree
      const pathMap = this.buildFolderPathMap();
      const notes = this.db.prepare('SELECT note_id, folder_id FROM custom_notes').all();
      const upd = this.db.prepare('UPDATE custom_notes SET folder = ? WHERE note_id = ?');
      for (const n of notes) {
        upd.run(pathMap.get(n.folder_id) || '', n.note_id);
      }
      this.rebuildFtsForAllNotes(pathMap);
    });

    return this.db
      .prepare('SELECT * FROM custom_folders WHERE folder_id = ?')
      .get(folderId);
  }

  reorderFolders(parentId, orderedFolderIds) {
    const targetParentId = String(parentId || '').trim();
    if (!Array.isArray(orderedFolderIds)) {
      const err = new Error('ordered_folder_ids 必须是数组');
      err.status = 400;
      throw err;
    }
    if (targetParentId) {
      const pRow = this.db
        .prepare('SELECT folder_id FROM custom_folders WHERE folder_id = ?')
        .get(targetParentId);
      if (!pRow) {
        const err = new Error('目标父分组不存在');
        err.status = 400;
        throw err;
      }
    }
    for (const fid of orderedFolderIds) {
      if (this.wouldCreateFolderCycle(fid, targetParentId)) {
        const err = new Error('不能将分组移动到自身或其子分组下');
        err.status = 400;
        throw err;
      }
    }

    this.runInTransaction(() => {
      let parentChanged = false;
      const getCur = this.db.prepare('SELECT parent_id FROM custom_folders WHERE folder_id = ?');
      const upd = this.db.prepare(
        'UPDATE custom_folders SET parent_id = ?, sort_order = ? WHERE folder_id = ?'
      );
      orderedFolderIds.forEach((fid, idx) => {
        const cur = getCur.get(fid);
        if (cur && String(cur.parent_id || '') !== targetParentId) {
          parentChanged = true;
        }
        upd.run(targetParentId, idx, fid);
      });

      if (parentChanged) {
        const pathMap = this.buildFolderPathMap();
        const notes = this.db.prepare('SELECT note_id, folder_id FROM custom_notes').all();
        const updNote = this.db.prepare('UPDATE custom_notes SET folder = ? WHERE note_id = ?');
        for (const n of notes) {
          updNote.run(pathMap.get(n.folder_id) || '', n.note_id);
        }
        this.rebuildFtsForAllNotes(pathMap);
      }
    });

    return { ok: true, count: orderedFolderIds.length };
  }

  deleteFolderSafely(folderId) {
    const existing = this.db
      .prepare('SELECT * FROM custom_folders WHERE folder_id = ?')
      .get(folderId);
    if (!existing) {
      const err = new Error('分组不存在');
      err.status = 404;
      throw err;
    }
    const parentId = existing.parent_id || '';
    let movedFolders = 0;
    let movedNotes = 0;

    this.runInTransaction(() => {
      const r1 = this.db
        .prepare('UPDATE custom_folders SET parent_id = ? WHERE parent_id = ?')
        .run(parentId, folderId);
      movedFolders = Number(r1.changes || 0);

      const r2 = this.db
        .prepare('UPDATE custom_notes SET folder_id = ? WHERE folder_id = ?')
        .run(parentId, folderId);
      movedNotes = Number(r2.changes || 0);

      this.db
        .prepare('DELETE FROM custom_folders WHERE folder_id = ?')
        .run(folderId);

      const pathMap = this.buildFolderPathMap();
      const notes = this.db.prepare('SELECT note_id, folder_id FROM custom_notes').all();
      const upd = this.db.prepare('UPDATE custom_notes SET folder = ? WHERE note_id = ?');
      for (const n of notes) {
        upd.run(pathMap.get(n.folder_id) || '', n.note_id);
      }
      this.rebuildFtsForAllNotes(pathMap);
    });

    return { ok: true, parent_id: parentId, movedFolders, movedNotes };
  }

  // ===== FTS5 Sync =====
  syncNoteFts(noteId, pathMapInput) {
    this.db.prepare('DELETE FROM notes_fts WHERE note_id = ?').run(noteId);
    const note = this.db
      .prepare('SELECT note_id, folder_id, title, plain_text, remark, deleted_at FROM custom_notes WHERE note_id = ?')
      .get(noteId);
    if (!note || note.deleted_at) return;
    const pathMap = pathMapInput || this.buildFolderPathMap();
    const folderPath = pathMap.get(note.folder_id) || '';
    this.db
      .prepare(
        'INSERT INTO notes_fts (note_id, title, plain_text, remark, folder_path) VALUES (?, ?, ?, ?, ?)'
      )
      .run(
        note.note_id,
        note.title || '',
        note.plain_text || '',
        note.remark || '',
        folderPath
      );
  }

  rebuildFtsForAllNotes(pathMapInput) {
    const pathMap = pathMapInput || this.buildFolderPathMap();
    this.db.exec('DELETE FROM notes_fts');
    const notes = this.db
      .prepare('SELECT note_id, folder_id, title, plain_text, remark FROM custom_notes WHERE deleted_at IS NULL')
      .all();
    const ins = this.db.prepare(
      'INSERT INTO notes_fts (note_id, title, plain_text, remark, folder_path) VALUES (?, ?, ?, ?, ?)'
    );
    for (const n of notes) {
      ins.run(
        n.note_id,
        n.title || '',
        n.plain_text || '',
        n.remark || '',
        pathMap.get(n.folder_id) || ''
      );
    }
  }

  // ===== Notes CRUD =====
  purgeExpiredTrash(retentionDays = 7) {
    try {
      const cutoffIso = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
      const expired = this.db
        .prepare('SELECT note_id FROM custom_notes WHERE deleted_at IS NOT NULL AND deleted_at < ?')
        .all(cutoffIso);
      if (!expired.length) return 0;
      this.runInTransaction(() => {
        const delNote = this.db.prepare('DELETE FROM custom_notes WHERE note_id = ?');
        const delFts = this.db.prepare('DELETE FROM notes_fts WHERE note_id = ?');
        for (const r of expired) {
          delNote.run(r.note_id);
          delFts.run(r.note_id);
        }
      });
      console.log(`[Sapphire] Auto-purged ${expired.length} expired trash note(s) (> ${retentionDays} days).`);
      return expired.length;
    } catch (err) {
      console.error('[Sapphire] Failed to purge expired trash:', err);
      return 0;
    }
  }

  listNotes({ q = '', important = false, trash = false } = {}) {
    if (trash) {
      this.purgeExpiredTrash(7);
    }
    const pathMap = this.buildFolderPathMap();
    const params = [];
    let sql = `
      SELECT note_id, folder, folder_id, title, plain_text, images_json,
             important, pinned, remark, sort_order, created_at, updated_at, deleted_at
      FROM custom_notes
      WHERE ${trash ? 'deleted_at IS NOT NULL' : 'deleted_at IS NULL'}
    `;
    if (important && !trash) {
      sql += ' AND important = 1';
    }
    sql += ' ORDER BY pinned DESC, sort_order ASC, created_at ASC';

    let rows = this.db.prepare(sql).all(...params);
    const trimmedQ = String(q || '').trim();

    if (trimmedQ) {
      const lowerQ = trimmedQ.toLowerCase();
      // Combine FTS5 matches (when safe token) + substring fallback for exact CJK phrases
      const ftsIds = new Set();
      if (!trash) {
        try {
          const safeFts = `"${trimmedQ.replace(/"/g, '""')}"`;
          const ftsRows = this.db
            .prepare('SELECT note_id FROM notes_fts WHERE notes_fts MATCH ?')
            .all(safeFts);
          for (const fr of ftsRows) ftsIds.add(fr.note_id);
        } catch {
          // fallback to LIKE/substring matching cleanly
        }
      }
      rows = rows.filter((r) => {
        if (ftsIds.has(r.note_id)) return true;
        const folderPath = (pathMap.get(r.folder_id) || r.folder || '').toLowerCase();
        return (
          (r.title || '').toLowerCase().includes(lowerQ) ||
          (r.plain_text || '').toLowerCase().includes(lowerQ) ||
          (r.remark || '').toLowerCase().includes(lowerQ) ||
          folderPath.includes(lowerQ)
        );
      });
    }

    return rows.map((r) => {
      const folderPath = pathMap.get(r.folder_id) || r.folder || '';
      const plain = r.plain_text || '';
      let snippet = '';
      if (trimmedQ) {
        const idx = plain.toLowerCase().indexOf(trimmedQ.toLowerCase());
        if (idx >= 0) {
          const start = Math.max(0, idx - 18);
          const end = Math.min(plain.length, idx + trimmedQ.length + 34);
          snippet = (start > 0 ? '…' : '') + plain.slice(start, end).replace(/\n/g, ' ') + (end < plain.length ? '…' : '');
        }
      }
      if (!snippet) {
        snippet = plain.replace(/\n/g, ' ').slice(0, 60);
      }
      let imageCount = 0;
      try {
        const arr = JSON.parse(r.images_json || '[]');
        imageCount = Array.isArray(arr) ? arr.length : 0;
      } catch {
        imageCount = 0;
      }
      return {
        note_id: r.note_id,
        folder: folderPath,
        folder_id: r.folder_id || '',
        title: r.title || '未命名笔记',
        important: Boolean(r.important),
        pinned: Boolean(r.pinned),
        remark: r.remark || '',
        sort_order: Number(r.sort_order),
        created_at: r.created_at,
        updated_at: r.updated_at,
        deleted_at: r.deleted_at || null,
        snippet,
        image_count: imageCount,
      };
    });
  }

  getNote(noteId) {
    const row = this.db
      .prepare('SELECT * FROM custom_notes WHERE note_id = ?')
      .get(noteId);
    if (!row) return null;
    const pathMap = this.buildFolderPathMap();
    return {
      ...row,
      folder: pathMap.get(row.folder_id) || row.folder || '',
      important: Boolean(row.important),
      pinned: Boolean(row.pinned),
      deleted_at: row.deleted_at || null,
    };
  }

  saveNote(payload) {
    const pathMap = this.buildFolderPathMap();
    const existing = payload.note_id
      ? this.db
          .prepare('SELECT * FROM custom_notes WHERE note_id = ?')
          .get(payload.note_id)
      : null;

    if (existing) {
      const nextFolderId =
        payload.folder_id !== undefined
          ? String(payload.folder_id || '')
          : existing.folder_id;
      const folderChanged = nextFolderId !== existing.folder_id;
      // CRITICAL INVARIANT: Editing title/html/images/important/remark NEVER changes sort_order!
      let nextSortOrder = existing.sort_order;
      if (folderChanged) {
        const maxRow = this.db
          .prepare(
            'SELECT COALESCE(MAX(sort_order), -1) AS m FROM custom_notes WHERE folder_id = ? AND deleted_at IS NULL AND note_id != ?'
          )
          .get(nextFolderId, existing.note_id);
        nextSortOrder = Number(maxRow.m) + 1;
      }

      const nextHtml =
        payload.html !== undefined
          ? normalizeNoteHtmlForStorage(payload.html)
          : existing.html;
      const nextPlain =
        payload.plain_text !== undefined
          ? String(payload.plain_text)
          : stripHtmlToPlainText(nextHtml);
      const nextImages =
        payload.images_json !== undefined
          ? typeof payload.images_json === 'string'
            ? payload.images_json
            : JSON.stringify(payload.images_json)
          : JSON.stringify(extractImageNamesFromHtml(nextHtml));
      const nextTitle =
        payload.title !== undefined
          ? String(payload.title).trim() || '未命名笔记'
          : existing.title;
      const nextImportant =
        payload.important !== undefined
          ? payload.important
            ? 1
            : 0
          : existing.important;
      const nextPinned =
        payload.pinned !== undefined
          ? payload.pinned
            ? 1
            : 0
          : existing.pinned ? 1 : 0;
      const nextRemark =
        payload.remark !== undefined ? String(payload.remark) : existing.remark;
      const nextFolderPath = pathMap.get(nextFolderId) || '';
      const updatedAt = nowIso();

      this.runInTransaction(() => {
        this.db
          .prepare(
            `UPDATE custom_notes
             SET folder = ?, folder_id = ?, title = ?, html = ?, plain_text = ?,
                 images_json = ?, important = ?, pinned = ?, remark = ?, sort_order = ?, updated_at = ?
             WHERE note_id = ?`
          )
          .run(
            nextFolderPath,
            nextFolderId,
            nextTitle,
            nextHtml,
            nextPlain,
            nextImages,
            nextImportant,
            nextPinned,
            nextRemark,
            nextSortOrder,
            updatedAt,
            existing.note_id
          );
        this.syncNoteFts(existing.note_id, pathMap);
      });

      return this.getNote(existing.note_id);
    }

    // Create new note at the END of the target folder
    const noteId = payload.note_id || makeId('note');
    const folderId = String(payload.folder_id || '');
    const maxRow = this.db
      .prepare(
        'SELECT COALESCE(MAX(sort_order), -1) AS m FROM custom_notes WHERE folder_id = ? AND deleted_at IS NULL'
      )
      .get(folderId);
    const sortOrder = Number(maxRow.m) + 1;
    const html = normalizeNoteHtmlForStorage(payload.html || '<p></p>');
    const plainText =
      payload.plain_text !== undefined
        ? String(payload.plain_text)
        : stripHtmlToPlainText(html);
    const imagesJson =
      payload.images_json !== undefined
        ? typeof payload.images_json === 'string'
          ? payload.images_json
          : JSON.stringify(payload.images_json)
        : JSON.stringify(extractImageNamesFromHtml(html));
    const title = String(payload.title || '').trim() || '未命名笔记';
    const important = payload.important ? 1 : 0;
    const pinned = payload.pinned ? 1 : 0;
    const remark = String(payload.remark || '');
    const folderPath = pathMap.get(folderId) || '';
    const ts = nowIso();

    this.runInTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO custom_notes
           (note_id, folder, folder_id, title, html, plain_text, images_json, important, pinned, remark, sort_order, created_at, updated_at, deleted_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
        )
        .run(
          noteId,
          folderPath,
          folderId,
          title,
          html,
          plainText,
          imagesJson,
          important,
          pinned,
          remark,
          sortOrder,
          ts,
          ts
        );
      this.syncNoteFts(noteId, pathMap);
    });

    return this.getNote(noteId);
  }

  reorderNotes(folderId, orderedNoteIds) {
    const targetFolderId = String(folderId || '');
    if (!Array.isArray(orderedNoteIds)) {
      const err = new Error('ordered_note_ids 必须是数组');
      err.status = 400;
      throw err;
    }
    const pathMap = this.buildFolderPathMap();
    const folderPath = pathMap.get(targetFolderId) || '';

    this.runInTransaction(() => {
      // CRITICAL INVARIANT: Drag reordering MUST NOT update updated_at!
      const stmt = this.db.prepare(
        'UPDATE custom_notes SET folder_id = ?, folder = ?, sort_order = ? WHERE note_id = ? AND deleted_at IS NULL'
      );
      orderedNoteIds.forEach((id, idx) => {
        stmt.run(targetFolderId, folderPath, idx, id);
      });
      // Keep FTS folder_path in sync for moved notes
      for (const id of orderedNoteIds) {
        this.syncNoteFts(id, pathMap);
      }
    });

    return { ok: true, count: orderedNoteIds.length };
  }

  deleteNote(noteId, permanent = false) {
    const existing = this.db
      .prepare('SELECT note_id FROM custom_notes WHERE note_id = ?')
      .get(noteId);
    if (!existing) {
      const err = new Error('笔记不存在');
      err.status = 404;
      throw err;
    }
    this.runInTransaction(() => {
      if (permanent) {
        this.db.prepare('DELETE FROM custom_notes WHERE note_id = ?').run(noteId);
        this.db.prepare('DELETE FROM notes_fts WHERE note_id = ?').run(noteId);
      } else {
        this.db
          .prepare('UPDATE custom_notes SET deleted_at = ? WHERE note_id = ?')
          .run(nowIso(), noteId);
        this.db.prepare('DELETE FROM notes_fts WHERE note_id = ?').run(noteId);
      }
    });
    return { ok: true, permanent };
  }

  emptyTrash() {
    const trashed = this.db
      .prepare('SELECT note_id FROM custom_notes WHERE deleted_at IS NOT NULL')
      .all();
    if (!trashed.length) return { ok: true, deleted: 0 };
    this.runInTransaction(() => {
      const delNote = this.db.prepare('DELETE FROM custom_notes WHERE note_id = ?');
      const delFts = this.db.prepare('DELETE FROM notes_fts WHERE note_id = ?');
      for (const r of trashed) {
        delNote.run(r.note_id);
        delFts.run(r.note_id);
      }
    });
    return { ok: true, deleted: trashed.length };
  }

  restoreNote(noteId) {
    const existing = this.db
      .prepare('SELECT * FROM custom_notes WHERE note_id = ?')
      .get(noteId);
    if (!existing) {
      const err = new Error('笔记不存在');
      err.status = 404;
      throw err;
    }
    // Check if its original folder still exists; if not, restore to root
    let folderId = existing.folder_id || '';
    if (folderId) {
      const f = this.db
        .prepare('SELECT folder_id FROM custom_folders WHERE folder_id = ?')
        .get(folderId);
      if (!f) folderId = '';
    }
    this.runInTransaction(() => {
      this.db
        .prepare('UPDATE custom_notes SET deleted_at = NULL, folder_id = ? WHERE note_id = ?')
        .run(folderId, noteId);
      this.syncNoteFts(noteId);
    });
    return this.getNote(noteId);
  }

  // ===== Images =====
  saveImageBuffer({ buffer, originalName = 'image.png', mime = 'image/png', ownerId = '', fixedFileName = '' }) {
    if (!buffer || !Buffer.isBuffer(buffer) || buffer.length === 0) {
      const err = new Error('图片内容为空');
      err.status = 400;
      throw err;
    }
    const ext = sanitizeExt(path.extname(originalName), mime);
    const resolvedMime = MIME_MAP[ext] || mime || 'image/png';
    let fileName = fixedFileName && isSafeFileName(fixedFileName) ? fixedFileName : '';
    if (!fileName) {
      fileName = `img_${Date.now()}_${crypto.randomBytes(4).toString('hex')}${ext}`;
    }
    const filePath = path.join(this.imagesDir, fileName);
    const resolved = path.resolve(filePath);
    if (!resolved.startsWith(path.resolve(this.imagesDir) + path.sep)) {
      const err = new Error('非法图片路径');
      err.status = 400;
      throw err;
    }
    fs.writeFileSync(resolved, buffer);
    const createdAt = nowIso();
    this.db
      .prepare(
        `INSERT INTO note_images (file_name, owner_id, file_path, mime, byte_size, created_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(file_name) DO UPDATE SET
           file_path = excluded.file_path,
           mime = excluded.mime,
           byte_size = excluded.byte_size`
      )
      .run(fileName, ownerId || '', fileName, resolvedMime, buffer.length, createdAt);

    return {
      file_name: fileName,
      mime: resolvedMime,
      byte_size: buffer.length,
      url: `/note-img/${fileName}`,
    };
  }

  getImagePath(fileName) {
    if (!isSafeFileName(fileName)) return null;
    const full = path.resolve(path.join(this.imagesDir, fileName));
    if (!full.startsWith(path.resolve(this.imagesDir) + path.sep)) return null;
    if (!fs.existsSync(full)) return null;
    const ext = path.extname(fileName).toLowerCase();
    let mime = MIME_MAP[ext] || 'application/octet-stream';
    try {
      const fd = fs.openSync(full, 'r');
      const head = Buffer.alloc(16);
      try {
        const read = fs.readSync(fd, head, 0, 16, 0);
        mime = detectImageMimeFromBuffer(head.subarray(0, read), ext);
      } finally {
        fs.closeSync(fd);
      }
    } catch {
      // fall back to extension MIME
    }
    return {
      filePath: full,
      mime,
    };
  }

  // ===== Drawings (Native MacBrush Vector Persistence) =====
  getDrawing(drawingId) {
    const row = this.db
      .prepare('SELECT * FROM note_drawings WHERE drawing_id = ?')
      .get(drawingId);
    if (!row) return null;
    let elements = [];
    try {
      elements = JSON.parse(row.elements_json || '[]');
    } catch {
      elements = [];
    }
    return {
      ...row,
      elements,
      url: `/note-img/${row.png_file_name}`,
    };
  }

  saveDrawing({
    drawing_id,
    note_id = '',
    png_base64,
    existing_png_file_name = '',
    base_image_file_name = '',
    board_mode = 'whiteboard',
    canvas_width = 1200,
    canvas_height = 760,
    elements = [],
  }) {
    if (!png_base64 || typeof png_base64 !== 'string' || !png_base64.startsWith('data:image/')) {
      const err = new Error('缺少或无效的绘图导出图片数据');
      err.status = 400;
      throw err;
    }
    const isPng = png_base64.startsWith('data:image/png;base64,');
    const cleanBase64 = png_base64.replace(/^data:image\/[a-zA-Z+]+;base64,/, '');
    const buffer = Buffer.from(cleanBase64, 'base64');
    const hasPngSig =
      buffer.length >= 8 &&
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47;
    if (buffer.length < 64 || (isPng && !hasPngSig)) {
      const err = new Error('绘图导出图片数据无效（文件头校验失败）');
      err.status = 400;
      throw err;
    }

    const existing = drawing_id
      ? this.db
          .prepare('SELECT * FROM note_drawings WHERE drawing_id = ?')
          .get(drawing_id)
      : null;

    const id = existing ? existing.drawing_id : drawing_id || makeId('drw');
    const rawTarget =
      existing && isSafeFileName(existing.png_file_name)
        ? existing.png_file_name
        : existing_png_file_name && isSafeFileName(existing_png_file_name)
          ? existing_png_file_name
          : `drw_${Date.now()}_${crypto.randomBytes(4).toString('hex')}.png`;
    // Always enforce .png extension when saving PNG bytes (prevents overwriting .svg demo files with binary PNG!)
    const targetFileName =
      path.extname(rawTarget).toLowerCase() === '.png'
        ? rawTarget
        : replaceImageExtWithPng(rawTarget);
    const oldFileNameToRemove =
      existing && existing.png_file_name && existing.png_file_name !== targetFileName
        ? existing.png_file_name
        : '';

    const imgRec = this.saveImageBuffer({
      buffer,
      originalName: targetFileName,
      mime: 'image/png',
      ownerId: note_id || id,
      fixedFileName: targetFileName,
    });

    if (oldFileNameToRemove && isSafeFileName(oldFileNameToRemove)) {
      const oldFull = path.resolve(path.join(this.imagesDir, oldFileNameToRemove));
      if (oldFull.startsWith(path.resolve(this.imagesDir) + path.sep) && fs.existsSync(oldFull)) {
        try {
          fs.unlinkSync(oldFull);
        } catch {
          // ignore cleanup failure
        }
      }
      this.db.prepare('DELETE FROM note_images WHERE file_name = ?').run(oldFileNameToRemove);
    }

    const elementsJson =
      typeof elements === 'string' ? elements : JSON.stringify(elements || []);
    const ts = nowIso();
    const safeBaseImg =
      base_image_file_name && isSafeFileName(base_image_file_name)
        ? base_image_file_name
        : existing
          ? existing.base_image_file_name
          : '';

    this.db
      .prepare(
        `INSERT INTO note_drawings
         (drawing_id, note_id, png_file_name, base_image_file_name, board_mode, canvas_width, canvas_height, elements_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(drawing_id) DO UPDATE SET
           note_id = excluded.note_id,
           png_file_name = excluded.png_file_name,
           base_image_file_name = excluded.base_image_file_name,
           board_mode = excluded.board_mode,
           canvas_width = excluded.canvas_width,
           canvas_height = excluded.canvas_height,
           elements_json = excluded.elements_json,
           updated_at = excluded.updated_at`
      )
      .run(
        id,
        note_id || '',
        imgRec.file_name,
        safeBaseImg,
        board_mode || 'whiteboard',
        Math.round(Number(canvas_width) || 1200),
        Math.round(Number(canvas_height) || 760),
        elementsJson,
        existing ? existing.created_at : ts,
        ts
      );

    return {
      drawing_id: id,
      png_file_name: imgRec.file_name,
      base_image_file_name: safeBaseImg,
      url: `/note-img/${imgRec.file_name}?v=${Date.now()}`,
      version: Date.now(),
    };
  }

  // ===== Welcome Seed =====
  seedWelcomeIfNeeded() {
    const seeded = this.db
      .prepare("SELECT value FROM app_settings WHERE key = 'seeded'")
      .get();
    if (seeded) return;

    const folderCount = this.db
      .prepare('SELECT COUNT(*) AS c FROM custom_folders')
      .get().c;
    const noteCount = this.db
      .prepare('SELECT COUNT(*) AS c FROM custom_notes')
      .get().c;
    if (Number(folderCount) > 0 || Number(noteCount) > 0) {
      this.db
        .prepare("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('seeded', 'true')")
        .run();
      return;
    }

    // Create a crisp starter SVG drawing stored as a real image + editable vector JSON
    const sampleDrawingId = 'drw_welcome_demo';
    const sampleElements = [
      { id: 'w1', type: 'rectangle', color: '#2563eb', width: 4, rect: { x: 80, y: 120, w: 260, h: 110 }, filled: true, createdAt: 0 },
      { id: 'w2', type: 'text', color: '#1d4ed8', width: 4, pos: { x: 118, y: 158 }, text: '1. 记录图文笔记', fontSize: 24, createdAt: 0 },
      { id: 'w3', type: 'arrow', color: '#f59e0b', width: 4, start: { x: 350, y: 175 }, end: { x: 465, y: 175 }, createdAt: 0 },
      { id: 'w4', type: 'rectangle', color: '#16a34a', width: 4, rect: { x: 475, y: 120, w: 270, h: 110 }, filled: true, createdAt: 0 },
      { id: 'w5', type: 'text', color: '#15803d', width: 4, pos: { x: 515, y: 158 }, text: '2. 排版读 .md 文档', fontSize: 24, createdAt: 0 },
      { id: 'w6', type: 'arrow', color: '#f59e0b', width: 4, start: { x: 755, y: 175 }, end: { x: 865, y: 175 }, createdAt: 0 },
      { id: 'w7', type: 'rectangle', color: '#7c3aed', width: 4, rect: { x: 875, y: 120, w: 250, h: 110 }, filled: true, createdAt: 0 },
      { id: 'w8', type: 'text', color: '#6d28d9', width: 4, pos: { x: 912, y: 158 }, text: '3. 画笔随手标注', fontSize: 24, createdAt: 0 },
      { id: 'w9', type: 'stepBadge', color: '#ef4444', width: 4, center: { x: 100, y: 128 }, number: 1, createdAt: 0 },
      { id: 'w10', type: 'stepBadge', color: '#10b981', width: 4, center: { x: 495, y: 128 }, number: 2, createdAt: 0 },
      { id: 'w11', type: 'stepBadge', color: '#8b5cf6', width: 4, center: { x: 895, y: 128 }, number: 3, createdAt: 0 },
      { id: 'w12', type: 'text', color: '#334155', width: 4, pos: { x: 350, y: 310 }, text: '💡 双击这张图，可以直接打开 MacBrush 画板修改每一笔！', fontSize: 22, createdAt: 0 },
    ];
    const sampleSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="440" viewBox="0 0 1200 440">
      <rect width="1200" height="440" fill="#fafafc"/>
      <pattern id="d" width="28" height="28" patternUnits="userSpaceOnUse"><circle cx="14" cy="14" r="1.2" fill="rgba(0,0,0,0.09)"/></pattern>
      <rect width="1200" height="440" fill="url(#d)"/>
      <rect x="80" y="120" width="260" height="110" rx="12" fill="rgba(37,99,235,0.16)" stroke="#2563eb" stroke-width="4"/>
      <text x="210" y="182" text-anchor="middle" font-family="system-ui,PingFang SC,Microsoft YaHei,sans-serif" font-size="24" font-weight="600" fill="#1d4ed8">1. 记录图文笔记</text>
      <line x1="350" y1="175" x2="452" y2="175" stroke="#f59e0b" stroke-width="4" stroke-linecap="round"/>
      <polygon points="465,175 445,163 449,175 445,187" fill="#f59e0b"/>
      <rect x="475" y="120" width="270" height="110" rx="12" fill="rgba(22,163,74,0.16)" stroke="#16a34a" stroke-width="4"/>
      <text x="610" y="182" text-anchor="middle" font-family="system-ui,PingFang SC,Microsoft YaHei,sans-serif" font-size="24" font-weight="600" fill="#15803d">2. 排版读 .md 文档</text>
      <line x1="755" y1="175" x2="852" y2="175" stroke="#f59e0b" stroke-width="4" stroke-linecap="round"/>
      <polygon points="865,175 845,163 849,175 845,187" fill="#f59e0b"/>
      <rect x="875" y="120" width="250" height="110" rx="12" fill="rgba(124,58,237,0.16)" stroke="#7c3aed" stroke-width="4"/>
      <text x="1000" y="182" text-anchor="middle" font-family="system-ui,PingFang SC,Microsoft YaHei,sans-serif" font-size="24" font-weight="600" fill="#6d28d9">3. 画笔随手标注</text>
      <circle cx="100" cy="128" r="18" fill="#ef4444" stroke="#fff" stroke-width="3"/><text x="100" y="135" text-anchor="middle" font-family="sans-serif" font-size="18" font-weight="700" fill="#fff">1</text>
      <circle cx="495" cy="128" r="18" fill="#10b981" stroke="#fff" stroke-width="3"/><text x="495" y="135" text-anchor="middle" font-family="sans-serif" font-size="18" font-weight="700" fill="#fff">2</text>
      <circle cx="895" cy="128" r="18" fill="#8b5cf6" stroke="#fff" stroke-width="3"/><text x="895" y="135" text-anchor="middle" font-family="sans-serif" font-size="18" font-weight="700" fill="#fff">3</text>
      <rect x="332" y="298" width="560" height="48" rx="10" fill="rgba(255,255,255,0.92)" stroke="rgba(51,65,85,0.28)" stroke-width="1.5"/>
      <text x="612" y="330" text-anchor="middle" font-family="system-ui,PingFang SC,Microsoft YaHei,sans-serif" font-size="20" font-weight="600" fill="#334155">💡 双击这张图，可以直接打开 MacBrush 画板修改每一笔！</text>
    </svg>`;
    const demoFile = 'drw_welcome_demo.svg';
    this.saveImageBuffer({
      buffer: Buffer.from(sampleSvg, 'utf8'),
      originalName: demoFile,
      mime: 'image/svg+xml',
      ownerId: sampleDrawingId,
      fixedFileName: demoFile,
    });
    const ts = nowIso();
    this.db
      .prepare(
        `INSERT INTO note_drawings
         (drawing_id, note_id, png_file_name, base_image_file_name, board_mode, canvas_width, canvas_height, elements_json, created_at, updated_at)
         VALUES (?, ?, ?, '', 'whiteboard', 1200, 440, ?, ?, ?)`
      )
      .run(sampleDrawingId, 'note_welcome_1', demoFile, JSON.stringify(sampleElements), ts, ts);

    const fDaily = this.saveFolder({ folder_id: 'fld_daily', name: '日常记录', parent_id: '', sort_order: 0 });
    const fGuide = this.saveFolder({ folder_id: 'fld_guide', name: '使用指南', parent_id: '', sort_order: 1 });

    this.saveNote({
      note_id: 'note_welcome_1',
      folder_id: fGuide.folder_id,
      title: '欢迎使用蓝宝石（点击体验）',
      important: true,
      remark: '双击下方流程图可打开内置画板修改；试试选中文字用多色荧光笔',
      html: `
        <p>这是一份为你量身打造的<strong>本地图文笔记本</strong>：打开即写、像写日记一样顺手，所有数据都保存在你电脑本地的 SQLite 数据库和独立图片目录里。</p>
        <h3>最顺手的几个特性</h3>
        <ul data-type="taskList">
          <li data-type="taskItem" data-checked="true"><p><strong>手动排序锁死</strong>：编辑、改名、加图都不会乱跳位置，只听你的拖拽排序。</p></li>
          <li data-type="taskItem" data-checked="true"><p><strong>多色荧光笔（自动对比字色）</strong>：试试 <mark data-color="#fef08a" style="background-color:#fef08a;color:#1f2328">浅黄重点</mark>、<mark data-color="#bbf7d0" style="background-color:#bbf7d0;color:#1f2328">薄荷绿</mark>、<mark data-color="#1e293b" style="background-color:#1e293b;color:#ffffff">深色自动白字</mark>！</p></li>
          <li data-type="taskItem" data-checked="true"><p><strong>一排并排多张截图</strong>：直接 Ctrl+V / ⌘V 贴图，空格再贴下一张；悬停图片可点击放大、拖拽角标调大小、或者直接点「标注」画箭头和框。</p></li>
          <li data-type="taskItem" data-checked="false"><p><strong>双击下方绘图</strong>，亲自试试原生内置的 <strong>MacBrush 画板</strong>（11 种工具 + 快捷键）。</p></li>
        </ul>
        <p><img src="/note-img/${demoFile}" data-note-img="${demoFile}" data-drawing-id="${sampleDrawingId}" alt="欢迎流程图" /></p>
        <blockquote><p>小提示：点击右上角「🌐 浏览器」可以复制直达链接并在浏览器里同时查看编辑同一份笔记！</p></blockquote>
      `,
    });

    this.saveNote({
      note_id: 'note_welcome_2',
      folder_id: fDaily.folder_id,
      title: '如何排版打开 .md 文档',
      important: false,
      remark: '支持直接拖入 .md 文件，所见即所得，不看源码',
      html: `
        <p>你可以用以下任意方式打开电脑上的 <code>.md</code> 文档，<strong>直接以排好版的样子阅读和修改</strong>（不会显示杂乱的 <code>#</code>、<code>**</code> 源码）：</p>
        <ol>
          <li>点击左侧栏顶部的 <strong>「打开 .md」</strong> 按钮，选择文件；</li>
          <li>或者直接从文件夹里把 <strong>.md 文件拖进本窗口</strong>。</li>
        </ol>
        <p>打开后顶部会生成一个独立的标签页，支持：</p>
        <ul>
          <li>直接修改文字、加高亮、插入绘图后点 <strong>「保存到原 .md」</strong> 回写原文件；</li>
          <li>点击 <strong>「导入到笔记本」</strong>，把排版好的内容和本地图片一并沉淀进你的左侧目录树。</li>
        </ul>
      `,
    });

    this.db
      .prepare("INSERT OR REPLACE INTO app_settings (key, value) VALUES ('seeded', 'true')")
      .run();
  }
}

module.exports = {
  NotebookDB,
  isSafeFileName,
  normalizeNoteHtmlForStorage,
  ALLOWED_IMAGE_EXT,
  MIME_MAP,
};
