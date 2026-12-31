'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  app,
  BrowserWindow,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  screen,
  shell,
  Tray,
} = require('electron');
const { VaultStore, ALLOWED_IMAGE_EXT, MIME_MAP } = require('./vault.cjs');
const { createNotebookServer, listenWithFallback } = require('./server.cjs');
const { SyncManager } = require('./sync.cjs');
const { BlogManager } = require('./blog.cjs');

let mainWindow = null;
let scratchpadWindow = null;
let tray = null;
let isQuitting = false;
let scratchpadHasUserMoved = false;
let server = null;
let notebookDb = null;
let syncManager = null;
let blogManager = null;
let activePort = 8899;
const SCRATCHPAD_SHORTCUT_PRESETS = [
  'Alt+Shift+Space',
  'Control+Alt+N',
  'CommandOrControl+Shift+J',
  'Alt+Shift+N',
  'CommandOrControl+Shift+K',
];
let scratchpadShortcut = 'Alt+Shift+Space';
let scratchpadShortcutRegistered = false;

function formatShortcutLabel(acc) {
  const isMac = process.platform === 'darwin';
  if (!isMac) return acc.replace('CommandOrControl', 'Ctrl');
  return acc
    .replace('CommandOrControl', '⌘')
    .replace('Control', '⌃')
    .replace('Alt', '⌥')
    .replace('Option', '⌥')
    .replace('Shift', '⇧')
    .replace(/\+/g, '');
}

function getScratchpadConfigPath() {
  return path.join(app.getPath('userData'), 'scratchpad-config.json');
}

function loadScratchpadConfig() {
  try {
    const fp = getScratchpadConfigPath();
    if (fs.existsSync(fp)) {
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'));
      return {
        shortcut:
          typeof parsed?.shortcut === 'string' && parsed.shortcut.trim()
            ? parsed.shortcut.trim()
            : 'Alt+Shift+Space',
        bounds:
          parsed?.bounds &&
          typeof parsed.bounds.width === 'number' &&
          typeof parsed.bounds.height === 'number'
            ? parsed.bounds
            : null,
      };
    }
  } catch {
    // ignore
  }
  return { shortcut: 'Alt+Shift+Space', bounds: null };
}

function saveScratchpadConfig(partial) {
  try {
    const cur = loadScratchpadConfig();
    const fp = getScratchpadConfigPath();
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    fs.writeFileSync(fp, JSON.stringify({ ...cur, ...partial }, null, 2), 'utf8');
  } catch {
    // ignore
  }
}

function loadScratchpadShortcut() {
  return loadScratchpadConfig().shortcut;
}

function saveScratchpadShortcut(shortcut) {
  saveScratchpadConfig({ shortcut });
}

function getDefaultDataDir() {
  return path.join(app.getPath('userData'), 'data');
}

function getStorageConfigPath() {
  return path.join(app.getPath('userData'), 'storage-config.json');
}

function normalizeDirPath(p) {
  return path.resolve(String(p || '').trim());
}

