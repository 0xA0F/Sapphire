import React, { useCallback, useEffect, useRef, useState } from 'react';
import { FileCode2, FilePlus2, FileText, X, ExternalLink } from 'lucide-react';
import { CanvasIcon } from './components/CanvasIcon';
import type {
  AppSettings,
  BlogConfig,
  BrushModalRequest,
  Folder,
  ImageSizePreset,
  MediaViewportState,
  Note,
  NoteSummary,
  OpenMdResult,
  StorageChangeResult,
  StorageInfo,
  SyncStatus,
  TabItem,
  ThemeId,
  ThemePolarity,
} from './types';
import { api } from './services/api';
import {
  DEFAULT_DARK_THEME,
  DEFAULT_LIGHT_THEME,
  getThemeDef,
  resolveThemeId,
} from './services/themes';
import { DEFAULT_AI_CONFIG, normalizeAiConfig } from './services/ai';
import {
  deriveTitleFromMd,
  importMdHtmlAssets,
  markdownToTipTapHtml,
  stripLeadingDuplicateH1,
} from './services/markdown';
import { importExcalidrawToNote, isExcalidrawFile } from './services/excalidrawImport';
import { Sidebar, type SidebarTab } from './components/Sidebar';
import { TabBar } from './components/TabBar';
import { NoteEditor } from './components/NoteEditor';
import { MdDocumentView } from './components/MdDocumentView';
import { BrushModal } from './components/BrushModal';
import { ImageLightbox } from './components/ImageLightbox';
import { ConfirmModal, FolderMoveModal } from './components/FolderMoveModal';
import { renderEmphasisText } from './components/HighlightText';
import { SettingsModal, type SettingsTab } from './components/SettingsModal';
import { BlogWorkspace } from './components/BlogWorkspace';
import { MobileBottomNav } from './components/MobileBottomNav';
import { SapphireLogo } from './components/SapphireLogo';

