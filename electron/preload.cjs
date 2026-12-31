'use strict';

const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('desktopBridge', {
  isElectron: true,
  platform: process.platform,
  getServerInfo: () => ipcRenderer.invoke('notebook:getServerInfo'),
  openMdDialog: () => ipcRenderer.invoke('notebook:openMdDialog'),
  selectImagesDialog: () => ipcRenderer.invoke('notebook:selectImagesDialog'),
  saveMarkdownExport: (payload) => ipcRenderer.invoke('notebook:saveMarkdownExport', payload),
  saveHtmlExport: (payload) => ipcRenderer.invoke('notebook:saveHtmlExport', payload),
  exportPdf: (payload) => ipcRenderer.invoke('notebook:exportPdf', payload),
  openExternalUrl: (url) => ipcRenderer.invoke('notebook:openExternalUrl', url),
  openPopOutWindow: (payload) => ipcRenderer.invoke('notebook:openPopOutWindow', payload),
  showDataFolder: () => ipcRenderer.invoke('notebook:showDataFolder'),
  openFolder: (dirPath) => ipcRenderer.invoke('notebook:openFolder', dirPath),
  trashDirectory: (dirPath) => ipcRenderer.invoke('notebook:trashDirectory', dirPath),
  pickDirectoryDialog: (opts) => ipcRenderer.invoke('notebook:pickDirectoryDialog', opts),
  getDroppedFilePath: (file) => {
    try {
      return webUtils.getPathForFile(file) || '';
    } catch {
      return '';
    }
  },
  onMenuAction: (channel, cb) => {
    const allowed = new Set(['menu:undo', 'menu:redo', 'menu:open-settings']);
    if (!allowed.has(channel) || typeof cb !== 'function') return () => {};
    const listener = () => cb();
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
  onDockEvent: (channel, cb) => {
    const allowed = new Set(['tab:dock-preview', 'tab:dock-back']);
    if (!allowed.has(channel) || typeof cb !== 'function') return () => {};
    const listener = (_e, data) => cb(data);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
  onSyncUpdated: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const listener = (_e, summary) => cb(summary);
    ipcRenderer.on('sync:updated', listener);
    return () => ipcRenderer.removeListener('sync:updated', listener);
  },
  hideScratchpad: () => ipcRenderer.invoke('notebook:hideScratchpad'),
  toggleScratchpadMaximize: () => ipcRenderer.invoke('notebook:toggleScratchpadMaximize'),
  setScratchpadPinned: (pinned) => ipcRenderer.invoke('notebook:setScratchpadPinned', Boolean(pinned)),
  getScratchpadShortcut: () => ipcRenderer.invoke('notebook:getScratchpadShortcut'),
  setScratchpadShortcut: (shortcut) => ipcRenderer.invoke('notebook:setScratchpadShortcut', String(shortcut || '')),
  openNoteInMain: (noteId) => ipcRenderer.invoke('notebook:openNoteInMain', noteId),
  showMainWindow: () => ipcRenderer.invoke('notebook:showMainWindow'),
  onScratchpadShown: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const listener = () => cb();
    ipcRenderer.on('scratchpad:shown', listener);
    return () => ipcRenderer.removeListener('scratchpad:shown', listener);
  },
  onScratchpadPromoted: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const listener = (_e, noteId) => cb(String(noteId || ''));
    ipcRenderer.on('scratchpad:promoted', listener);
    return () => ipcRenderer.removeListener('scratchpad:promoted', listener);
  },
  dockPopOutWindow: (payload) => ipcRenderer.invoke('notebook:dockPopOutWindow', payload),
  nativeUndo: () => ipcRenderer.invoke('notebook:nativeUndo'),
  nativeRedo: () => ipcRenderer.invoke('notebook:nativeRedo'),
  onFullscreenChange: (cb) => {
    if (typeof cb !== 'function') return () => {};
    const listener = (_e, isFull) => cb(Boolean(isFull));
    ipcRenderer.on('window:fullscreen', listener);
    return () => ipcRenderer.removeListener('window:fullscreen', listener);
  },
});