function pathsEqual(a, b) {
  if (!a || !b) return false;
  const na = normalizeDirPath(a);
  const nb = normalizeDirPath(b);
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

function isNestedPath(parent, child) {
  const np = normalizeDirPath(parent);
  const nc = normalizeDirPath(child);
  const rel = path.relative(np, nc);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function loadStorageConfig() {
  const cfgPath = getStorageConfigPath();
  try {
    if (!fs.existsSync(cfgPath)) return { dataDir: '', recentDirs: [] };
    const parsed = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    return {
      dataDir: typeof parsed?.dataDir === 'string' && parsed.dataDir.trim() ? normalizeDirPath(parsed.dataDir) : '',
      recentDirs: Array.isArray(parsed?.recentDirs)
        ? parsed.recentDirs.filter((x) => typeof x === 'string' && x.trim()).map(normalizeDirPath)
        : [],
    };
  } catch {
    return { dataDir: '', recentDirs: [] };
  }
}

function saveStorageConfig(cfg) {
  const cfgPath = getStorageConfigPath();
  fs.mkdirSync(path.dirname(cfgPath), { recursive: true });
  const text = JSON.stringify(
    {
      dataDir: cfg.dataDir ? normalizeDirPath(cfg.dataDir) : '',
      recentDirs: Array.isArray(cfg.recentDirs) ? cfg.recentDirs : [],
      updatedAt: new Date().toISOString(),
    },
    null,
    2
  );
  const tmpPath = `${cfgPath}.tmp-${process.pid}-${Date.now()}`;
  try {
    fs.writeFileSync(tmpPath, text, 'utf8');
    fs.renameSync(tmpPath, cfgPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch {
      // ignore cleanup error
    }
    fs.writeFileSync(cfgPath, text, 'utf8');
  }
}

function assertDirWritable(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.sapphire-write-probe-${process.pid}-${Date.now()}`);
    fs.writeFileSync(probe, 'ok', 'utf8');
    fs.unlinkSync(probe);
  } catch (err) {
    const e = new Error(`目标目录不可写或无权限：${err && err.message ? err.message : dir}`);
    e.status = 400;
    throw e;
  }
}

function copyDirRecursive(src, dest) {
  if (!fs.existsSync(src)) return;
  fs.mkdirSync(dest, { recursive: true });
  fs.cpSync(src, dest, { recursive: true, force: true });
}

function getFileSizeSafe(fp) {
  try {
    const st = fs.statSync(fp);
    return st.isFile() ? st.size : 0;
  } catch {
    return 0;
  }
}

function getDirSizeSafe(dir) {
  let total = 0;
  try {
    if (!fs.existsSync(dir)) return 0;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) total += getDirSizeSafe(full);
      else if (entry.isFile()) total += getFileSizeSafe(full);
    }
  } catch {
    return total;
  }
  return total;
}

function dedupeDirs(dirs, maxCount = 8) {
  const out = [];
  for (const d of dirs) {
    if (!d || typeof d !== 'string' || !d.trim()) continue;
    const norm = normalizeDirPath(d);
    if (!out.some((x) => pathsEqual(x, norm))) {
      out.push(norm);
    }
    if (out.length >= maxCount) break;
  }
  return out;
}

function getDataDir() {
  if (process.env.INKBRUSH_DATA_DIR) {
    return path.resolve(process.env.INKBRUSH_DATA_DIR);
  }
  const cfg = loadStorageConfig();
  if (cfg.dataDir) {
    try {
      fs.mkdirSync(cfg.dataDir, { recursive: true });
      return cfg.dataDir;
    } catch (err) {
      console.error('[Sapphire] Saved dataDir unavailable, falling back to default:', err);
    }
  }
  return getDefaultDataDir();
}

let isSwitchingStorage = false;

function buildStorageController() {
  const isVaultDir = (dir) => {
    try {
      return (
        fs.existsSync(path.join(dir, '.sapphire')) ||
        fs.existsSync(path.join(dir, 'user_notes.db'))
      );
    } catch {
      return false;
    }
  };

  const getStorageInfo = () => {
    const defaultDir = normalizeDirPath(getDefaultDataDir());
    const currentDir = normalizeDirPath(notebookDb ? notebookDb.dataDir : getDataDir());
    const cfg = loadStorageConfig();
    const defaultHasDb = (() => {
      try {
        return fs.existsSync(defaultDir) && isVaultDir(defaultDir);
      } catch {
        return false;
      }
    })();
    const merged = dedupeDirs(
      [currentDir, ...cfg.recentDirs, ...(pathsEqual(defaultDir, currentDir) || defaultHasDb ? [defaultDir] : [])],
      8
    );
    const recentDirs = merged.map((dir) => {
      let exists = false;
      let hasDb = false;
      try {
        exists = fs.existsSync(dir) && fs.statSync(dir).isDirectory();
        if (exists) hasDb = isVaultDir(dir);
      } catch {
        exists = false;
      }
      return {
        path: dir,
        exists,
        hasDb,
        isDefault: pathsEqual(dir, defaultDir),
        isCurrent: pathsEqual(dir, currentDir),
      };
    });
    const legacySqliteBytes =
      getFileSizeSafe(path.join(currentDir, 'user_notes.db')) +
      getFileSizeSafe(path.join(currentDir, 'user_notes.db-wal')) +
      getFileSizeSafe(path.join(currentDir, 'user_notes.db-shm'));
    const legacyImagesBytes = getDirSizeSafe(path.join(currentDir, 'note_images'));
    const backupsBytes = getDirSizeSafe(path.join(currentDir, 'backups')) + legacySqliteBytes + legacyImagesBytes;
    const imagesBytes = getDirSizeSafe(path.join(currentDir, '附件'));
    const totalAll = getDirSizeSafe(currentDir);
    const dbBytes = Math.max(0, totalAll - imagesBytes - backupsBytes);
    const totalBytes = dbBytes + imagesBytes + backupsBytes;

    return {
      dataDir: currentDir,
      defaultDataDir: defaultDir,
      isDefault: pathsEqual(currentDir, defaultDir),
      stats: {
        totalBytes,
        dbBytes,
        imagesBytes,
        backupsBytes,
      },
      recentDirs,
    };
  };

  const persistRecent = (activeDir, extraDir) => {
    const defaultDir = normalizeDirPath(getDefaultDataDir());
    const cfg = loadStorageConfig();
    const recentDirs = dedupeDirs([activeDir, extraDir, ...cfg.recentDirs, defaultDir], 8);
    saveStorageConfig({
      dataDir: pathsEqual(activeDir, defaultDir) ? '' : activeDir,
      recentDirs,
    });
  };

  const ensureNotBusy = () => {
    if (isSwitchingStorage) {
      const err = new Error('正在切换或迁移笔记库，请稍候...');
      err.status = 409;
      throw err;
    }
  };

  const migrateDataDir = async (rawTargetDir) => {
    ensureNotBusy();
    if (!rawTargetDir || typeof rawTargetDir !== 'string' || !rawTargetDir.trim()) {
      const err = new Error('请选择有效的目标文件夹');
      err.status = 400;
      throw err;
    }
    const targetDir = normalizeDirPath(rawTargetDir);
    const oldDir = normalizeDirPath(notebookDb.dataDir);
    if (pathsEqual(targetDir, oldDir)) {
      const err = new Error('目标目录与当前目录相同');
      err.status = 400;
      throw err;
    }
    if (isNestedPath(oldDir, targetDir) || isNestedPath(targetDir, oldDir)) {
      const err = new Error('目标目录不能与当前数据目录存在嵌套包含关系');
      err.status = 400;
      throw err;
    }
    if (isVaultDir(targetDir)) {
      const err = new Error(
        '所选目录已存在笔记库，为防覆盖已有数据，请选择空白目录，或改用「新建 / 切换笔记库」'
      );
      err.status = 409;
      throw err;
    }

    assertDirWritable(targetDir);

    isSwitchingStorage = true;
    let closedOld = false;
    let nextDb = null;
    try {
      notebookDb.close();
      closedOld = true;

      copyDirRecursive(oldDir, targetDir);

      nextDb = new VaultStore(targetDir);
      nextDb.listFolders();
      nextDb.getSettings();

      notebookDb = nextDb;
      persistRecent(targetDir, oldDir);
      console.log(`[Sapphire] Migrated Vault directory: ${oldDir} -> ${targetDir}`);
      return {
        ok: true,
        mode: 'migrate',
        previousDir: oldDir,
        dataDir: targetDir,
        storage: getStorageInfo(),
      };
    } catch (err) {
      if (nextDb) {
        try {
          nextDb.close();
        } catch {
          // ignore
        }
      }
      if (closedOld) {
        try {
          notebookDb = new VaultStore(oldDir);
        } catch (reopenErr) {
          console.error('[Sapphire] Failed to rollback to old Vault:', reopenErr);
        }
      }
      throw err;
    } finally {
      isSwitchingStorage = false;
    }
  };

  const switchDataDir = async (rawTargetDir) => {
    ensureNotBusy();
    if (!rawTargetDir || typeof rawTargetDir !== 'string' || !rawTargetDir.trim()) {
      const err = new Error('请选择有效的目标文件夹');
      err.status = 400;
      throw err;
    }
    const targetDir = normalizeDirPath(rawTargetDir);
    const oldDir = normalizeDirPath(notebookDb.dataDir);
    if (pathsEqual(targetDir, oldDir)) {
      const err = new Error('当前已经在使用该目录');
      err.status = 400;
      throw err;
    }

    assertDirWritable(targetDir);

    const isExisting = isVaultDir(targetDir);
    let initialSettings = null;
    if (!isExisting) {
      const curSettings = notebookDb.getSettings();
      initialSettings = {
        theme: curSettings.theme,
        lastLightTheme: curSettings.lastLightTheme,
        lastDarkTheme: curSettings.lastDarkTheme,
        zoom: curSettings.zoom,
        imageSize: curSettings.imageSize,
        ai: curSettings.ai,
      };
    }

    isSwitchingStorage = true;
    let closedOld = false;
    let nextDb = null;
    try {
      notebookDb.close();
      closedOld = true;

      nextDb = new VaultStore(
        targetDir,
        isExisting ? {} : { skipWelcomeSeed: true, initialSettings }
      );
      nextDb.listFolders();
      nextDb.getSettings();

      notebookDb = nextDb;
      persistRecent(targetDir, oldDir);
      console.log(
        `[Sapphire] Switched Vault directory (${isExisting ? 'open' : 'create'}): ${oldDir} -> ${targetDir}`
      );
      return {
        ok: true,
        mode: isExisting ? 'open' : 'create',
        previousDir: oldDir,
        dataDir: targetDir,
        storage: getStorageInfo(),
      };
    } catch (err) {
      if (nextDb) {
        try {
          nextDb.close();
        } catch {
          // ignore
        }
      }
      if (closedOld) {
        try {
          notebookDb = new VaultStore(oldDir);
        } catch (reopenErr) {
          console.error('[Sapphire] Failed to rollback to old Vault:', reopenErr);
        }
      }
      throw err;
    } finally {
      isSwitchingStorage = false;
    }
  };

  const removeRecentDir = (rawTargetDir) => {
    if (!rawTargetDir || typeof rawTargetDir !== 'string' || !rawTargetDir.trim()) {
      const err = new Error('缺少目录路径');
      err.status = 400;
      throw err;
    }
    const targetDir = normalizeDirPath(rawTargetDir);
    const currentDir = normalizeDirPath(notebookDb.dataDir);
    if (pathsEqual(targetDir, currentDir)) {
      const err = new Error('不能移除当前正在使用的目录');
      err.status = 400;
      throw err;
    }
    const cfg = loadStorageConfig();
    const filtered = cfg.recentDirs.filter((d) => !pathsEqual(d, targetDir));
    saveStorageConfig({
      dataDir: cfg.dataDir,
      recentDirs: filtered,
    });
    return {
      ok: true,
      storage: getStorageInfo(),
    };
  };

  return {
    getDb: () => notebookDb,
    syncManager,
    blogManager,
    getStorageInfo,
    migrateDataDir,
    switchDataDir,
    removeRecentDir,
  };
}

function getDistDir() {
  return path.join(__dirname, '..', 'dist');
}

function safeFileSlug(name) {
  return String(name || 'note')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .trim()
    .slice(0, 80) || 'note';
}

function registerIpc() {
  ipcMain.handle('notebook:getServerInfo', () => ({
    port: activePort,
    origin: `http://127.0.0.1:${activePort}`,
    dataDir: notebookDb ? notebookDb.dataDir : getDataDir(),
  }));

  ipcMain.handle('notebook:openMdDialog', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '打开 Markdown / Excalidraw / 文本文档',
      properties: ['openFile'],
      filters: [
        { name: 'Markdown / Excalidraw / 文本', extensions: ['md', 'markdown', 'mdown', 'txt', 'excalidraw'] },
        { name: '所有文件', extensions: ['*'] },
      ],
    });
    if (res.canceled || res.filePaths.length === 0) return null;
    const fp = res.filePaths[0];
    const content = fs.readFileSync(fp, 'utf8');
    return {
      filePath: path.resolve(fp),
      fileName: path.basename(fp),
      baseDir: path.dirname(path.resolve(fp)),
      content,
    };
  });

  ipcMain.handle('notebook:selectImagesDialog', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择图片插入笔记',
      properties: ['openFile', 'multiSelections'],
      filters: [
        { name: '图片文件', extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'] },
      ],
    });
    if (res.canceled || res.filePaths.length === 0) return [];
    const results = [];
    for (const fp of res.filePaths) {
      const ext = path.extname(fp).toLowerCase();
      if (!ALLOWED_IMAGE_EXT.has(ext)) continue;
      const buf = fs.readFileSync(fp);
      const saved = notebookDb.saveImageBuffer({
        buffer: buf,
        originalName: path.basename(fp),
        mime: MIME_MAP[ext] || 'image/png',
        ownerId: 'dialog_upload',
      });
      results.push(saved);
    }
    return results;
  });

  ipcMain.handle('notebook:saveMarkdownExport', async (_e, { defaultName, markdown, imageNames = [] }) => {
    const slug = safeFileSlug(defaultName);
    const res = await dialog.showSaveDialog(mainWindow, {
      title: '导出为 Markdown（含图片目录）',
      defaultPath: `${slug}.md`,
      filters: [{ name: 'Markdown 文档', extensions: ['md'] }],
    });
    if (res.canceled || !res.filePath) return { canceled: true };

    const outPath = res.filePath;
    const outDir = path.dirname(outPath);
    const baseName = path.basename(outPath, path.extname(outPath));
    let finalMd = String(markdown || '');

    if (Array.isArray(imageNames) && imageNames.length > 0) {
      const assetsFolderName = `${baseName}_assets`;
      const assetsDir = path.join(outDir, assetsFolderName);
      let copiedAny = false;
      for (const name of imageNames) {
        const info = notebookDb.getImagePath(name);
        if (!info) continue;
        if (!copiedAny) {
          fs.mkdirSync(assetsDir, { recursive: true });
          copiedAny = true;
        }
        fs.copyFileSync(info.filePath, path.join(assetsDir, name));
        // Replace relative /note-img/name or __NOTE_IMG__/name with assets path
        const re = new RegExp(`(?:https?:\\/\\/(?:127\\.0\\.0\\.1|localhost)(?::\\d+)?)?\\/note-img\\/${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\?[^)\\s"']*)?`, 'g');
        finalMd = finalMd.replace(re, `${assetsFolderName}/${name}`);
      }
    }

    fs.writeFileSync(outPath, finalMd, 'utf8');
    return { ok: true, filePath: outPath };
  });

  ipcMain.handle('notebook:saveHtmlExport', async (_e, { defaultName, htmlBody, title, imageSize, createdAt, updatedAt }) => {
    const slug = safeFileSlug(defaultName);
    const res = await dialog.showSaveDialog(mainWindow, {
      title: '导出为独立 HTML（图片已内嵌）',
      defaultPath: `${slug}.html`,
      filters: [{ name: 'HTML 网页文档', extensions: ['html'] }],
    });
    if (res.canceled || !res.filePath) return { canceled: true };

    const embedded = embedImagesAsDataUrls(String(htmlBody || ''));
    const fullHtml = buildStandaloneHtml(title || slug, embedded, {
      imageSize,
      createdAt,
      updatedAt,
      isPdf: false,
    });
    fs.writeFileSync(res.filePath, fullHtml, 'utf8');
    return { ok: true, filePath: res.filePath };
  });

  ipcMain.handle('notebook:exportPdf', async (_e, { defaultName, htmlBody, title, imageSize, createdAt, updatedAt }) => {
    const slug = safeFileSlug(defaultName);
    const res = await dialog.showSaveDialog(mainWindow, {
      title: '导出为 PDF',
      defaultPath: `${slug}.pdf`,
      filters: [{ name: 'PDF 文档', extensions: ['pdf'] }],
    });
    if (res.canceled || !res.filePath) return { canceled: true };

    const embedded = embedImagesAsDataUrls(String(htmlBody || ''));
    const fullHtml = buildStandaloneHtml(title || slug, embedded, {
      imageSize,
      createdAt,
      updatedAt,
      isPdf: true,
    });

    const pdfWin = new BrowserWindow({
      width: 1128,
      height: 900,
      show: false,
      webPreferences: { offscreen: false, contextIsolation: true },
    });
    try {
      await pdfWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(fullHtml)}`);
      const pdfBuf = await pdfWin.webContents.printToPDF({
        printBackground: true,
        scale: 0.65,
        margins: { top: 0.4, bottom: 0.4, left: 0.35, right: 0.35 },
        pageSize: 'A4',
      });
      fs.writeFileSync(res.filePath, pdfBuf);
      return { ok: true, filePath: res.filePath };
    } finally {
      pdfWin.destroy();
    }
  });

  ipcMain.handle('notebook:openExternalUrl', async (_e, url) => {
    if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
      await shell.openExternal(url);
      return { ok: true };
    }
    return { ok: false };
  });

  ipcMain.handle('notebook:hideScratchpad', () => {
    if (scratchpadWindow && !scratchpadWindow.isDestroyed()) {
      scratchpadWindow.hide();
    }
    return { ok: true };
  });

  ipcMain.handle('notebook:toggleScratchpadMaximize', () => {
    if (!scratchpadWindow || scratchpadWindow.isDestroyed()) return { ok: false };
    if (scratchpadWindow.isMaximized()) {
      scratchpadWindow.unmaximize();
    } else {
      scratchpadWindow.maximize();
    }
    return { ok: true, maximized: scratchpadWindow.isMaximized() };
  });

  ipcMain.handle('notebook:setScratchpadPinned', (_evt, pinned) => {
    const next = Boolean(pinned);
    if (scratchpadWindow && !scratchpadWindow.isDestroyed()) {
      scratchpadWindow.setAlwaysOnTop(next, 'floating');
    }
    return { ok: true, pinned: next };
  });

  ipcMain.handle('notebook:getScratchpadShortcut', () => {
    return {
      shortcut: scratchpadShortcut,
      label: formatShortcutLabel(scratchpadShortcut),
      registered: scratchpadShortcutRegistered,
      presets: SCRATCHPAD_SHORTCUT_PRESETS.map((id) => ({ id, label: formatShortcutLabel(id) })),
    };
  });

  ipcMain.handle('notebook:setScratchpadShortcut', (_evt, nextShortcut) => {
    const candidate = String(nextShortcut || '').trim();
    if (!candidate) return { ok: false, error: '快捷键为空' };
    try {
      globalShortcut.unregister(scratchpadShortcut);
    } catch {
      // ignore
    }
    let ok = false;
    try {
      ok = globalShortcut.register(candidate, () => {
        if (typeof global.__toggleSapphireScratchpad === 'function') {
          void global.__toggleSapphireScratchpad(false);
        }
      });
    } catch {
      ok = false;
    }
    if (!ok) {
      // Restore previous shortcut if new one failed
      try {
        scratchpadShortcutRegistered = globalShortcut.register(scratchpadShortcut, () => {
          if (typeof global.__toggleSapphireScratchpad === 'function') {
            void global.__toggleSapphireScratchpad(false);
          }
        });
      } catch {
        scratchpadShortcutRegistered = false;
      }
      return {
        ok: false,
        error: `快捷键 ${formatShortcutLabel(candidate)} 注册失败，可能被系统占用`,
        shortcut: scratchpadShortcut,
        label: formatShortcutLabel(scratchpadShortcut),
        registered: scratchpadShortcutRegistered,
      };
    }
    scratchpadShortcut = candidate;
    scratchpadShortcutRegistered = true;
    saveScratchpadShortcut(candidate);
    if (tray && !tray.isDestroyed()) {
      tray.setToolTip(`Sapphire 随手记 (${formatShortcutLabel(candidate)})`);
    }
    return {
      ok: true,
      shortcut: scratchpadShortcut,
      label: formatShortcutLabel(scratchpadShortcut),
      registered: true,
    };
  });

  ipcMain.handle('notebook:showMainWindow', async () => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      await createWindow();
    } else {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
    return { ok: true };
  });

  ipcMain.handle('notebook:openNoteInMain', async (_evt, noteId) => {
    const id = String(noteId || '');
    if (!mainWindow || mainWindow.isDestroyed()) {
      await createWindow();
    } else {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
    if (mainWindow && !mainWindow.isDestroyed() && id) {
      mainWindow.webContents.send('scratchpad:promoted', id);
    }
    return { ok: true };
  });

  ipcMain.handle('notebook:dockPopOutWindow', async (evt, payload) => {
    const senderWin = BrowserWindow.fromWebContents(evt.sender);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('tab:dock-preview', { active: false });
      mainWindow.webContents.send('tab:dock-back', {
        noteId: payload?.noteId ? String(payload.noteId) : '',
        drawingId: payload?.drawingId ? String(payload.drawingId) : '',
        title: payload?.title ? String(payload.title) : '',
      });
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
    if (senderWin && !senderWin.isDestroyed() && senderWin !== mainWindow) {
      senderWin.close();
    }
    return { ok: true };
  });

  ipcMain.handle('notebook:openPopOutWindow', async (_evt, payload) => {
    const noteId = payload?.noteId ? String(payload.noteId) : '';
    const drawingId = payload?.drawingId ? String(payload.drawingId) : '';
    const title = payload?.title ? String(payload.title).slice(0, 80) : 'Sapphire';
    const qs = new URLSearchParams({ popout: '1' });
    if (noteId) qs.set('noteId', noteId);
    if (drawingId) qs.set('drawingId', drawingId);
    const base =
      process.env.ELECTRON_DEV === '1'
        ? 'http://localhost:5173'
        : `http://127.0.0.1:${activePort}`;
    const popW = 980;
    const popH = 700;
    let spawnX;
    let spawnY;
    if (typeof payload?.x === 'number' && typeof payload?.y === 'number') {
      const display = screen.getDisplayNearestPoint({ x: Math.round(payload.x), y: Math.round(payload.y) });
      const wa = display.workArea;
      spawnX = Math.max(wa.x, Math.min(wa.x + wa.width - popW, Math.round(payload.x)));
      spawnY = Math.max(wa.y, Math.min(wa.y + wa.height - popH, Math.round(payload.y)));
    }
    const popWin = new BrowserWindow({
      width: popW,
      height: popH,
      ...(typeof spawnX === 'number' && typeof spawnY === 'number' ? { x: spawnX, y: spawnY } : {}),
      minWidth: 520,
      minHeight: 420,
      title,
      titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
      ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 14, y: 12 } } : {}),
      backgroundColor: '#1e1e24',
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    await popWin.loadURL(`${base}/?${qs.toString()}`);

    // Chrome-style magnetic re-dock when dragging pop-out window back over main window's TabBar!
    let inDockZone = false;
    let docked = false;
    let spawnGuardUntil = Date.now() + 550;

    const isOverMainTabBar = () => {
      if (!mainWindow || mainWindow.isDestroyed() || mainWindow.isMinimized() || !mainWindow.isVisible()) {
        return false;
      }
      if (popWin.isDestroyed()) return false;
      const mb = mainWindow.getBounds();
      const pb = popWin.getBounds();
      const topCenterX = pb.x + pb.width * 0.5;
      const topY = pb.y + 18;
      // Magnet strip covers main window top tabbar band (generous vertical slack for effortless snap)
      return (
        topCenterX >= mb.x + 24 &&
        topCenterX <= mb.x + mb.width - 24 &&
        topY >= mb.y - 26 &&
        topY <= mb.y + 76
      );
    };

    const setPreview = (active) => {
      if (inDockZone === active) return;
      inDockZone = active;
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('tab:dock-preview', { active, title });
      }
      if (!popWin.isDestroyed()) {
        try {
          popWin.setOpacity(active ? 0.8 : 1);
        } catch {
          // ignore
        }
      }
    };

    const performDockBack = () => {
      if (docked) return;
      docked = true;
      setPreview(false);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('tab:dock-back', { noteId, drawingId, title });
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      }
      if (!popWin.isDestroyed()) {
        popWin.close();
      }
    };

    popWin.on('move', () => {
      if (docked || Date.now() < spawnGuardUntil) return;
      setPreview(isOverMainTabBar());
    });

    popWin.on('moved', () => {
      if (docked || Date.now() < spawnGuardUntil) return;
      if (isOverMainTabBar()) {
        performDockBack();
      } else {
        setPreview(false);
      }
    });

    popWin.on('closed', () => {
      setPreview(false);
    });

    popWin.webContents.setWindowOpenHandler(({ url: ext }) => {
      if (/^https?:\/\//i.test(ext)) shell.openExternal(ext);
      return { action: 'deny' };
    });
    popWin.webContents.on('will-prevent-unload', (event) => {
      const choice = dialog.showMessageBoxSync(popWin, {
        type: 'warning',
        buttons: ['取消', '放弃未保存内容并关闭'],
        defaultId: 0,
        cancelId: 0,
        title: '有未保存的绘图',
        message: '当前独立窗口有未保存的画板内容',
        detail: '直接关闭会丢失未保存的内容，建议先保存。',
      });
      if (choice === 1) event.preventDefault();
    });
    return { ok: true, id: popWin.id };
  });

  ipcMain.handle('notebook:showDataFolder', () => {
    if (notebookDb) shell.openPath(notebookDb.dataDir);
    return { ok: true };
  });

  ipcMain.handle('notebook:openFolder', async (_e, rawDir) => {
    if (!rawDir || typeof rawDir !== 'string' || !rawDir.trim()) {
      return { ok: false, error: '无效的目录路径' };
    }
    const targetDir = normalizeDirPath(rawDir);
    try {
      if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
        return { ok: false, error: '目录不存在' };
      }
      const errMsg = await shell.openPath(targetDir);
      return errMsg ? { ok: false, error: errMsg } : { ok: true };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : '打开目录失败' };
    }
  });

  ipcMain.handle('notebook:trashDirectory', async (_e, rawDir) => {
    if (!rawDir || typeof rawDir !== 'string' || !rawDir.trim()) {
      return { ok: false, error: '无效的目录路径' };
    }
    const targetDir = normalizeDirPath(rawDir);
    const currentDir = normalizeDirPath(notebookDb ? notebookDb.dataDir : getDataDir());
    const defaultDir = normalizeDirPath(getDefaultDataDir());
    if (pathsEqual(targetDir, currentDir)) {
      return { ok: false, error: '不能删除当前正在使用的笔记库' };
    }
    if (isNestedPath(currentDir, targetDir) || isNestedPath(targetDir, currentDir)) {
      return { ok: false, error: '目标目录与当前笔记库存在嵌套关系，已拦截' };
    }
    const cfg = loadStorageConfig();
    const allowed =
      pathsEqual(targetDir, defaultDir) ||
      cfg.recentDirs.some((d) => pathsEqual(d, targetDir));
    if (!allowed) {
      return { ok: false, error: '仅允许将「最近使用的笔记库」中的目录移到废纸篓' };
    }
    try {
      if (!fs.existsSync(targetDir) || !fs.statSync(targetDir).isDirectory()) {
        return { ok: false, error: '目录不存在' };
      }
      await shell.trashItem(targetDir);
      saveStorageConfig({
        dataDir: cfg.dataDir,
        recentDirs: cfg.recentDirs.filter((d) => !pathsEqual(d, targetDir)),
      });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : '移到废纸篓失败' };
    }
  });

  ipcMain.handle('notebook:pickDirectoryDialog', async (_e, opts = {}) => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: opts.title || '选择笔记库保存目录',
      defaultPath: opts.defaultPath || (notebookDb ? notebookDb.dataDir : getDefaultDataDir()),
      properties: ['openDirectory', 'createDirectory'],
    });
    if (res.canceled || res.filePaths.length === 0) return { canceled: true };
    return { canceled: false, dirPath: path.resolve(res.filePaths[0]) };
  });

  ipcMain.handle('notebook:nativeUndo', (e) => {
    if (e.sender && !e.sender.isDestroyed()) e.sender.undo();
  });

  ipcMain.handle('notebook:nativeRedo', (e) => {
    if (e.sender && !e.sender.isDestroyed()) e.sender.redo();
  });
}