function getSystemTheme(): ThemePolarity {
  if (typeof window === 'undefined' || !window.matchMedia) return 'light';
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function getInitialTheme(): ThemeId {
  try {
    const saved = localStorage.getItem('sapphire_theme');
    if (saved) return resolveThemeId(saved, getSystemTheme());
  } catch {
    // ignore storage access errors
  }
  return getSystemTheme() === 'dark' ? DEFAULT_DARK_THEME : DEFAULT_LIGHT_THEME;
}

const DEFAULT_SETTINGS: AppSettings = {
  theme: getInitialTheme(),
  lastLightTheme: DEFAULT_LIGHT_THEME,
  lastDarkTheme: DEFAULT_DARK_THEME,
  zoom: 100,
  imageSize: 'medium',
  sidebarWidth: 280,
  sidebarCollapsed: false,
  collapsedFolders: [],
  lastHighlightColor: '#fef08a',
  lastTextColor: '#dc2626',
  ai: DEFAULT_AI_CONFIG,
};

export const App: React.FC = () => {
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const zoomRef = useRef<number>(settings.zoom);
  zoomRef.current = settings.zoom;
  const [folders, setFolders] = useState<Folder[]>([]);
  const [notes, setNotes] = useState<NoteSummary[]>([]);
  const notesRef = useRef<NoteSummary[]>(notes);
  notesRef.current = notes;
  const [trashCount, setTrashCount] = useState(0);
  const [totalNoteCount, setTotalNoteCount] = useState(0);
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  const [storageInfo, setStorageInfo] = useState<StorageInfo | null>(null);
  const [blogConfig, setBlogConfig] = useState<BlogConfig | null>(null);
  const [workspaceMode, setWorkspaceMode] = useState<'vault' | 'blog'>('vault');
  const [settingsTab, setSettingsTab] = useState<SettingsTab | null>(null);
  const [noteCache, setNoteCache] = useState<Map<string, Note>>(new Map());
  const [tabs, setTabs] = useState<TabItem[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [splitTabId, setSplitTabId] = useState<string | null>(null);
  const [dockPreview, setDockPreview] = useState<{ active: boolean; title?: string } | null>(null);
  const [focusedPane, setFocusedPane] = useState<'left' | 'right'>('left');
  const [splitRatio, setSplitRatio] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('sapphire_split_ratio'));
      if (Number.isFinite(saved) && saved >= 0.25 && saved <= 0.75) return saved;
    } catch {
      // ignore
    }
    return 0.5;
  });
  const tabsRef = useRef<TabItem[]>(tabs);
  tabsRef.current = tabs;
  const activeTabIdRef = useRef<string | null>(activeTabId);
  activeTabIdRef.current = activeTabId;
  const splitTabIdRef = useRef<string | null>(splitTabId);
  splitTabIdRef.current = splitTabId;
  const focusedPaneRef = useRef<'left' | 'right'>(focusedPane);
  focusedPaneRef.current = focusedPane;
  const closeTabRef = useRef<(tabId: string, force?: boolean) => void>(() => {});
  const [searchQuery, setSearchQuery] = useState('');
  const [sidebarTab, setSidebarTab] = useState<SidebarTab>('files');
  const [notesTab, setNotesTab] = useState<SidebarTab>('files');
  const [searchFocusSeq, setSearchFocusSeq] = useState(0);
  const sidebarTabRef = useRef<SidebarTab>(sidebarTab);
  sidebarTabRef.current = sidebarTab;
  const searchQueryRef = useRef<string>(searchQuery);
  searchQueryRef.current = searchQuery;
  const hasBootedRef = useRef(false);
  const [isDraggingMdOver, setIsDraggingMdOver] = useState(false);
  const [bootLoading, setBootLoading] = useState(true);
  const [windowClass, setWindowClass] = useState<'compact' | 'medium' | 'expanded'>(() => {
    if (typeof window === 'undefined') return 'expanded';
    if (window.innerWidth < 600) return 'compact';
    if (window.innerWidth < 840) return 'medium';
    return 'expanded';
  });
  const [mobilePane, setMobilePane] = useState<'list' | 'editor'>('editor');
  const [drawerOpen, setDrawerOpen] = useState(false);

  const [toast, setToast] = useState<string | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  const [lightbox, setLightbox] = useState<{
    src: string;
    alt?: string;
    isDrawing?: boolean;
    onAnnotate?: (viewport?: MediaViewportState) => void;
  } | null>(null);

  const [confirmState, setConfirmState] = useState<{
    title: string;
    message: string;
    confirmText?: string;
    danger?: boolean;
    onConfirm: () => void;
  } | null>(null);

  const [moveFolderTarget, setMoveFolderTarget] = useState<Folder | null>(null);
  const [moveNoteTarget, setMoveNoteTarget] = useState<NoteSummary | null>(null);
  const [pendingBrushNoteId, setPendingBrushNoteId] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2400);
  }, []);

  const handleBrushReady = useCallback(() => {
    setLightbox(null);
  }, []);

  const handleOpenLightbox = useCallback(
    (
      src: string,
      meta: { noteImg?: string; drawingId?: string; alt?: string },
      onAnnotate?: (viewport?: MediaViewportState) => void
    ) => {
      setLightbox({ src, alt: meta.alt, isDrawing: Boolean(meta.drawingId), onAnnotate });
    },
    []
  );

  const makeDirtyHandler = useCallback(
    (tabId: string) => (dirty: boolean) => {
      setTabs((prev) => {
        const cur = prev.find((t) => t.id === tabId);
        if (!cur || Boolean(cur.dirty) === dirty) return prev;
        return prev.map((t) => (t.id === tabId ? { ...t, dirty } : t));
      });
    },
    []
  );

  const updateSettings = useCallback((partial: Partial<AppSettings>) => {
    if (partial.theme) {
      try {
        localStorage.setItem('sapphire_theme', partial.theme);
      } catch {
        // ignore
      }
    }
    setSettings((prev) => {
      const next = { ...prev, ...partial };
      void api.saveSettings(partial).catch(() => {});
      return next;
    });
  }, []);

  const [systemTheme, setSystemTheme] = useState<ThemePolarity>(getSystemTheme);
  const activeThemeId: ThemeId = resolveThemeId(settings.theme, systemTheme);
  const activeTheme = getThemeDef(activeThemeId);

  // Track OS polarity only as fallback for legacy 'system' DB entries
  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = () => setSystemTheme(mq.matches ? 'dark' : 'light');
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', activeTheme.polarity);
    document.documentElement.setAttribute('data-theme-preset', activeThemeId);
  }, [activeTheme.polarity, activeThemeId]);

  // M3 Window Size Classes: Compact (<600px) / Medium (600-839px) / Expanded (>=840px)
  useEffect(() => {
    const onResize = () => {
      const w = window.innerWidth;
      if (w < 600) setWindowClass('compact');
      else if (w < 840) setWindowClass('medium');
      else {
        setWindowClass('expanded');
        setDrawerOpen(false);
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const fetchSeqRef = useRef(0);

  const fetchTree = useCallback(
    async (tabOverride?: SidebarTab, queryOverride?: string) => {
      const targetTab = tabOverride ?? sidebarTabRef.current;
      const targetQuery = queryOverride ?? searchQueryRef.current;
      const seq = ++fetchSeqRef.current;
      const queryParams =
        targetTab === 'trash'
          ? { q: '', important: false, trash: true }
          : targetTab === 'starred'
            ? { q: '', important: true, trash: false }
            : targetTab === 'search'
              ? { q: targetQuery.trim(), important: false, trash: false }
              : { q: '', important: false, trash: false };

      const [fList, nList, tList, activeList] = await Promise.all([
        api.listFolders(),
        api.listNotes(queryParams),
        targetTab === 'trash' ? Promise.resolve(null) : api.listNotes({ trash: true }),
        targetTab === 'files' ? Promise.resolve(null) : api.listNotes({ q: '', important: false, trash: false }),
      ]);
      if (seq !== fetchSeqRef.current) return { fList, nList };
      setFolders(fList);
      setNotes(nList);
      setNotesTab(targetTab);
      setTrashCount(targetTab === 'trash' ? nList.length : tList ? tList.length : 0);
      setTotalNoteCount(targetTab === 'files' ? nList.length : activeList ? activeList.length : 0);
      return { fList, nList };
    },
    []
  );

  const openNoteTab = useCallback(async (noteId: string) => {
    try {
      const full = await api.getNote(noteId);
      setNoteCache((prev) => {
        const next = new Map(prev);
        next.set(full.note_id, full);
        return next;
      });
      const tabId = `note:${full.note_id}`;
      setTabs((prev) => {
        if (prev.some((t) => t.id === tabId)) {
          return prev.map((t) => (t.id === tabId ? { ...t, title: full.title } : t));
        }
        return [...prev, { kind: 'note', id: tabId, noteId: full.note_id, title: full.title }];
      });
      if (splitTabIdRef.current && focusedPaneRef.current === 'right' && tabId !== activeTabIdRef.current) {
        setSplitTabId(tabId);
      } else if (tabId === splitTabIdRef.current) {
        setFocusedPane('right');
      } else {
        setActiveTabId(tabId);
        setFocusedPane('left');
      }
      setMobilePane('editor');
      setDrawerOpen(false);
      window.location.hash = `#/notes/${encodeURIComponent(full.note_id)}`;
    } catch (err: any) {
      showToast(`打开笔记失败：${err?.message || '笔记不存在'}`);
    }
  }, [showToast]);

  const openMdAsTab = useCallback((doc: OpenMdResult) => {
    const tabId = `md:${doc.filePath}`;
    const title = deriveTitleFromMd(doc.fileName, doc.content);
    setTabs((prev) => {
      if (prev.some((t) => t.id === tabId)) {
        return prev.map((t) =>
          t.id === tabId && t.kind === 'md'
            ? { ...t, initialMarkdown: doc.content, title }
            : t
        );
      }
      return [
        ...prev,
        {
          kind: 'md',
          id: tabId,
          filePath: doc.filePath,
          fileName: doc.fileName,
          baseDir: doc.baseDir,
          initialMarkdown: doc.content,
          title,
        },
      ];
    });
    setActiveTabId(tabId);
    setMobilePane('editor');
    setDrawerOpen(false);
    showToast(`已以排版模式打开：${doc.fileName}`);
  }, [showToast]);

  const handleStorageChanged = useCallback(
    async (res: StorageChangeResult) => {
      setTabs([]);
      setActiveTabId(null);
      setNoteCache(new Map());
      setSearchQuery('');
      setSidebarTab('files');
      window.location.hash = '';

      const [s, fList, nList, tList] = await Promise.all([
        api.getSettings(),
        api.listFolders(),
        api.listNotes(),
        api.listNotes({ trash: true }),
      ]);
      const normalizedTheme = resolveThemeId(s.theme || DEFAULT_SETTINGS.theme, getSystemTheme());
      try {
        localStorage.setItem('sapphire_theme', normalizedTheme);
      } catch {
        // ignore
      }
      setSettings({ ...DEFAULT_SETTINGS, ...s });
      setFolders(fList);
      setNotes(nList);
      setNotesTab('files');
      setTrashCount(tList.length);
      setTotalNoteCount(nList.length);
      if (nList.length > 0) {
        await openNoteTab(nList[0].note_id);
      }
      setSettingsTab(null);
      if (res.mode === 'migrate') {
        showToast('已迁移并切换到新目录（原目录已保留作备份）');
      } else if (res.mode === 'create') {
        showToast('已创建并切换到新笔记库');
      } else {
        showToast('已切换到笔记库');
      }
    },
    [openNoteTab, showToast]
  );

  // Initial load & hash deep link support (#/notes/<id>)
  useEffect(() => {
    let mounted = true;
    const boot = async () => {
      try {
        const [s, fList, nList, tList] = await Promise.all([
          api.getSettings(),
          api.listFolders(),
          api.listNotes(),
          api.listNotes({ trash: true }),
        ]);
        if (!mounted) return;
        const normalizedTheme = resolveThemeId(s.theme || DEFAULT_SETTINGS.theme, getSystemTheme());
        try {
          localStorage.setItem('sapphire_theme', normalizedTheme);
        } catch {
          // ignore
        }
        setSettings({ ...DEFAULT_SETTINGS, ...s });
        setFolders(fList);
        setNotes(nList);
        setNotesTab('files');
        setTrashCount(tList.length);
        setTotalNoteCount(nList.length);
        hasBootedRef.current = true;

        const hashMatch = window.location.hash.match(/^#\/notes\/([^/?#]+)/);
        if (hashMatch) {
          await openNoteTab(decodeURIComponent(hashMatch[1]));
        } else if (nList.length > 0) {
          await openNoteTab(nList[0].note_id);
        }
      } catch (err: any) {
        showToast(`启动加载失败：${err?.message || '请确认本地服务已启动'}`);
      } finally {
        if (mounted) setBootLoading(false);
      }
    };
    void boot();
    return () => {
      mounted = false;
    };
  }, []);

  // Fetch immediately when switching sidebar tab (prevents stale notes flashing)
  useEffect(() => {
    if (!hasBootedRef.current) return;
    void fetchTree(sidebarTab, searchQueryRef.current);
  }, [sidebarTab, fetchTree]);

  // Debounce only when typing in the search box while on the search tab
  useEffect(() => {
    if (!hasBootedRef.current || sidebarTabRef.current !== 'search') return;
    const id = window.setTimeout(() => {
      void fetchTree('search', searchQuery);
    }, 120);
    return () => window.clearTimeout(id);
  }, [searchQuery, fetchTree]);

  // Sync browser hash navigation
  useEffect(() => {
    const onHash = () => {
      const m = window.location.hash.match(/^#\/notes\/([^/?#]+)/);
      if (m) {
        const nid = decodeURIComponent(m[1]);
        if (activeTabId !== `note:${nid}`) {
          void openNoteTab(nid);
        }
      }
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, [activeTabId, openNoteTab]);

  const handleImportExcalidraw = useCallback(
    async (fileName: string, content: string, folderId = '', baseDir = '') => {
      try {
        showToast('正在转换 Excalidraw 矢量元素…');
        const res = await importExcalidrawToNote({ fileName, content, folderId, baseDir });
        if (sidebarTabRef.current === 'trash') {
          setSidebarTab('files');
          await fetchTree('files', '');
        } else {
          await fetchTree();
        }
        await openNoteTab(res.noteId);
        const skipNote = res.skippedCount > 0 ? `，略过 ${res.skippedCount} 项不支持元素` : '';
        showToast(`已导入「${res.title}」（${res.elementCount} 个可编辑矢量元素${skipNote}，双击画板即可编辑）`);
      } catch (err: any) {
        showToast(`导入 Excalidraw 失败：${err?.message || '未知错误'}`);
      }
    },
    [fetchTree, openNoteTab, showToast]
  );

  const openDocOrExcalidraw = useCallback(
    (doc: OpenMdResult, folderId = '') => {
      if (isExcalidrawFile(doc.fileName, doc.content)) {
        void handleImportExcalidraw(doc.fileName, doc.content, folderId, doc.baseDir);
        return;
      }
      openMdAsTab(doc);
    },
    [handleImportExcalidraw, openMdAsTab]
  );

  // Drag & drop external .md / .excalidraw files anywhere on window
  useEffect(() => {
    const onDragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) {
        const hasMd = Array.from(e.dataTransfer.items || []).some(
          (it) => it.kind === 'file'
        );
        if (hasMd) {
          e.preventDefault();
          setIsDraggingMdOver(true);
        }
      }
    };
    const onDragLeave = (e: DragEvent) => {
      if (e.relatedTarget === null) setIsDraggingMdOver(false);
    };
    const onDrop = async (e: DragEvent) => {
      setIsDraggingMdOver(false);
      const files = Array.from(e.dataTransfer?.files || []);
      const mdFiles = files.filter((f) => /\.(md|markdown|mdown|txt|excalidraw)$/i.test(f.name));
      if (!mdFiles.length) return;
      e.preventDefault();

      for (const f of mdFiles) {
        const filePath = window.desktopBridge?.getDroppedFilePath?.(f) || '';
        if (filePath) {
          try {
            const doc = await api.openMdPath(filePath);
            openDocOrExcalidraw(doc);
          } catch (err: any) {
            showToast(`读取文档失败：${err?.message || '未知错误'}`);
          }
        } else {
          // Browser fallback: read text directly
          const text = await f.text();
          openDocOrExcalidraw({
            filePath: f.name,
            fileName: f.name,
            baseDir: '',
            content: text,
          });
        }
      }
    };
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [openDocOrExcalidraw, showToast]);

  const handleOpenMdDialog = async () => {
    if (window.desktopBridge?.openMdDialog) {
      const doc = await window.desktopBridge.openMdDialog();
      if (doc) openDocOrExcalidraw(doc);
      return;
    }
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.md,.markdown,.mdown,.txt,.excalidraw';
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return;
      const content = await f.text();
      openDocOrExcalidraw({ filePath: f.name, fileName: f.name, baseDir: '', content });
    };
    input.click();
  };

  const handleCreateNote = async (folderId: string) => {
    try {
      const created = await api.createNote({
        folder_id: folderId,
        title: '未命名笔记',
        html: '<p></p>',
      });
      if (sidebarTabRef.current === 'trash') {
        setSidebarTab('files');
        await fetchTree('files', '');
      } else {
        await fetchTree();
      }
      await openNoteTab(created.note_id);
      showToast('已新建笔记');
    } catch (err: any) {
      showToast(`新建失败：${err?.message || '未知错误'}`);
    }
  };

  const handleCreateFolderDirect = async (parentId: string, name: string) => {
    try {
      await api.createFolder({ name, parent_id: parentId });
      await fetchTree();
      showToast(`已创建分组「${name}」`);
    } catch (err: any) {
      showToast(err?.message || '创建分组失败');
    }
  };

  const handleRenameFolderDirect = async (folderId: string, name: string) => {
    try {
      await api.updateFolder(folderId, { name });
      await fetchTree();
      showToast('分组已重命名');
    } catch (err: any) {
      showToast(err?.message || '重命名失败');
    }
  };

  const handleMoveFolder = async (folderId: string, targetParentId: string) => {
    try {
      await api.updateFolder(folderId, { parent_id: targetParentId });
      await fetchTree();
      showToast('分组已移动');
    } catch (err: any) {
      showToast(err?.message || '移动失败');
    }
    setMoveFolderTarget(null);
  };

  const handleAutoOpenBrushConsumed = useCallback(() => {
    setPendingBrushNoteId(null);
  }, []);

  const handleCreateBrushNote = async (folderId: string) => {
    try {
      const created = await api.createNote({
        folder_id: folderId,
        title: '画板笔记',
        html: '<p></p>',
      });
      setPendingBrushNoteId(created.note_id);
      setSidebarTab('files');
      await fetchTree('files');
      await openNoteTab(created.note_id);
    } catch (err: any) {
      showToast(`新建画板笔记失败：${err?.message || '未知错误'}`);
    }
  };

  const handleImportMdToFolder = async (folderId: string) => {
    const doImport = async (fileName: string, content: string, baseDir: string) => {
      try {
        const noteTitle = deriveTitleFromMd(fileName, content);
        const rawHtml = markdownToTipTapHtml(content, {
          baseDir,
          rewriteImagesToLocalApi: Boolean(baseDir),
        });
        const importedHtml = stripLeadingDuplicateH1(
          baseDir ? await importMdHtmlAssets(rawHtml, baseDir, 'md_import') : rawHtml,
          noteTitle
        );
        const created = await api.createNote({
          folder_id: folderId,
          title: noteTitle,
          html: importedHtml,
          remark: `从 ${fileName} 导入`,
        });
        await fetchTree('files');
        await openNoteTab(created.note_id);
        showToast(`已导入到分组：「${created.title}」`);
      } catch (err: any) {
        showToast(`导入失败：${err?.message || '未知错误'}`);
      }
    };

    if (window.desktopBridge?.openMdDialog) {
      const doc = await window.desktopBridge.openMdDialog();
      if (!doc) return;
      await doImport(doc.fileName, doc.content, doc.baseDir);
      return;
    }

    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.md,.markdown,.mdown,.txt';
    input.onchange = async () => {
      const f = input.files?.[0];
      if (!f) return;
      const content = await f.text();
      await doImport(f.name, content, '');
    };
    input.click();
  };

  const handleRenameNoteDirect = async (noteId: string, newTitle: string) => {
    const clean = newTitle.trim();
    if (!clean) return;
    try {
      const updated = await api.saveNote(noteId, { title: clean });
      handleNoteUpdated(updated);
      showToast('已重命名笔记');
    } catch (err: any) {
      showToast(err?.message || '重命名失败');
    }
  };

  const handleDuplicateNote = async (noteId: string) => {
    try {
      const full = await api.getNote(noteId);
      const created = await api.createNote({
        folder_id: full.folder_id || '',
        title: `${full.title || '未命名笔记'} 副本`,
        html: full.html || '<p></p>',
        remark: full.remark || '',
        important: false,
      });
      await fetchTree();
      await openNoteTab(created.note_id);
      showToast('已创建笔记副本');
    } catch (err: any) {
      showToast(err?.message || '创建副本失败');
    }
  };

  const handleToggleNoteImportant = async (noteId: string) => {
    try {
      const cached = noteCache.get(noteId);
      const summary = notesRef.current.find((n) => n.note_id === noteId);
      const curImportant = cached ? Boolean(cached.important) : Boolean(summary?.important);
      const next = !curImportant;
      const updated = await api.saveNote(noteId, { important: next });
      handleNoteUpdated(updated);
      if (sidebarTabRef.current === 'starred') {
        await fetchTree('starred');
      }
      showToast(next ? '已设为重点笔记' : '已取消重点标记');
    } catch (err: any) {
      showToast(err?.message || '更新重点标记失败');
    }
  };

  const handleToggleNotePinned = async (noteId: string) => {
    try {
      const cached = noteCache.get(noteId);
      const summary = notesRef.current.find((n) => n.note_id === noteId);
      const curPinned = cached ? Boolean(cached.pinned) : Boolean(summary?.pinned);
      const next = !curPinned;
      const updated = await api.saveNote(noteId, { pinned: next });
      handleNoteUpdated(updated);
      showToast(next ? '已在当前分组置顶' : '已取消置顶');
    } catch (err: any) {
      showToast(err?.message || '更新置顶状态失败');
    }
  };

  const handleMoveNote = async (noteId: string, targetFolderId: string) => {
    try {
      const updated = await api.saveNote(noteId, { folder_id: targetFolderId });
      setNoteCache((prev) => {
        const next = new Map(prev);
        next.set(updated.note_id, updated);
        return next;
      });
      await fetchTree();
      showToast('笔记已移动');
    } catch (err: any) {
      showToast(err?.message || '移动笔记失败');
    }
    setMoveNoteTarget(null);
  };

  const handleReorderFolder = async (
    draggedFolderId: string,
    targetParentId: string,
    beforeFolderId: string | null
  ) => {
    const siblings = folders
      .filter((f) => (f.parent_id || '') === targetParentId && f.folder_id !== draggedFolderId)
      .map((f) => f.folder_id);

    if (beforeFolderId) {
      const idx = siblings.indexOf(beforeFolderId);
      if (idx >= 0) siblings.splice(idx, 0, draggedFolderId);
      else siblings.push(draggedFolderId);
    } else {
      siblings.push(draggedFolderId);
    }

    try {
      await api.reorderFolders(targetParentId, siblings);
      await fetchTree();
    } catch (err: any) {
      showToast(`分组排序失败：${err?.message || '未知错误'}`);
    }
  };

  const handleDeleteFolder = (folder: Folder) => {
    setConfirmState({
      title: '安全删除分组',
      message: `确定删除分组「${folder.name}」吗？\n分组内的子分组和笔记「不会被删除」，而是自动安全上移到上一级（或未分组）。`,
      confirmText: '安全删除',
      danger: true,
      onConfirm: async () => {
        try {
          const res = await api.deleteFolder(folder.folder_id);
          await fetchTree();
          showToast(
            `已删除分组（保留 ${res.movedFolders} 个子分组、${res.movedNotes} 篇笔记）`
          );
        } catch (err: any) {
          showToast(err?.message || '删除分组失败');
        }
        setConfirmState(null);
      },
    });
  };

  const handleReorderNote = async (
    draggedNoteId: string,
    targetFolderId: string,
    beforeNoteId: string | null
  ) => {
    // Reorder strictly via independent sort_order (NEVER modifies updated_at!)
    const allInTarget = notes
      .filter((n) => (n.folder_id || '') === targetFolderId && n.note_id !== draggedNoteId)
      .map((n) => n.note_id);

    if (beforeNoteId) {
      const idx = allInTarget.indexOf(beforeNoteId);
      if (idx >= 0) allInTarget.splice(idx, 0, draggedNoteId);
      else allInTarget.push(draggedNoteId);
    } else {
      allInTarget.push(draggedNoteId);
    }

    try {
      await api.reorderNotes(targetFolderId, allInTarget);
      await fetchTree();
      // Keep cached note folder_id in sync if open
      const cached = noteCache.get(draggedNoteId);
      if (cached) {
        setNoteCache((prev) => {
          const next = new Map(prev);
          next.set(draggedNoteId, { ...cached, folder_id: targetFolderId });
          return next;
        });
      }
    } catch (err: any) {
      showToast(`排序失败：${err?.message || '未知错误'}`);
    }
  };

  const handleDeleteNote = (noteId: string) => {
    const summary = notes.find((n) => n.note_id === noteId);
    setConfirmState({
      title: '移入回收站',
      message: `确定把笔记「${summary?.title || '此笔记'}」移入回收站吗？随时可以在左下角「回收站」还原。`,
      confirmText: '移入回收站',
      danger: true,
      onConfirm: async () => {
        try {
          await api.deleteNote(noteId, false);
          closeTab(`note:${noteId}`);
          await fetchTree();
          showToast('已移入回收站');
        } catch (err: any) {
          showToast(err?.message || '删除失败');
        }
        setConfirmState(null);
      },
    });
  };

  const handleRestoreNote = async (noteId: string) => {
    try {
      await api.restoreNote(noteId);
      await fetchTree();
      showToast('已还原笔记');
    } catch (err: any) {
      showToast(err?.message || '还原失败');
    }
  };

  const handlePermanentDeleteNote = async (noteId: string) => {
    try {
      await api.deleteNote(noteId, true);
      await fetchTree();
      showToast('已彻底删除');
    } catch (err: any) {
      showToast(err?.message || '删除失败');
    }
  };

  const handleEmptyTrash = async () => {
    try {
      const res = await api.emptyTrash();
      await fetchTree();
      showToast(res.deleted > 0 ? `已清空回收站（共 ${res.deleted} 篇）` : '回收站已为空');
    } catch (err: any) {
      showToast(err?.message || '清空回收站失败');
    }
  };

  const closeBrushTabImmediate = useCallback((brushTabId: string, returnToSource = true) => {
    const curTabs = tabsRef.current;
    const target = curTabs.find((t) => t.id === brushTabId && t.kind === 'brush') as
      | Extract<TabItem, { kind: 'brush' }>
      | undefined;
    if (!target) return;
    const idx = curTabs.findIndex((t) => t.id === brushTabId);
    const nextTabs = curTabs.filter((t) => t.id !== brushTabId);
    tabsRef.current = nextTabs;
    setTabs(nextTabs);

    if (activeTabIdRef.current === brushTabId) {
      const sourceTab =
        returnToSource && target.sourceTabId
          ? nextTabs.find((t) => t.id === target.sourceTabId)
          : undefined;
      const fallback = sourceTab || nextTabs[idx] || nextTabs[idx - 1] || null;
      const nextId = fallback ? fallback.id : null;
      activeTabIdRef.current = nextId;
      setActiveTabId(nextId);
      if (fallback?.kind === 'note') {
        window.location.hash = `#/notes/${encodeURIComponent(fallback.noteId)}`;
      } else {
        window.location.hash = '';
      }
    }
  }, []);

  const requestCloseBrushTab = useCallback(
    (brushTabId: string, forceDirty?: boolean) => {
      const target = tabsRef.current.find((t) => t.id === brushTabId && t.kind === 'brush') as
        | Extract<TabItem, { kind: 'brush' }>
        | undefined;
      if (!target) return;
      const isDirty = forceDirty ?? Boolean(target.dirty);
      if (!isDirty) {
        closeBrushTabImmediate(brushTabId, true);
        return;
      }
      setConfirmState({
        title: '放弃未保存的绘图？',
        message:
          '当前画布有未保存的绘制内容，直接关闭将会【丢失】。\n建议点击「取消」返回画板，再点击右上角「确定」保存到笔记。',
        confirmText: '放弃并关闭',
        danger: true,
        onConfirm: () => {
          setConfirmState(null);
          closeBrushTabImmediate(brushTabId, true);
        },
      });
    },
    [closeBrushTabImmediate]
  );

  const openBrushTab = useCallback((req: BrushModalRequest) => {
    const curTabs = tabsRef.current;
    if (req.mode === 'edit-drawing' && req.drawingId) {
      const existing = curTabs.find(
        (t) => t.kind === 'brush' && t.request.drawingId === req.drawingId
      );
      if (existing) {
        setActiveTabId(existing.id);
        activeTabIdRef.current = existing.id;
        setLightbox(null);
        setMobilePane('editor');
        setDrawerOpen(false);
        return;
      }
    }

    const sourceTabId = req.sourceTabId || activeTabIdRef.current || '';
    const brushTabId = `brush:${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const title =
      req.title ||
      (req.mode === 'edit-drawing'
        ? '编辑绘图'
        : req.mode === 'annotate-image'
          ? '标注图片'
          : '新建绘图');

    const newTab: Extract<TabItem, { kind: 'brush' }> = {
      kind: 'brush',
      id: brushTabId,
      title,
      sourceTabId,
      request: { ...req, sourceTabId, title },
      dirty: false,
    };

    const srcIdx = curTabs.findIndex((t) => t.id === sourceTabId);
    const nextTabs =
      srcIdx >= 0
        ? [...curTabs.slice(0, srcIdx + 1), newTab, ...curTabs.slice(srcIdx + 1)]
        : [...curTabs, newTab];

    tabsRef.current = nextTabs;
    setTabs(nextTabs);
    activeTabIdRef.current = brushTabId;
    setActiveTabId(brushTabId);
    setMobilePane('editor');
    setDrawerOpen(false);
  }, []);

  // Warn before quitting/reloading window if any brush tab has unsaved drawing strokes
  useEffect(() => {
    const hasDirtyBrush = tabs.some((t) => t.kind === 'brush' && t.dirty);
    if (!hasDirtyBrush) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [tabs]);

  const closeTab = (tabId: string, force = false) => {
    const curTabs = tabsRef.current;
    const target = curTabs.find((t) => t.id === tabId);
    if (!target) return;

    if (target.kind === 'brush') {
      if (force) closeBrushTabImmediate(tabId, true);
      else requestCloseBrushTab(tabId);
      return;
    }

    if (!force && target.kind === 'md' && target.dirty) {
      setConfirmState({
        title: '关闭未保存文档',
        message: `Markdown 文档「${target.fileName}」有未写回硬盘的修改，确定直接关闭吗？`,
        confirmText: '直接关闭',
        danger: true,
        onConfirm: () => {
          setConfirmState(null);
          closeTab(tabId, true);
        },
      });
      return;
    }

    const idx = curTabs.findIndex((t) => t.id === tabId);
    const nextTabs = curTabs.filter((t) => t.id !== tabId);
    tabsRef.current = nextTabs;
    setTabs(nextTabs);

    if (splitTabIdRef.current === tabId) {
      setSplitTabId(null);
      setFocusedPane('left');
    }

    if (activeTabIdRef.current === tabId) {
      const fallback = nextTabs[idx] || nextTabs[idx - 1] || null;
      const nextId = fallback ? fallback.id : null;
      activeTabIdRef.current = nextId;
      setActiveTabId(nextId);
      if (fallback?.kind === 'note') {
        window.location.hash = `#/notes/${encodeURIComponent(fallback.noteId)}`;
      } else {
        window.location.hash = '';
      }
    }
  };

  closeTabRef.current = closeTab;

  const handleNoteUpdated = useCallback((updated: Note) => {
    setNoteCache((prev) => {
      const next = new Map(prev);
      next.set(updated.note_id, updated);
      return next;
    });
    setTabs((prev) => {
      const match = prev.find((t) => t.kind === 'note' && t.noteId === updated.note_id);
      if (!match || match.title === updated.title) return prev;
      return prev.map((t) =>
        t.kind === 'note' && t.noteId === updated.note_id ? { ...t, title: updated.title } : t
      );
    });
    // Patch active 'files' list in place to avoid 4 redundant DB round-trips per auto-save
    if (sidebarTabRef.current === 'files' && notesRef.current.some((n) => n.note_id === updated.note_id)) {
      setNotes((prev) => {
        const idx = prev.findIndex((n) => n.note_id === updated.note_id);
        if (idx < 0) return prev;
        const cur = prev[idx];
        let imgCount = cur.image_count;
        try {
          const parsed = JSON.parse(updated.images_json || '[]');
          if (Array.isArray(parsed)) imgCount = parsed.length;
        } catch {
          // keep previous count
        }
        const snippet = (updated.plain_text || '').replace(/\s+/g, ' ').trim().slice(0, 90);
        const nextRow: NoteSummary = {
          ...cur,
          title: updated.title,
          important: updated.important,
          pinned: updated.pinned,
          remark: updated.remark,
          folder_id: updated.folder_id,
          folder: updated.folder,
          sort_order: updated.sort_order,
          updated_at: updated.updated_at,
          snippet,
          image_count: imgCount,
        };
        const next = prev.slice();
        next[idx] = nextRow;
        return next;
      });
    } else {
      void fetchTree();
    }
    try {
      const bc = new BroadcastChannel('sapphire-sync');
      bc.postMessage({ type: 'note-saved', noteId: updated.note_id, title: updated.title });
      bc.close();
    } catch {
      // ignore
    }
    window.setTimeout(() => {
      void api.getSyncStatus().then((st) => setSyncStatus(st)).catch(() => {});
    }, 350);
    window.setTimeout(() => {
      void api.getSyncStatus().then((st) => setSyncStatus(st)).catch(() => {});
    }, 4500);
  }, [fetchTree]);

  useEffect(() => {
    let mounted = true;
    const poll = () => {
      void api
        .getSyncStatus()
        .then((st) => {
          if (!mounted) return;
          setSyncStatus((prev) => {
            if (
              prev &&
              prev.enabled === st.enabled &&
              prev.syncing === st.syncing &&
              prev.pendingPush === st.pendingPush &&
              prev.lastSyncAt === st.lastSyncAt &&
              prev.lastError === st.lastError &&
              prev.fileCount === st.fileCount &&
              prev.latencyMs === st.latencyMs
            ) {
              return prev;
            }
            return st;
          });
        })
        .catch(() => {});
    };
    const refreshMeta = () => {
      void api.getStorage().then((info) => { if (mounted) setStorageInfo(info); }).catch(() => {});
      void api.getBlogConfig().then((cfg) => { if (mounted) setBlogConfig(cfg); }).catch(() => {});
    };
    poll();
    refreshMeta();
    const timer = window.setInterval(poll, 10000);
    const offSync = window.desktopBridge?.onSyncUpdated?.(() => {
      void fetchTree();
      poll();
      // Refresh any currently open note tabs from disk so NoteEditor stays synced with remote pulls
      const openNoteIds = Array.from(
        new Set(tabsRef.current.filter((t) => t.kind === 'note').map((t) => t.noteId))
      );
      for (const nid of openNoteIds) {
        void api
          .getNote(nid)
          .then((fresh) => {
            if (!mounted || !fresh) return;
            setNoteCache((prev) => {
              const cur = prev.get(nid);
              if (cur && cur.updated_at === fresh.updated_at && cur.html === fresh.html && cur.markdown === fresh.markdown) {
                return prev;
              }
              const next = new Map(prev);
              next.set(nid, fresh);
              return next;
            });
          })
          .catch(() => {});
      }
    });
    return () => {
      mounted = false;
      window.clearInterval(timer);
      if (offSync) offSync();
    };
  }, [fetchTree]);

  const handleSwitchVaultDirect = useCallback(async (dirPath: string) => {
    try {
      const res = await api.switchStorage(dirPath);
      setStorageInfo(res.storage);
      setWorkspaceMode('vault');
      await handleStorageChanged(res);
    } catch (err: any) {
      showToast(`切换笔记本失败：${err?.message || '未知错误'}`);
    }
  }, [handleStorageChanged, showToast]);

  const handleCreateVaultDirect = useCallback(async (rawName: string) => {
    const clean = rawName.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
    if (!clean) return;
    const baseDir = storageInfo?.dataDir || '';
    const parent = baseDir ? baseDir.replace(/[\\/][^\\/]+[\\/]*$/, '') : '';
    const sep = baseDir.includes('\\') ? '\\' : '/';
    const targetDir = parent ? `${parent}${sep}${clean}` : clean;
    try {
      const res = await api.switchStorage(targetDir);
      setStorageInfo(res.storage);
      setWorkspaceMode('vault');
      await handleStorageChanged(res);
      showToast(`已创建并打开笔记本「${clean}」`);
    } catch (err: any) {
      showToast(`创建笔记本失败：${err?.message || '未知错误'}`);
    }
  }, [handleStorageChanged, showToast, storageInfo]);

  const handleToggleFolderCollapse = (folderId: string) => {
    const exists = settings.collapsedFolders.includes(folderId);
    const next = exists
      ? settings.collapsedFolders.filter((id) => id !== folderId)
      : [...settings.collapsedFolders, folderId];
    updateSettings({ collapsedFolders: next });
  };

  const handleToggleCollapseAll = () => {
    const allCollapsed =
      folders.length > 0 && folders.every((f) => settings.collapsedFolders.includes(f.folder_id));
    updateSettings({
      collapsedFolders: allCollapsed ? [] : folders.map((f) => f.folder_id),
    });
  };

  // Global Obsidian-style shortcuts: ⌘/Ctrl+O (open .md), ⌘⇧/Ctrl+Shift+F (search), ⌘/Ctrl+N (new note), ⌘/Ctrl+/-/0 (zoom), ⌘/Ctrl+, (settings), ⌘/Ctrl+W (close tab)
  useEffect(() => {
    const hasMacMenu = Boolean(window.desktopBridge?.platform === 'darwin' && window.desktopBridge?.onMenuAction);
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key === ',' && !e.shiftKey) {
        if (hasMacMenu) return;
        if (document.querySelector('.lightbox-overlay')) {
          return;
        }
        e.preventDefault();
        setSettingsTab((prev) => (prev ? null : 'appearance'));
        return;
      }
      if (document.querySelector('.lightbox-overlay, .modal-backdrop')) {
        return;
      }
      if (!mod) return;
      const k = e.key.toLowerCase();
      if (k === 'w' && !e.shiftKey && tabsRef.current.length > 0 && activeTabIdRef.current) {
        e.preventDefault();
        closeTabRef.current(activeTabIdRef.current);
      } else if (k === 'o' && !e.shiftKey) {
        e.preventDefault();
        void handleOpenMdDialog();
      } else if (k === 'f' && e.shiftKey) {
        e.preventDefault();
        if (windowClass === 'compact') setMobilePane('list');
        else if (windowClass === 'medium') setDrawerOpen(true);
        else if (settings.sidebarCollapsed) updateSettings({ sidebarCollapsed: false });
        setSidebarTab('search');
        setSearchFocusSeq((n) => n + 1);
      } else if (k === 'n' && !e.shiftKey) {
        e.preventDefault();
        void handleCreateNote('');
      } else if (e.key === '=' || e.key === '+') {
        e.preventDefault();
        updateSettings({ zoom: Math.min(200, zoomRef.current + 10) });
      } else if (e.key === '-') {
        e.preventDefault();
        updateSettings({ zoom: Math.max(70, zoomRef.current - 10) });
      } else if (e.key === '0') {
        e.preventDefault();
        updateSettings({ zoom: 100 });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [windowClass, settings.sidebarCollapsed]);

  // macOS native menu IPC routing + hiddenInset titlebar class & fullscreen sync
  useEffect(() => {
    const bridge = window.desktopBridge;
    const isMacElectron = Boolean(bridge?.isElectron && bridge?.platform === 'darwin');
    if (isMacElectron) {
      document.documentElement.classList.add('is-mac-electron');
    }
    const offFs = bridge?.onFullscreenChange?.((isFull) => {
      document.documentElement.classList.toggle('is-mac-fullscreen', isFull);
    });
    if (!bridge?.onMenuAction) {
      return () => {
        offFs?.();
      };
    }

    const dispatchHistory = (action: 'undo' | 'redo') => {
      const activeEl = document.activeElement as HTMLElement | null;
      const tag = activeEl?.tagName?.toLowerCase();
      const isTextField = tag === 'input' || tag === 'textarea' || tag === 'select';
      if (isTextField) {
        if (action === 'undo') void bridge.nativeUndo?.();
        else void bridge.nativeRedo?.();
        return;
      }
      const hasOverlay = Boolean(document.querySelector('.modal-backdrop, .lightbox-overlay'));
      if (!hasOverlay && activeTabIdRef.current?.startsWith('brush:')) {
        window.dispatchEvent(new CustomEvent('sapphire:brush-history', { detail: action }));
        return;
      }
      if (!hasOverlay && activeEl?.closest?.('.ProseMirror')) {
        window.dispatchEvent(new CustomEvent('sapphire:editor-history', { detail: action }));
        return;
      }
      if (action === 'undo') void bridge.nativeUndo?.();
      else void bridge.nativeRedo?.();
    };

    const offSettings = bridge.onMenuAction('menu:open-settings', () => {
      if (document.querySelector('.lightbox-overlay')) return;
      setSettingsTab((prev) => (prev ? null : 'appearance'));
    });
    const offUndo = bridge.onMenuAction('menu:undo', () => dispatchHistory('undo'));
    const offRedo = bridge.onMenuAction('menu:redo', () => dispatchHistory('redo'));

    return () => {
      offFs?.();
      offSettings();
      offUndo();
      offRedo();
    };
  }, []);

  const handleSelectTheme = (id: ThemeId) => {
    const def = getThemeDef(id);
    updateSettings({
      theme: id,
      ...(def.polarity === 'light' ? { lastLightTheme: id } : { lastDarkTheme: id }),
    });
  };

  const handleCycleTheme = () => {
    if (activeTheme.polarity === 'dark') {
      const candidate = settings.lastLightTheme
        ? getThemeDef(settings.lastLightTheme)
        : null;
      const target =
        candidate && candidate.polarity === 'light' ? candidate.id : DEFAULT_LIGHT_THEME;
      handleSelectTheme(target);
    } else {
      const candidate = settings.lastDarkTheme
        ? getThemeDef(settings.lastDarkTheme)
        : null;
      const target =
        candidate && candidate.polarity === 'dark' ? candidate.id : DEFAULT_DARK_THEME;
      handleSelectTheme(target);
    }
  };

  const startSidebarResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = settings.sidebarWidth;
    const minW =
      window.desktopBridge?.isElectron && window.desktopBridge?.platform === 'darwin' ? 248 : 200;
    const onMove = (ev: MouseEvent) => {
      const nextW = Math.max(minW, Math.min(480, Math.round(startW + (ev.clientX - startX))));
      setSettings((s) => ({ ...s, sidebarWidth: nextW }));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      setSettings((s) => {
        void api.saveSettings({ sidebarWidth: s.sidebarWidth }).catch(() => {});
        return s;
      });
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // Cross-window sync (standalone pop-out windows <-> main window)
  useEffect(() => {
    if (typeof BroadcastChannel === 'undefined') return;
    const bc = new BroadcastChannel('sapphire-sync');
    bc.onmessage = (e) => {
      const msg = e.data;
      if (msg?.type === 'note-saved' && msg.noteId) {
        void fetchTree();
      } else if (msg?.type === 'drawing-saved') {
        void fetchTree();
      }
    };
    return () => bc.close();
  }, [fetchTree]);

  const handleSplitTab = useCallback(
    (tabId: string) => {
      if (tabId === activeTabIdRef.current) {
        const other = tabsRef.current.find((t) => t.id !== tabId);
        if (other) {
          setActiveTabId(other.id);
          setSplitTabId(tabId);
          setFocusedPane('right');
          return;
        }
        showToast('再打开一篇笔记即可并排分屏');
        return;
      }
      setSplitTabId(tabId);
      setFocusedPane('right');
    },
    [showToast]
  );

  const handleToggleSplit = useCallback(async () => {
    if (splitTabIdRef.current) {
      setSplitTabId(null);
      setFocusedPane('left');
      return;
    }
    const other = tabsRef.current.find((t) => t.id !== activeTabIdRef.current);
    if (other) {
      setSplitTabId(other.id);
      setFocusedPane('right');
      return;
    }
    // Only 1 tab open: try opening a second note from the sidebar list
    const curActive = tabsRef.current.find((t) => t.id === activeTabIdRef.current);
    const otherNote = notesRef.current.find(
      (n) => !(curActive?.kind === 'note' && curActive.noteId === n.note_id)
    );
    if (otherNote) {
      const tabId = `note:${otherNote.note_id}`;
      const full = await api.getNote(otherNote.note_id);
      setNoteCache((prev) => {
        const next = new Map(prev);
        next.set(full.note_id, full);
        return next;
      });
      setTabs((prev) =>
        prev.some((t) => t.id === tabId)
          ? prev
          : [...prev, { kind: 'note', id: tabId, noteId: full.note_id, title: full.title }]
      );
      setSplitTabId(tabId);
      setFocusedPane('right');
      return;
    }
    showToast('当前只有 1 篇笔记，先新建一篇即可分屏对照');
  }, [showToast]);

  // Chrome-style magnetic dock-back events from Electron main process
  useEffect(() => {
    const bridge = window.desktopBridge;
    if (!bridge?.onDockEvent) return;
    const offPreview = bridge.onDockEvent('tab:dock-preview', (data) => {
      if (data?.active) {
        setDockPreview({ active: true, title: data.title || '' });
      } else {
        setDockPreview(null);
      }
    });
    const offDock = bridge.onDockEvent('tab:dock-back', (data) => {
      setDockPreview(null);
      if (data?.noteId) {
        void openNoteTab(data.noteId);
        showToast(`已吸回标签栏：「${data.title || '笔记'}」`);
      } else if (data?.drawingId) {
        openBrushTab({
          targetKind: 'note',
          mode: 'edit-drawing',
          drawingId: data.drawingId,
          title: data.title || '编辑绘图',
          onSaved: () => {
            void fetchTree();
          },
        });
        showToast('已将画板吸回标签栏');
      }
    });
    return () => {
      offPreview();
      offDock();
    };
  }, [fetchTree, openBrushTab, openNoteTab, showToast]);

  const handlePopOutTab = useCallback(
    (tabId: string, pos?: { x: number; y: number }) => {
      const target = tabsRef.current.find((t) => t.id === tabId);
      if (!target) return;
      if (target.kind === 'note') {
        // Flush any focused input/editor blur save before detaching so pop-out loads latest text
        const ae = document.activeElement as HTMLElement | null;
        if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable)) {
          ae.blur();
        }
        window.setTimeout(() => {
          if (window.desktopBridge?.openPopOutWindow) {
            void window.desktopBridge.openPopOutWindow({
              noteId: target.noteId,
              title: target.title,
              x: pos?.x,
              y: pos?.y,
            });
          } else {
            window.open(`/?popout=1&noteId=${encodeURIComponent(target.noteId)}`, '_blank');
          }
          closeTabRef.current(tabId, true);
          showToast(`已脱离到独立窗口：「${target.title || '未命名笔记'}」`);
        }, 60);
      } else if (target.kind === 'brush' && target.request.drawingId) {
        if (target.dirty) {
          showToast('请先保存当前画板，再脱离为独立窗口');
          return;
        }
        if (window.desktopBridge?.openPopOutWindow) {
          void window.desktopBridge.openPopOutWindow({
            drawingId: target.request.drawingId,
            title: target.title,
            x: pos?.x,
            y: pos?.y,
          });
        } else {
          window.open(`/?popout=1&drawingId=${encodeURIComponent(target.request.drawingId)}`, '_blank');
        }
        closeTabRef.current(tabId, true);
        showToast('已将画板脱离到独立窗口');
      }
    },
    [showToast]
  );

  const startSplitResize = (e: React.MouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const container = (e.currentTarget.parentElement as HTMLElement | null);
    const totalW = Math.max(400, container?.getBoundingClientRect().width || window.innerWidth);
    const startRatio = splitRatio;
    const onMove = (ev: MouseEvent) => {
      const next = Math.max(0.25, Math.min(0.75, startRatio + (ev.clientX - startX) / totalW));
      setSplitRatio(next);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      setSplitRatio((r) => {
        try {
          localStorage.setItem('sapphire_split_ratio', String(r));
        } catch {
          // ignore
        }
        return r;
      });
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const activeTab = tabs.find((t) => t.id === activeTabId) || null;
  const splitTab =
    splitTabId && splitTabId !== activeTabId
      ? tabs.find((t) => t.id === splitTabId) || null
      : null;
  const isSplitActive = Boolean(splitTab && activeTab);
  const activeNote = activeTab?.kind === 'note' ? noteCache.get(activeTab.noteId) || null : null;

  const isCompact = windowClass === 'compact';
  const isMedium = windowClass === 'medium';
  const showSidebarExpanded = !isCompact && !isMedium && !settings.sidebarCollapsed;
  const showSidebarCompact = isCompact && mobilePane === 'list';
  const showSidebarDrawer = isMedium && drawerOpen;
  const showMainArea = !isCompact || mobilePane === 'editor';

  const handleToggleSidebar = () => {
    if (isCompact) {
      setMobilePane((p) => (p === 'list' ? 'editor' : 'list'));
    } else if (isMedium) {
      setDrawerOpen((v) => !v);
    } else {
      updateSettings({ sidebarCollapsed: !settings.sidebarCollapsed });
    }
  };

  if (bootLoading) {
    return (
      <div className="skeleton-shell" aria-label="正在加载笔记本">
        <div className="skeleton-sidebar">
          <div className="sk-bar sk-title" />
          <div className="sk-bar sk-pill" />
          <div className="sk-bar sk-row" />
          <div className="sk-bar sk-row" />
          <div className="sk-bar sk-row short" />
        </div>
        <div className="skeleton-main">
          <div className="sk-topbar" />
          <div className="sk-content">
            <div className="sk-bar sk-headline" />
            <div className="sk-bar sk-line" />
            <div className="sk-bar sk-line" />
            <div className="sk-bar sk-line short" />
            <div className="sk-card" />
          </div>
        </div>
      </div>
    );
  }

  const visibleNotes =
    notesTab !== sidebarTab
      ? sidebarTab === 'trash'
        ? []
        : sidebarTab === 'starred' && notesTab === 'files'
          ? notes.filter((n) => !n.deleted_at && n.important)
          : []
      : sidebarTab === 'trash'
        ? notes.filter((n) => Boolean(n.deleted_at))
        : sidebarTab === 'starred'
          ? notes.filter((n) => !n.deleted_at && n.important)
          : notes.filter((n) => !n.deleted_at);

  if (workspaceMode === 'blog' && blogConfig?.configured) {
    return (
      <>
        <BlogWorkspace
          sidebarWidth={settings.sidebarWidth}
          blogConfig={blogConfig}
          storageInfo={storageInfo}
          lastHighlightColor={settings.lastHighlightColor}
          lastTextColor={settings.lastTextColor}
          onHighlightColorChange={(c) => updateSettings({ lastHighlightColor: c })}
          onTextColorChange={(c) => updateSettings({ lastTextColor: c })}
          onSwitchToVault={(dirPath) => {
            if (dirPath && dirPath !== storageInfo?.dataDir) {
              void handleSwitchVaultDirect(dirPath);
            } else {
              setWorkspaceMode('vault');
            }
          }}
          onCreateVault={handleCreateVaultDirect}
          onOpenSettings={(tab = 'blog') => setSettingsTab(tab)}
          onToast={showToast}
        />
        {settingsTab && (
          <SettingsModal
            initialTab={settingsTab}
            themeId={activeThemeId}
            zoom={settings.zoom}
            imageSize={settings.imageSize}
            aiConfig={normalizeAiConfig(settings.ai)}
            noteCount={totalNoteCount}
            folderCount={folders.length}
            trashCount={trashCount}
            onSelectTheme={handleSelectTheme}
            onZoomChange={(z) => updateSettings({ zoom: z })}
            onImageSizeChange={(sz: ImageSizePreset) => updateSettings({ imageSize: sz })}
            onSaveAiConfig={(ai) => updateSettings({ ai })}
            onStorageChanged={async (res) => {
              setStorageInfo(res.storage);
              setWorkspaceMode('vault');
              await handleStorageChanged(res);
            }}
            onShowDataFolder={
              window.desktopBridge?.showDataFolder
                ? () => void window.desktopBridge!.showDataFolder()
                : undefined
            }
            onOpenInBrowser={
              window.desktopBridge?.openExternalUrl
                ? (url) => void window.desktopBridge!.openExternalUrl(url)
                : undefined
            }
            onToast={showToast}
            onSyncStatusChange={setSyncStatus}
            onBlogConfigChange={setBlogConfig}
            onClose={() => setSettingsTab(null)}
          />
        )}
        {toast && <div className="toast">{toast}</div>}
      </>
    );
  }

  return (
    <div
      className={`app-shell wc-${windowClass}`}
      style={{ ['--app-zoom' as string]: `${settings.zoom / 100}` }}
    >
      {showSidebarDrawer && (
        <div className="drawer-scrim" onClick={() => setDrawerOpen(false)} />
      )}

      {(showSidebarExpanded || showSidebarCompact || showSidebarDrawer) && (
        <>
          <Sidebar
            width={isCompact ? 0 : settings.sidebarWidth}
            folders={folders}
            notes={visibleNotes}
            trashCount={trashCount}
            syncStatus={syncStatus}
            storageInfo={storageInfo}
            blogConfig={blogConfig}
            activeNoteId={activeTab?.kind === 'note' ? activeTab.noteId : null}
            searchQuery={searchQuery}
            activeTab={sidebarTab}
            searchFocusSeq={searchFocusSeq}
            collapsedFolders={settings.collapsedFolders}
            onSearchChange={setSearchQuery}
            onTabChange={setSidebarTab}
            onToggleSidebar={handleToggleSidebar}
            onToggleFolderCollapse={handleToggleFolderCollapse}
            onToggleCollapseAll={handleToggleCollapseAll}
            onSelectNote={(nid) => void openNoteTab(nid)}
            onCreateNote={(fid) => void handleCreateNote(fid)}
            onCreateBrushNote={(fid) => void handleCreateBrushNote(fid)}
            onImportMdToFolder={(fid) => void handleImportMdToFolder(fid)}
            onCreateFolderDirect={handleCreateFolderDirect}
            onRenameFolderDirect={handleRenameFolderDirect}
            onMoveFolderPrompt={(f) => setMoveFolderTarget(f)}
            onMoveFolderDirect={(fid, pid) => void handleMoveFolder(fid, pid)}
            onReorderFolder={(fid, pid, before) => void handleReorderFolder(fid, pid, before)}
            onDeleteFolder={handleDeleteFolder}
            onRenameNoteDirect={handleRenameNoteDirect}
            onDuplicateNote={(nid) => void handleDuplicateNote(nid)}
            onToggleNoteImportant={(nid) => void handleToggleNoteImportant(nid)}
            onToggleNotePinned={(nid) => void handleToggleNotePinned(nid)}
            onMoveNotePrompt={(n) => setMoveNoteTarget(n)}
            onDeleteNote={handleDeleteNote}
            onReorderNote={(nid, tfid, before) => void handleReorderNote(nid, tfid, before)}
            onOpenMdFile={() => void handleOpenMdDialog()}
            onRestoreNote={(nid) => void handleRestoreNote(nid)}
            onPermanentDeleteNote={handlePermanentDeleteNote}
            onEmptyTrash={() => void handleEmptyTrash()}
            onOpenSettings={(tab = 'appearance') => setSettingsTab(tab)}
            onSyncStatusChange={setSyncStatus}
            onSwitchVault={(dirPath) => void handleSwitchVaultDirect(dirPath)}
            onCreateVault={handleCreateVaultDirect}
            onEnterBlogMode={() => setWorkspaceMode('blog')}
          />
          {showSidebarExpanded && (
            <div
              className="sidebar-resizer"
              title="拖拽调整侧边栏宽度"
              onMouseDown={startSidebarResize}
            />
          )}
        </>
      )}

      {showMainArea && (
        <main className="main-area">
          <TabBar
            tabs={tabs}
            activeTabId={activeTabId}
            splitTabId={splitTab?.id || null}
            dockPreview={dockPreview}
            sidebarCollapsed={isCompact ? mobilePane !== 'list' : isMedium ? !drawerOpen : settings.sidebarCollapsed}
            themeId={activeThemeId}
            themePolarity={activeTheme.polarity}
            themeName={activeTheme.name}
            zoom={settings.zoom}
            onSelectTab={(id) => {
              if (splitTabIdRef.current && focusedPaneRef.current === 'right' && id !== activeTabIdRef.current) {
                setSplitTabId(id);
                return;
              }
              if (id === splitTabIdRef.current) {
                setFocusedPane('right');
                return;
              }
              setActiveTabId(id);
              setFocusedPane('left');
              const t = tabs.find((x) => x.id === id);
              if (t?.kind === 'note') {
                window.location.hash = `#/notes/${encodeURIComponent(t.noteId)}`;
              }
            }}
            onCloseTab={closeTab}
            onNewNote={() => void handleCreateNote('')}
            onNewBrushNote={() => void handleCreateBrushNote('')}
            onToggleSidebar={handleToggleSidebar}
            onToggleSplit={() => void handleToggleSplit()}
            onSplitTab={handleSplitTab}
            onPopOutTab={handlePopOutTab}
            onReorderTabs={(fromId, toId) => {
              setTabs((prev) => {
                const fromIdx = prev.findIndex((t) => t.id === fromId);
                const toIdx = prev.findIndex((t) => t.id === toId);
                if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return prev;
                const next = prev.slice();
                const [moved] = next.splice(fromIdx, 1);
                next.splice(toIdx, 0, moved);
                tabsRef.current = next;
                return next;
              });
            }}
            onSelectTheme={handleSelectTheme}
            onCycleTheme={handleCycleTheme}
            onZoomChange={(z) => updateSettings({ zoom: z })}
          />

        <div className={`workspace-body${isSplitActive ? ' is-split' : ''}`}>
          {(() => {
            const brushTabs = tabs.filter(
              (t): t is Extract<TabItem, { kind: 'brush' }> => t.kind === 'brush'
            );
            const docTabIds = new Set<string>();
            if (activeTab && (activeTab.kind === 'note' || activeTab.kind === 'md')) {
              docTabIds.add(activeTab.id);
            }
            if (splitTab && (splitTab.kind === 'note' || splitTab.kind === 'md')) {
              docTabIds.add(splitTab.id);
            }
            for (const bt of brushTabs) {
              if (bt.sourceTabId) docTabIds.add(bt.sourceTabId);
            }
            const mountedDocTabs = tabs.filter(
              (t): t is Extract<TabItem, { kind: 'note' | 'md' }> =>
                (t.kind === 'note' || t.kind === 'md') && docTabIds.has(t.id)
            );

            const renderDocOrBrush = (t: TabItem, isVis: boolean) => {
              if (t.kind === 'note') {
                const nObj = noteCache.get(t.noteId);
                if (!nObj) return null;
                return (
                  <NoteEditor
                    note={nObj}
                    isActive={isVis}
                    autoOpenBrush={pendingBrushNoteId === nObj.note_id}
                    onAutoOpenBrushConsumed={handleAutoOpenBrushConsumed}
                    imageSize={settings.imageSize}
                    lastHighlightColor={settings.lastHighlightColor}
                    lastTextColor={settings.lastTextColor}
                    aiConfig={normalizeAiConfig(settings.ai)}
                    syncStatus={syncStatus}
                    onOpenSyncSettings={() => setSettingsTab('sync')}
                    onHighlightColorChange={(c) => updateSettings({ lastHighlightColor: c })}
                    onTextColorChange={(c) => updateSettings({ lastTextColor: c })}
                    onImageSizeChange={(sz: ImageSizePreset) => updateSettings({ imageSize: sz })}
                    onNoteUpdated={handleNoteUpdated}
                    onDirtyChange={makeDirtyHandler(t.id)}
                    onToast={showToast}
                    onOpenAiSettings={() => setSettingsTab('ai')}
                    onOpenLightbox={handleOpenLightbox}
                    onOpenBrushModal={openBrushTab}
                  />
                );
              }
              if (t.kind === 'md') {
                return (
                  <MdDocumentView
                    filePath={t.filePath}
                    fileName={t.fileName}
                    baseDir={t.baseDir}
                    initialMarkdown={t.initialMarkdown}
                    isActive={isVis}
                    imageSize={settings.imageSize}
                    lastHighlightColor={settings.lastHighlightColor}
                    lastTextColor={settings.lastTextColor}
                    aiConfig={normalizeAiConfig(settings.ai)}
                    onHighlightColorChange={(c) => updateSettings({ lastHighlightColor: c })}
                    onTextColorChange={(c) => updateSettings({ lastTextColor: c })}
                    onImageSizeChange={(sz: ImageSizePreset) => updateSettings({ imageSize: sz })}
                    onImportedToNotebook={async (created) => {
                      await fetchTree();
                      await openNoteTab(created.note_id);
                    }}
                    onDirtyChange={makeDirtyHandler(t.id)}
                    onToast={showToast}
                    onOpenAiSettings={() => setSettingsTab('ai')}
                    onOpenLightbox={handleOpenLightbox}
                    onOpenBrushModal={openBrushTab}
                  />
                );
              }
              return (
                <BrushModal
                  request={t.request}
                  isActive={isVis}
                  onReady={handleBrushReady}
                  onDirtyChange={makeDirtyHandler(t.id)}
                  onRequestClose={(dirty) => requestCloseBrushTab(t.id, dirty)}
                  onClose={() => closeBrushTabImmediate(t.id, true)}
                  onToast={showToast}
                />
              );
            };

            if (isSplitActive && activeTab && splitTab) {
              const renderHeader = (t: TabItem, side: 'left' | 'right') => (
                <div className="split-pane-header">
                  <div className="split-pane-title">
                    {t.kind === 'md' ? (
                      <FileCode2 size={12} />
                    ) : t.kind === 'brush' ? (
                      <CanvasIcon size={12} />
                    ) : (
                      <FileText size={12} />
                    )}
                    <span>{t.title || '未命名笔记'}</span>
                  </div>
                  <div className="split-pane-actions">
                    {(t.kind === 'note' || (t.kind === 'brush' && Boolean(t.request.drawingId))) && (
                      <button
                        type="button"
                        className="split-pane-btn"
                        title="脱离为独立窗口"
                        onClick={(e) => {
                          e.stopPropagation();
                          handlePopOutTab(t.id);
                        }}
                      >
                        <ExternalLink size={12} />
                      </button>
                    )}
                    {side === 'right' && (
                      <button
                        type="button"
                        className="split-pane-btn"
                        data-role="split-close-btn"
                        title="关闭分屏"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSplitTabId(null);
                          setFocusedPane('left');
                        }}
                      >
                        <X size={13} />
                      </button>
                    )}
                  </div>
                </div>
              );

              return (
                <>
                  <div
                    className={`split-pane-column${focusedPane === 'left' ? ' is-focused' : ''}`}
                    data-role="split-left-pane"
                    style={{ flex: `0 0 ${(splitRatio * 100).toFixed(2)}%` }}
                    onMouseDown={() => setFocusedPane('left')}
                  >
                    {renderHeader(activeTab, 'left')}
                    <div className="workspace-pane">
                      {renderDocOrBrush(activeTab, true)}
                    </div>
                  </div>
                  <div
                    className="split-resizer"
                    title="拖拽调整分屏宽度"
                    onMouseDown={startSplitResize}
                  />
                  <div
                    className={`split-pane-column${focusedPane === 'right' ? ' is-focused' : ''}`}
                    data-role="split-right-pane"
                    style={{ flex: '1 1 0%' }}
                    onMouseDown={() => setFocusedPane('right')}
                  >
                    {renderHeader(splitTab, 'right')}
                    <div className="workspace-pane">
                      {renderDocOrBrush(splitTab, true)}
                    </div>
                  </div>
                </>
              );
            }

            return (
              <>
                {mountedDocTabs.map((t) => {
                  const isVis = t.id === activeTabId;
                  return (
                    <div
                      key={t.id}
                      className="workspace-pane"
                      style={{ display: isVis ? 'flex' : 'none' }}
                    >
                      {renderDocOrBrush(t, isVis)}
                    </div>
                  );
                })}

                {brushTabs.map((bt) => {
                  const isVis = bt.id === activeTabId;
                  return (
                    <div
                      key={bt.id}
                      className="workspace-pane"
                      style={{ display: isVis ? 'flex' : 'none' }}
                    >
                      {renderDocOrBrush(bt, isVis)}
                    </div>
                  );
                })}

                {!activeTab && (
                  <div className="empty-workspace">
                    <SapphireLogo size={64} />
                    <h2>蓝宝石 · 打开即写</h2>
                    <p>本地 .md 文件夹库 · 所见即所得富文本 + 原生 MacBrush 画板</p>
                    <div className="empty-actions">
                      <button type="button" className="btn-primary" onClick={() => void handleCreateNote('')}>
                        <FilePlus2 size={16} />
                        新建笔记
                      </button>
                      <button type="button" className="btn-secondary" onClick={() => void handleOpenMdDialog()}>
                        <FileCode2 size={16} />
                        排版打开 .md 文档
                      </button>
                      <button
                        type="button"
                        className="btn-secondary"
                        data-role="empty-new-brush-btn"
                        onClick={() => void handleCreateBrushNote('')}
                      >
                        <CanvasIcon size={16} />
                        新建绘图笔记
                      </button>
                    </div>
                  </div>
                )}
              </>
            );
          })()}
        </div>
        </main>
      )}

      {isCompact && (
        <MobileBottomNav
          activePane={mobilePane}
          onSelectList={() => setMobilePane('list')}
          onSelectEditor={() => setMobilePane('editor')}
          onNewNote={() => void handleCreateNote('')}
        />
      )}

      {isDraggingMdOver && (
        <div className="md-drop-overlay">
          <div className="md-drop-card">
            <FileCode2 size={38} />
            <div>松开鼠标，立即打开 .md 或导入 Excalidraw 绘图</div>
            <span>.md 排版编辑 · .excalidraw / .excalidraw.md 自动转为可编辑矢量画板</span>
          </div>
        </div>
      )}

      {lightbox && (
        <ImageLightbox
          src={lightbox.src}
          alt={lightbox.alt}
          isDrawing={lightbox.isDrawing}
          onClose={() => setLightbox(null)}
          onAnnotate={lightbox.onAnnotate}
        />
      )}

      {settingsTab && (
        <SettingsModal
          initialTab={settingsTab}
          themeId={activeThemeId}
          zoom={settings.zoom}
          imageSize={settings.imageSize}
          aiConfig={normalizeAiConfig(settings.ai)}
          noteCount={totalNoteCount}
          folderCount={folders.length}
          trashCount={trashCount}
          onSelectTheme={handleSelectTheme}
          onZoomChange={(z) => updateSettings({ zoom: z })}
          onImageSizeChange={(sz: ImageSizePreset) => updateSettings({ imageSize: sz })}
          onSaveAiConfig={(ai) => updateSettings({ ai })}
          onStorageChanged={async (res) => {
            setStorageInfo(res.storage);
            await handleStorageChanged(res);
          }}
          onShowDataFolder={
            window.desktopBridge?.showDataFolder
              ? () => void window.desktopBridge!.showDataFolder()
              : undefined
          }
          onOpenInBrowser={
            window.desktopBridge?.openExternalUrl
              ? (url) => void window.desktopBridge!.openExternalUrl(url)
              : undefined
          }
          onToast={showToast}
          onSyncStatusChange={setSyncStatus}
          onBlogConfigChange={setBlogConfig}
          onClose={() => setSettingsTab(null)}
        />
      )}

      {moveFolderTarget && (
        <FolderMoveModal
          folder={moveFolderTarget}
          folders={folders}
          onClose={() => setMoveFolderTarget(null)}
          onMove={(pid) => void handleMoveFolder(moveFolderTarget.folder_id, pid)}
        />
      )}

      {moveNoteTarget && (
        <FolderMoveModal
          note={moveNoteTarget}
          folders={folders}
          onClose={() => setMoveNoteTarget(null)}
          onMove={(fid) => void handleMoveNote(moveNoteTarget.note_id, fid)}
        />
      )}

      {confirmState && (
        <ConfirmModal
          title={confirmState.title}
          message={confirmState.message}
          confirmText={confirmState.confirmText}
          danger={confirmState.danger}
          onCancel={() => setConfirmState(null)}
          onConfirm={confirmState.onConfirm}
        />
      )}

      {toast && <div className="app-toast">{renderEmphasisText(toast)}</div>}
    </div>
  );
};
export default App;