function embedImagesAsDataUrls(html) {
  return html.replace(
    /(?:https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?)?\/note-img\/([a-zA-Z0-9._-]+)(?:\?[^"'\s>]*)?/g,
    (full, fileName) => {
      const info = notebookDb.getImagePath(fileName);
      if (!info) return full;
      const buf = fs.readFileSync(info.filePath);
      return `data:${info.mime};base64,${buf.toString('base64')}`;
    }
  );
}

function formatExportDateTime(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function applyCustomImageWidths(html) {
  return html.replace(/<img\b([^>]*?)\bdata-width="(\d+)"([^>]*)>/gi, (full, before, w, after) => {
    const num = Math.max(40, Math.min(1400, Number(w) || 0));
    if (!num) return full;
    const styleRule = `width: min(100%, ${num}px); max-width: 100%; height: auto; max-height: none;`;
    const merged = `${before} data-width="${num}" ${after}`;
    if (/\bstyle="/i.test(merged)) {
      return `<img${merged.replace(/\bstyle="([^"]*)"/i, `style="$1; ${styleRule}"`)}>`;
    }
    return `<img${merged} style="${styleRule}">`;
  });
}

function buildStandaloneHtml(title, bodyHtml, opts = {}) {
  const escTitle = String(title || '').replace(/[<>&"]/g, (c) =>
    ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c])
  );
  const sizePreset =
    opts.imageSize === 'small' || opts.imageSize === 'large' ? opts.imageSize : 'medium';
  const createdStr = formatExportDateTime(opts.createdAt);
  const updatedStr = formatExportDateTime(opts.updatedAt);
  const metaHtml =
    createdStr || updatedStr
      ? `<div class="doc-meta">${createdStr ? `<span>创建 ${createdStr}</span>` : ''}${createdStr && updatedStr ? '<span>·</span>' : ''}${updatedStr ? `<span>更新 ${updatedStr}</span>` : ''}</div>`
      : '';
  const processedBody = applyCustomImageWidths(String(bodyHtml || ''));

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8" />
<title>${escTitle}</title>
<style>
  * { box-sizing: border-box; }
  body {
    width: ${opts.isPdf ? '1116px' : 'auto'};
    max-width: ${opts.isPdf ? '1116px' : '1080px'};
    margin: ${opts.isPdf ? '0 auto' : '36px auto'};
    padding: ${opts.isPdf ? '0 0 16px' : '0 24px 60px'};
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
    font-size: 15px;
    line-height: 1.72;
    color: #1f2328;
    background: #fff;
  }
  .doc-header {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 16px;
    margin: 0 0 18px;
    padding-bottom: 12px;
    border-bottom: 1px solid #e5e7eb;
  }
  h1.doc-title {
    font-size: 28px;
    line-height: 1.3;
    margin: 0;
    flex: 1;
    min-width: 0;
  }
  .doc-meta {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    flex-shrink: 0;
    font-size: 12px;
    color: #6b7280;
    opacity: 0.78;
    white-space: nowrap;
    font-variant-numeric: tabular-nums;
  }
  h1, h2, h3, h4 { margin: 1.2em 0 0.5em; line-height: 1.35; break-after: avoid; }
  p { margin: 0.55em 0; }
  img {
    display: inline-block;
    vertical-align: top;
    width: auto;
    height: auto;
    max-width: 100%;
    object-fit: contain;
    margin: 4px 4px 4px 0;
    border-radius: 6px;
    border: 1px solid #e5e7eb;
    page-break-inside: avoid;
    break-inside: avoid;
  }
  body.img-size-small img:not([data-width]) { max-width: min(100%, 280px); max-height: 180px; }
  body.img-size-medium img:not([data-width]) { max-width: min(100%, 410px); max-height: 260px; }
  body.img-size-large img:not([data-width]) { max-width: min(100%, 760px); max-height: 480px; }
  blockquote { margin: 0.8em 0; padding: 6px 14px; border-left: 4px solid #3b82f6; background: #f8fafc; color: #475569; break-inside: avoid; }
  code { background: #f1f5f9; padding: 2px 5px; border-radius: 4px; font-family: Consolas, Menlo, monospace; font-size: 0.9em; }
  pre { background: #0f172a; color: #e2e8f0; padding: 14px; border-radius: 8px; overflow-x: auto; break-inside: avoid; }
  pre code { background: none; color: inherit; padding: 0; }
  table { border-collapse: collapse; width: 100%; margin: 12px 0; break-inside: avoid; }
  th, td { border: 1px solid #cbd5e1; padding: 8px 10px; text-align: left; }
  th { background: #f1f5f9; font-weight: 600; }
  ul[data-type="taskList"] { list-style: none; padding-left: 4px; }
  ul[data-type="taskList"] li { display: flex; align-items: flex-start; gap: 8px; }
  mark { border-radius: 3px; padding: 0 2px; }
</style>
</head>
<body class="img-size-${sizePreset}">
  <div class="doc-header">
    <h1 class="doc-title">${escTitle}</h1>
    ${metaHtml}
  </div>
  ${processedBody}
</body>
</html>`;
}

const THEME_BG_MAP = {
  light: '#f7f9fc',
  dark: '#111318',
  'sapphire-light': '#f7f9fc',
  'notion-paper': '#f5f1e9',
  'sage-mist': '#ebf2ec',
  'rose-dawn': '#f4ede5',
  'obsidian-dark': '#111318',
  'nord-night': '#262b36',
  'catppuccin-mocha': '#161513',
  'tokyo-night': '#141724',
};

function getWindowStatePath() {
  return path.join(app.getPath('userData'), 'window-state.json');
}

function loadWindowState() {
  const defaults = { width: 1480, height: 900, isMaximized: false };
  try {
    const p = getWindowStatePath();
    if (!fs.existsSync(p)) return defaults;
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    const width = Number.isFinite(raw.width) ? Math.max(960, Math.round(raw.width)) : defaults.width;
    const height = Number.isFinite(raw.height) ? Math.max(620, Math.round(raw.height)) : defaults.height;
    const state = { width, height, isMaximized: Boolean(raw.isMaximized) };
    if (Number.isFinite(raw.x) && Number.isFinite(raw.y)) {
      const rect = { x: Math.round(raw.x), y: Math.round(raw.y), width, height };
      const disp = screen.getDisplayMatching(rect);
      const wa = disp.workArea;
      const visible =
        rect.x + rect.width > wa.x + 80 &&
        rect.x < wa.x + wa.width - 80 &&
        rect.y + rect.height > wa.y + 80 &&
        rect.y < wa.y + wa.height - 80;
      if (visible) {
        state.x = rect.x;
        state.y = rect.y;
      }
    }
    return state;
  } catch {
    return defaults;
  }
}

function persistWindowState(win) {
  if (!win || win.isDestroyed() || win.isFullScreen()) return;
  try {
    const isMaximized = win.isMaximized();
    const bounds = isMaximized ? win.getNormalBounds() : win.getBounds();
    fs.writeFileSync(
      getWindowStatePath(),
      JSON.stringify({ x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height, isMaximized }, null, 2),
      'utf8'
    );
  } catch {
    // ignore non-fatal window-state save failure
  }
}

async function createWindow() {
  const savedTheme = notebookDb ? notebookDb.getSettings().theme : 'system';
  const fallbackBg = nativeTheme.shouldUseDarkColors ? '#111318' : '#f7f9fc';
  const bgColor = THEME_BG_MAP[savedTheme] || fallbackBg;
  const winState = loadWindowState();

  mainWindow = new BrowserWindow({
    width: winState.width,
    height: winState.height,
    ...(typeof winState.x === 'number' && typeof winState.y === 'number'
      ? { x: winState.x, y: winState.y }
      : {}),
    minWidth: 960,
    minHeight: 620,
    show: false,
    title: 'Sapphire',
    icon: path.join(__dirname, 'assets', process.platform === 'darwin' ? 'sapphire-icon-mac.png' : 'sapphire-icon.png'),
    backgroundColor: bgColor,
    autoHideMenuBar: true,
    ...(process.platform === 'darwin'
      ? {
          titleBarStyle: 'hiddenInset',
          trafficLightPosition: { x: 14, y: 14 },
        }
      : {}),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: false,
    },
  });

  if (winState.isMaximized) {
    mainWindow.maximize();
  }

  let winStateTimer = null;
  const scheduleSaveWindowState = () => {
    if (winStateTimer) clearTimeout(winStateTimer);
    winStateTimer = setTimeout(() => persistWindowState(mainWindow), 300);
  };
  mainWindow.on('resize', scheduleSaveWindowState);
  mainWindow.on('move', scheduleSaveWindowState);
  mainWindow.on('close', () => {
    if (winStateTimer) clearTimeout(winStateTimer);
    persistWindowState(mainWindow);
  });

  if (process.platform === 'darwin') {
    mainWindow.on('enter-full-screen', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('window:fullscreen', true);
      }
    });
    mainWindow.on('leave-full-screen', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('window:fullscreen', false);
      }
    });
  }

  // Reveal window only after Chromium paints its first frame (prevents startup black flash)
  let shown = false;
  const showOnce = () => {
    if (shown || !mainWindow || mainWindow.isDestroyed()) return;
    shown = true;
    mainWindow.show();
  };
  mainWindow.once('ready-to-show', showOnce);
  const fallbackTimer = setTimeout(showOnce, 2500);
  mainWindow.once('closed', () => clearTimeout(fallbackTimer));

  const targetUrl =
    process.env.ELECTRON_DEV === '1'
      ? 'http://localhost:5173'
      : `http://127.0.0.1:${activePort}`;

  await mainWindow.loadURL(targetUrl);

  mainWindow.webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(mainWindow, {
      type: 'warning',
      buttons: ['取消', '放弃未保存内容并关闭'],
      defaultId: 0,
      cancelId: 0,
      title: '有未保存的绘图',
      message: '当前有未保存的画板绘制内容',
      detail: '直接关闭窗口或退出将会丢失未保存的内容。\n建议点击「取消」返回画板，再点击右上角「保存插入 / 保存更新」保存。',
    });
    if (choice === 1) {
      event.preventDefault();
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  mainWindow.on('focus', () => {
    if (syncManager) syncManager.syncOnFocus();
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

process.on('unhandledRejection', (reason) => {
  console.error('[Sapphire] Unhandled rejection:', reason);
});
process.on('uncaughtException', (err) => {
  console.error('[Sapphire] Uncaught exception:', err);
});

function setupMacMenu() {
  if (process.platform !== 'darwin') return;
  const template = [
    {
      label: 'Sapphire',
      submenu: [
        { role: 'about', label: '关于 Sapphire' },
        { type: 'separator' },
        {
          label: '设置…',
          accelerator: 'Cmd+,',
          click: () => {
            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('menu:open-settings');
            }
          },
        },
        { type: 'separator' },
        { role: 'hide', label: '隐藏 Sapphire' },
        { role: 'hideOthers', label: '隐藏其他' },
        { role: 'unhide', label: '显示全部' },
        { type: 'separator' },
        { role: 'quit', label: '退出 Sapphire' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        {
          label: '撤销',
          accelerator: 'CmdOrCtrl+Z',
          click: (_item, win) => {
            const target = win && !win.isDestroyed() ? win : mainWindow;
            if (target && !target.isDestroyed()) {
              target.webContents.send('menu:undo');
            }
          },
        },
        {
          label: '重做',
          accelerator: 'CmdOrCtrl+Shift+Z',
          click: (_item, win) => {
            const target = win && !win.isDestroyed() ? win : mainWindow;
            if (target && !target.isDestroyed()) {
              target.webContents.send('menu:redo');
            }
          },
        },
        { type: 'separator' },
        { role: 'cut', label: '剪切' },
        { role: 'copy', label: '复制' },
        { role: 'paste', label: '粘贴' },
        { role: 'pasteAndMatchStyle', label: '粘贴并匹配样式' },
        { role: 'delete', label: '删除' },
        { role: 'selectAll', label: '全选' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { role: 'reload', label: '重新加载' },
        { role: 'toggleDevTools', label: '开发者工具' },
        { type: 'separator' },
        { role: 'togglefullscreen', label: '全屏' },
      ],
    },
    {
      label: '窗口',
      submenu: [
        { role: 'minimize', label: '最小化' },
        { role: 'zoom', label: '缩放' },
        { type: 'separator' },
        { role: 'front', label: '前置全部窗口' },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.on('before-quit', () => {
    isQuitting = true;
  });

  const getScratchpadBg = () => {
    try {
      const s = notebookDb ? notebookDb.getSettings() : {};
      const t = s.theme || 'system';
      const dark = t === 'system' ? nativeTheme.shouldUseDarkColors : String(t).includes('dark') || ['nord', 'catppuccin', 'rose-pine', 'midnight', 'tokyo-night', 'dracula', 'monokai'].includes(t);
      return dark ? '#1a1d24' : '#f8fafc';
    } catch {
      return '#1a1d24';
    }
  };

  const positionScratchpadWindow = (fromTray) => {
    if (!scratchpadWindow || scratchpadWindow.isDestroyed()) return;
    const pb = scratchpadWindow.getBounds();
    if (!fromTray && scratchpadHasUserMoved) return;
    if (fromTray && tray && !tray.isDestroyed()) {
      const tb = tray.getBounds();
      const display = screen.getDisplayNearestPoint({ x: Math.round(tb.x + tb.width / 2), y: Math.round(tb.y) });
      const wa = display.workArea;
      const x = Math.max(wa.x + 8, Math.min(wa.x + wa.width - pb.width - 8, Math.round(tb.x + tb.width / 2 - pb.width / 2)));
      const y = Math.max(wa.y + 6, Math.round(tb.y + tb.height + 6));
      scratchpadWindow.setPosition(x, y, false);
      scratchpadHasUserMoved = false;
      return;
    }
    const cursor = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(cursor);
    const wa = display.workArea;
    const x = Math.max(wa.x + 12, Math.min(wa.x + wa.width - pb.width - 12, Math.round(wa.x + wa.width - pb.width - 28)));
    const y = Math.max(wa.y + 12, Math.round(wa.y + 36));
    scratchpadWindow.setPosition(x, y, false);
  };

  const ensureScratchpadWindow = async () => {
    if (scratchpadWindow && !scratchpadWindow.isDestroyed()) return scratchpadWindow;
    const base =
      process.env.ELECTRON_DEV === '1'
        ? 'http://localhost:5173'
        : `http://127.0.0.1:${activePort}`;
    let initialPinned = true;
    try {
      initialPinned = notebookDb ? notebookDb.getScratchpad().pinned !== false : true;
    } catch {
      initialPinned = true;
    }
    const spCfg = loadScratchpadConfig();
    let initW = 580;
    let initH = 440;
    let initX;
    let initY;
    if (spCfg.bounds) {
      initW = Math.max(420, Math.round(spCfg.bounds.width));
      initH = Math.max(260, Math.round(spCfg.bounds.height));
      if (typeof spCfg.bounds.x === 'number' && typeof spCfg.bounds.y === 'number') {
        const d = screen.getDisplayNearestPoint({
          x: Math.round(spCfg.bounds.x + initW / 2),
          y: Math.round(spCfg.bounds.y + 20),
        });
        const wa = d.workArea;
        if (
          spCfg.bounds.x >= wa.x - initW + 80 &&
          spCfg.bounds.x <= wa.x + wa.width - 80 &&
          spCfg.bounds.y >= wa.y - 20 &&
          spCfg.bounds.y <= wa.y + wa.height - 60
        ) {
          initX = Math.round(spCfg.bounds.x);
          initY = Math.round(spCfg.bounds.y);
          scratchpadHasUserMoved = true;
        }
      }
    }
    scratchpadWindow = new BrowserWindow({
      width: initW,
      height: initH,
      ...(typeof initX === 'number' && typeof initY === 'number' ? { x: initX, y: initY } : {}),
      minWidth: 420,
      minHeight: 260,
      title: '随手记',
      show: false,
      titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
      ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 14, y: 13 } } : {}),
      resizable: true,
      minimizable: true,
      maximizable: true,
      fullscreenable: false,
      hasShadow: true,
      roundedCorners: true,
      alwaysOnTop: initialPinned,
      backgroundColor: getScratchpadBg(),
      webPreferences: {
        preload: path.join(__dirname, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        spellcheck: false,
      },
    });
    if (process.platform === 'darwin') {
      scratchpadWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    }
    let spBoundsTimer = null;
    const persistSpBounds = () => {
      if (!scratchpadWindow || scratchpadWindow.isDestroyed() || scratchpadWindow.isMaximized()) return;
      saveScratchpadConfig({ bounds: scratchpadWindow.getBounds() });
    };
    const scheduleSpBounds = () => {
      if (spBoundsTimer) clearTimeout(spBoundsTimer);
      spBoundsTimer = setTimeout(persistSpBounds, 300);
    };
    scratchpadWindow.on('move', () => {
      if (scratchpadWindow && scratchpadWindow.isVisible()) {
        scratchpadHasUserMoved = true;
        scheduleSpBounds();
      }
    });
    scratchpadWindow.on('resize', () => {
      if (scratchpadWindow && scratchpadWindow.isVisible()) {
        scheduleSpBounds();
      }
    });
    scratchpadWindow.on('close', (e) => {
      if (spBoundsTimer) clearTimeout(spBoundsTimer);
      persistSpBounds();
      if (!isQuitting) {
        e.preventDefault();
        scratchpadWindow.hide();
      }
    });
    scratchpadWindow.on('closed', () => {
      if (spBoundsTimer) clearTimeout(spBoundsTimer);
      scratchpadWindow = null;
    });
    await scratchpadWindow.loadURL(`${base}/?scratchpad=1`);
    return scratchpadWindow;
  };

  const toggleScratchpad = async (fromTray = false) => {
    const win = await ensureScratchpadWindow();
    if (!win || win.isDestroyed()) return;
    if (win.isVisible() && !win.isMinimized() && win.isFocused()) {
      win.hide();
      return;
    }
    if (win.isMinimized()) {
      win.restore();
    }
    if (!win.isVisible() || (fromTray && !scratchpadHasUserMoved)) {
      positionScratchpadWindow(fromTray);
    }
    if (process.platform === 'darwin') {
      try {
        app.focus({ steal: true });
      } catch {
        // ignore
      }
    }
    win.show();
    win.focus();
    win.webContents.send('scratchpad:shown');
  };
  global.__toggleSapphireScratchpad = toggleScratchpad;

  const setupTray = () => {
    if (tray && !tray.isDestroyed()) return;
    const tplPath = path.join(__dirname, 'assets', 'trayTemplate.png');
    let icon = nativeImage.createFromPath(tplPath);
    if (process.platform === 'darwin') {
      icon.setTemplateImage(true);
    }
    tray = new Tray(icon);
    tray.setToolTip(`Sapphire 随手记 (${formatShortcutLabel(scratchpadShortcut)})`);
    const contextMenu = Menu.buildFromTemplate([
      {
        label: `随手记 (${formatShortcutLabel(scratchpadShortcut)})`,
        click: () => void toggleScratchpad(true),
      },
      {
        label: '显示主窗口',
        click: () => {
          if (!mainWindow || mainWindow.isDestroyed()) {
            void createWindow();
          } else {
            if (mainWindow.isMinimized()) mainWindow.restore();
            mainWindow.show();
            mainWindow.focus();
          }
        },
      },
      { type: 'separator' },
      { label: '退出 Sapphire', click: () => app.quit() },
    ]);
    tray.on('click', () => {
      void toggleScratchpad(true);
    });
    tray.on('right-click', () => {
      tray.popUpContextMenu(contextMenu);
    });
  };

  app.whenReady().then(async () => {
    if (process.platform === 'darwin' && app.dock) {
      app.dock.setIcon(path.join(__dirname, 'assets', 'sapphire-icon-mac.png'));
    }
    setupMacMenu();
    notebookDb = new VaultStore(getDataDir());
    blogManager = new BlogManager({ userDataDir: app.getPath('userData') });
    syncManager = new SyncManager({
      userDataDir: app.getPath('userData'),
      getVaultDir: () => (notebookDb ? notebookDb.dataDir : getDataDir()),
      onRemoteUpdated: (summary) => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('sync:updated', summary);
        }
        if (scratchpadWindow && !scratchpadWindow.isDestroyed()) {
          scratchpadWindow.webContents.send('sync:updated', summary);
        }
      },
    });
    const storageController = buildStorageController();
    server = createNotebookServer(storageController, getDistDir());
    activePort = await listenWithFallback(server, '127.0.0.1', 8899, 8920);
    console.log(`[Sapphire] Local server ready at http://127.0.0.1:${activePort}`);
    console.log(`[Sapphire] Data directory: ${notebookDb.dataDir}`);

    registerIpc();
    await createWindow();
    scratchpadShortcut = loadScratchpadShortcut();
    setupTray();
    try {
      scratchpadShortcutRegistered = globalShortcut.register(scratchpadShortcut, () => {
        void toggleScratchpad(false);
      });
      if (!scratchpadShortcutRegistered) {
        console.warn(`[Sapphire] Failed to register global shortcut ${scratchpadShortcut}`);
      }
    } catch (err) {
      scratchpadShortcutRegistered = false;
      console.warn('[Sapphire] Global shortcut error:', err);
    }
    // Pre-warm scratchpad window lazily so first hotkey press pops instantaneously
    setTimeout(() => {
      void ensureScratchpadWindow().catch(() => {});
    }, 900);
    syncManager.start();

    app.on('activate', () => {
      if (!mainWindow || mainWindow.isDestroyed()) {
        void createWindow();
      } else {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      }
    });
  }).catch((err) => {
    console.error('[Sapphire] Failed to start:', err);
    app.quit();
  });
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('will-quit', () => {
  isQuitting = true;
  try {
    globalShortcut.unregisterAll();
  } catch {
    // ignore
  }
  if (tray) {
    try {
      tray.destroy();
    } catch {
      // ignore
    }
    tray = null;
  }
  if (scratchpadWindow) {
    try {
      scratchpadWindow.destroy();
    } catch {
      // ignore
    }
    scratchpadWindow = null;
  }
  if (syncManager) {
    try {
      syncManager.stop();
    } catch {
      // ignore
    }
    syncManager = null;
  }
  if (server) {
    try {
      server.close();
    } catch {
      // ignore
    }
    server = null;
  }
  if (notebookDb) {
    try {
      notebookDb.close();
    } catch {
      // ignore
    }
    notebookDb = null;
  }
});
