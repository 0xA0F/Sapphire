import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronRight,
  ChevronDown,
  ChevronsDownUp,
  ChevronsUpDown,
  Cloud,
  Copy,
  FilePlus2,
  FileText,
  FileUp,
  FolderInput,
  FolderPlus,
  FolderTree,
  Globe,
  MoreHorizontal,
  PanelLeft,
  Pencil,
  Pin,
  Plus,
  Recycle,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  SquarePen,
  Star,
  Trash2,
  Folder as FolderIcon,
  Image as ImageIcon,
  X,
  Check,
} from 'lucide-react';
import type { BlogConfig, Folder, NoteSummary, StorageInfo, SyncStatus } from '../types';
import type { SettingsTab } from './SettingsModal';
import { api } from '../services/api';
import { CanvasIcon } from './CanvasIcon';
import { renderEmphasisText } from './HighlightText';
import { modCombo, modShiftCombo } from '../utils/platform';

export type SidebarTab = 'files' | 'search' | 'starred' | 'trash';

interface Props {
  width: number;
  folders: Folder[];
  notes: NoteSummary[];
  trashCount: number;
  syncStatus?: SyncStatus | null;
  storageInfo?: StorageInfo | null;
  blogConfig?: BlogConfig | null;
  activeNoteId: string | null;
  searchQuery: string;
  activeTab: SidebarTab;
  searchFocusSeq: number;
  collapsedFolders: string[];
  onSearchChange: (q: string) => void;
  onTabChange: (tab: SidebarTab) => void;
  onToggleSidebar: () => void;
  onToggleFolderCollapse: (folderId: string) => void;
  onToggleCollapseAll: () => void;
  onSelectNote: (noteId: string) => void;
  onCreateNote: (folderId: string) => void;
  onCreateBrushNote: (folderId: string) => void;
  onImportMdToFolder: (folderId: string) => void;
  onCreateFolderDirect: (parentId: string, name: string) => Promise<void> | void;
  onRenameFolderDirect: (folderId: string, name: string) => Promise<void> | void;
  onMoveFolderPrompt: (folder: Folder) => void;
  onMoveFolderDirect: (folderId: string, targetParentId: string) => void;
  onReorderFolder: (draggedFolderId: string, targetParentId: string, beforeFolderId: string | null) => void;
  onDeleteFolder: (folder: Folder) => void;
  onRenameNoteDirect: (noteId: string, title: string) => Promise<void> | void;
  onDuplicateNote: (noteId: string) => void;
  onToggleNoteImportant: (noteId: string) => void;
  onToggleNotePinned: (noteId: string) => void;
  onMoveNotePrompt: (note: NoteSummary) => void;
  onDeleteNote: (noteId: string) => void;
  onReorderNote: (draggedNoteId: string, targetFolderId: string, beforeNoteId: string | null) => void;
  onOpenMdFile: () => void;
  onRestoreNote: (noteId: string) => void;
  onPermanentDeleteNote: (noteId: string) => void;
  onEmptyTrash: () => void;
  onOpenSettings: (tab?: SettingsTab) => void;
  onSyncStatusChange?: (status: SyncStatus) => void;
  onSwitchVault?: (dirPath: string) => void;
  onCreateVault?: (name: string) => Promise<void> | void;
  onEnterBlogMode?: () => void;
}

type InlineFolderEdit =
  | { kind: 'create'; parentId: string; value: string }
  | { kind: 'rename'; folderId: string; value: string };

type InlineNoteEdit = { noteId: string; value: string };

type SidebarCtxMenu =
  | { kind: 'folder'; x: number; y: number; folder: Folder }
  | { kind: 'note'; x: number; y: number; note: NoteSummary }
  | { kind: 'blank'; x: number; y: number };

type DragItem =
  | {
      kind: 'note';
      id: string;
      folderId: string;
      label: string;
    }
  | {
      kind: 'folder';
      id: string;
      parentId: string;
      label: string;
    };

type PendingDrag = DragItem & {
  startX: number;
  startY: number;
  started: boolean;
};

type DropTarget =
  | { type: 'note'; noteId: string; folderId: string; pos: 'before' | 'after' }
  | { type: 'folder-order'; folderId: string; parentId: string; pos: 'before' | 'after' }
  | { type: 'folder-into'; folderId: string }
  | { type: 'root' };

function renderHighlighted(text: string, query: string): React.ReactNode {
  const trimmed = query.trim();
  if (!trimmed || !text) return text;
  const lowerText = text.toLowerCase();
  const lowerQuery = trimmed.toLowerCase();
  const parts: React.ReactNode[] = [];
  let cursor = 0;
  let matchIdx = lowerText.indexOf(lowerQuery, cursor);
  let key = 0;
  while (matchIdx !== -1) {
    if (matchIdx > cursor) {
      parts.push(text.slice(cursor, matchIdx));
    }
    parts.push(
      <mark key={key++} className="search-hit">
        {text.slice(matchIdx, matchIdx + trimmed.length)}
      </mark>
    );
    cursor = matchIdx + trimmed.length;
    matchIdx = lowerText.indexOf(lowerQuery, cursor);
  }
  if (cursor < text.length) {
    parts.push(text.slice(cursor));
  }
  return parts;
}

export const Sidebar: React.FC<Props> = ({
  width,
  folders,
  notes,
  trashCount,
  syncStatus,
  storageInfo,
  blogConfig,
  activeNoteId,
  searchQuery,
  activeTab,
  searchFocusSeq,
  collapsedFolders,
  onSearchChange,
  onTabChange,
  onToggleSidebar,
  onToggleFolderCollapse,
  onToggleCollapseAll,
  onSelectNote,
  onCreateNote,
  onCreateBrushNote,
  onImportMdToFolder,
  onCreateFolderDirect,
  onRenameFolderDirect,
  onMoveFolderPrompt,
  onMoveFolderDirect,
  onReorderFolder,
  onDeleteFolder,
  onRenameNoteDirect,
  onDuplicateNote,
  onToggleNoteImportant,
  onToggleNotePinned,
  onMoveNotePrompt,
  onDeleteNote,
  onReorderNote,
  onOpenMdFile,
  onRestoreNote,
  onPermanentDeleteNote,
  onEmptyTrash,
  onOpenSettings,
  onSyncStatusChange,
  onSwitchVault,
  onCreateVault,
  onEnterBlogMode,
}) => {
  const [inlineEdit, setInlineEdit] = useState<InlineFolderEdit | null>(null);
  const [inlineNoteEdit, setInlineNoteEdit] = useState<InlineNoteEdit | null>(null);
  const [ctxMenu, setCtxMenu] = useState<SidebarCtxMenu | null>(null);
  const [syncPopoverOpen, setSyncPopoverOpen] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const syncPopoverRef = useRef<HTMLDivElement | null>(null);
  const syncBtnRef = useRef<HTMLButtonElement | null>(null);
  const [vaultMenuOpen, setVaultMenuOpen] = useState(false);
  const [newVaultOpen, setNewVaultOpen] = useState(false);
  const [newVaultName, setNewVaultName] = useState('');
  const vaultMenuRef = useRef<HTMLDivElement | null>(null);
  const vaultBtnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!vaultMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (vaultMenuRef.current?.contains(target) || vaultBtnRef.current?.contains(target)) return;
      setVaultMenuOpen(false);
      setNewVaultOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setVaultMenuOpen(false);
        setNewVaultOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [vaultMenuOpen]);

  useEffect(() => {
    if (!syncPopoverOpen) return;
    setNowTick(Date.now());
    const tick = window.setInterval(() => setNowTick(Date.now()), 5000);
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (syncPopoverRef.current?.contains(target) || syncBtnRef.current?.contains(target)) return;
      setSyncPopoverOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSyncPopoverOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearInterval(tick);
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [syncPopoverOpen]);
  const [ctxPos, setCtxPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });
  const [dragGhost, setDragGhost] = useState<{
    kind: 'note' | 'folder';
    id: string;
    label: string;
    x: number;
    y: number;
    isNested: boolean;
  } | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);

  const treeRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const inlineInputRef = useRef<HTMLInputElement | null>(null);
  const inlineCancelGuardRef = useRef(false);
  const inlineCommittedRef = useRef(false);
  const inlineNoteInputRef = useRef<HTMLInputElement | null>(null);
  const noteCancelGuardRef = useRef(false);
  const noteCommittedRef = useRef(false);
  const ctxMenuRef = useRef<HTMLDivElement | null>(null);
  const pendingDragRef = useRef<PendingDrag | null>(null);
  const dropTargetRef = useRef<DropTarget | null>(null);
  const suppressClickRef = useRef(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  dropTargetRef.current = dropTarget;

  const collapsedSet = useMemo(() => new Set(collapsedFolders), [collapsedFolders]);
  const allFoldersCollapsed =
    folders.length > 0 && folders.every((f) => collapsedSet.has(f.folder_id));
  const trimmedQuery = searchQuery.trim();

  const foldersById = useMemo(() => {
    const map = new Map<string, Folder>();
    for (const f of folders) map.set(f.folder_id, f);
    return map;
  }, [folders]);

  const notesByFolder = useMemo(() => {
    const map = new Map<string, NoteSummary[]>();
    for (const n of notes) {
      const fid = n.folder_id || '';
      if (!map.has(fid)) map.set(fid, []);
      map.get(fid)!.push(n);
    }
    for (const list of map.values()) {
      list.sort((a, b) => {
        const ap = a.pinned ? 1 : 0;
        const bp = b.pinned ? 1 : 0;
        if (ap !== bp) return bp - ap;
        return a.sort_order - b.sort_order;
      });
    }
    return map;
  }, [notes]);

  const childFoldersMap = useMemo(() => {
    const map = new Map<string, Folder[]>();
    for (const f of folders) {
      const pid = f.parent_id || '';
      if (!map.has(pid)) map.set(pid, []);
      map.get(pid)!.push(f);
    }
    return map;
  }, [folders]);

  // Keep fresh refs for window pointer listeners during drag
  const latestRef = useRef({
    foldersById,
    notesByFolder,
    childFoldersMap,
    collapsedSet,
    onToggleFolderCollapse,
    onReorderNote,
    onReorderFolder,
    onMoveFolderDirect,
  });
  latestRef.current = {
    foldersById,
    notesByFolder,
    childFoldersMap,
    collapsedSet,
    onToggleFolderCollapse,
    onReorderNote,
    onReorderFolder,
    onMoveFolderDirect,
  };

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      document.body.classList.remove('is-sidebar-dragging');
    };
  }, []);

  useEffect(() => {
    if (inlineEdit) {
      inlineCancelGuardRef.current = false;
      inlineCommittedRef.current = false;
      const id = window.setTimeout(() => {
        inlineInputRef.current?.focus();
        if (inlineEdit.kind === 'rename') {
          inlineInputRef.current?.select();
        }
      }, 0);
      return () => window.clearTimeout(id);
    }
  }, [inlineEdit?.kind, inlineEdit?.kind === 'create' ? inlineEdit.parentId : inlineEdit?.folderId]);

  useEffect(() => {
    if (activeTab === 'search') {
      const id = window.setTimeout(() => searchInputRef.current?.focus(), 0);
      return () => window.clearTimeout(id);
    }
  }, [activeTab, searchFocusSeq]);

  useEffect(() => {
    if (inlineNoteEdit) {
      noteCancelGuardRef.current = false;
      noteCommittedRef.current = false;
      const id = window.setTimeout(() => {
        inlineNoteInputRef.current?.focus();
        inlineNoteInputRef.current?.select();
      }, 0);
      return () => window.clearTimeout(id);
    }
  }, [inlineNoteEdit?.noteId]);

  useLayoutEffect(() => {
    if (!ctxMenu) return;
    const el = ctxMenuRef.current;
    const w = el ? el.offsetWidth : 204;
    const h = el ? el.offsetHeight : 220;
    const left = Math.max(8, Math.min(ctxMenu.x, window.innerWidth - w - 8));
    const top = Math.max(8, Math.min(ctxMenu.y, window.innerHeight - h - 8));
    setCtxPos({ left, top });
  }, [ctxMenu]);

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onDown = (e: MouseEvent) => {
      if (ctxMenuRef.current && !ctxMenuRef.current.contains(e.target as Node)) {
        setCtxMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setCtxMenu(null);
      }
    };
    const treeEl = treeRef.current;
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('blur', close);
    treeEl?.addEventListener('scroll', close, { passive: true });
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', close);
      treeEl?.removeEventListener('scroll', close);
    };
  }, [ctxMenu]);

  const startRenameNote = (note: NoteSummary) => {
    setCtxMenu(null);
    setInlineEdit(null);
    setInlineNoteEdit({ noteId: note.note_id, value: note.title || '' });
  };

  const cancelInlineNote = () => {
    noteCancelGuardRef.current = true;
    setInlineNoteEdit(null);
  };

  const commitInlineNote = () => {
    if (!inlineNoteEdit || noteCommittedRef.current) return;
    noteCommittedRef.current = true;
    const targetId = inlineNoteEdit.noteId;
    const cleaned = inlineNoteEdit.value.trim();
    setInlineNoteEdit(null);
    if (cleaned) {
      void onRenameNoteDirect(targetId, cleaned);
    }
  };

  const renderInlineNoteRow = (key: string) => {
    if (!inlineNoteEdit) return null;
    return (
      <div
        key={key}
        className="tree-folder-inline-row"
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <input
          ref={inlineNoteInputRef}
          type="text"
          className="tree-folder-inline-input"
          data-role="inline-note-rename-input"
          placeholder="输入笔记标题..."
          value={inlineNoteEdit.value}
          onChange={(e) =>
            setInlineNoteEdit((prev) => (prev ? { ...prev, value: e.target.value } : null))
          }
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitInlineNote();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              cancelInlineNote();
            }
            e.stopPropagation();
          }}
          onBlur={() => {
            if (noteCancelGuardRef.current) {
              noteCancelGuardRef.current = false;
              return;
            }
            commitInlineNote();
          }}
        />
        <button
          type="button"
          className="tree-folder-inline-btn is-ok"
          title="确认 (Enter)"
          onMouseDown={(e) => e.preventDefault()}
          onClick={commitInlineNote}
        >
          <Check size={13} />
        </button>
        <button
          type="button"
          className="tree-folder-inline-btn"
          title="取消 (Esc)"
          onMouseDown={(e) => {
            e.preventDefault();
            noteCancelGuardRef.current = true;
          }}
          onClick={cancelInlineNote}
        >
          <X size={13} />
        </button>
      </div>
    );
  };

  const isFolderSelfOrDescendant = (ancestorId: string, candidateId: string): boolean => {
    if (ancestorId === candidateId) return true;
    const byId = latestRef.current.foldersById;
    const seen = new Set<string>();
    let cur = candidateId;
    while (cur && !seen.has(cur)) {
      if (cur === ancestorId) return true;
      seen.add(cur);
      const row = byId.get(cur);
      cur = row ? row.parent_id || '' : '';
    }
    return false;
  };

  const resetDragState = () => {
    pendingDragRef.current = null;
    dropTargetRef.current = null;
    setDropTarget(null);
    setDragGhost(null);
    document.body.classList.remove('is-sidebar-dragging');
    if (dragCleanupRef.current) {
      const fn = dragCleanupRef.current;
      dragCleanupRef.current = null;
      fn();
    }
  };

  const beginPointerDrag = (e: React.PointerEvent, item: DragItem) => {
    if (activeTab !== 'files' || e.button !== 0 || inlineEdit || inlineNoteEdit) return;
    const targetEl = e.target as HTMLElement | null;
    if (targetEl?.closest('button, input, .folder-hover-actions, .tree-folder-inline-row')) return;

    dragCleanupRef.current?.();
    pendingDragRef.current = {
      ...item,
      startX: e.clientX,
      startY: e.clientY,
      started: false,
    } as PendingDrag;

    const onMove = (ev: PointerEvent) => {
      const pd = pendingDragRef.current;
      if (!pd) return;
      if (!pd.started) {
        if (Math.hypot(ev.clientX - pd.startX, ev.clientY - pd.startY) < 5) return;
        pd.started = true;
        document.body.classList.add('is-sidebar-dragging');
      }

      const isNested = pd.kind === 'note' ? pd.folderId !== '' : pd.parentId !== '';
      setDragGhost({
        kind: pd.kind,
        id: pd.id,
        label: pd.label,
        x: ev.clientX,
        y: ev.clientY,
        isNested,
      });

      // Gentle auto-scroll near top/bottom of tree
      const treeEl = treeRef.current;
      if (treeEl) {
        const tr = treeEl.getBoundingClientRect();
        if (ev.clientY < tr.top + 32) treeEl.scrollTop -= 8;
        else if (ev.clientY > tr.bottom - 32) treeEl.scrollTop += 8;
      }

      const hit = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('[data-drop-kind]') as HTMLElement | null;
      if (!hit) {
        dropTargetRef.current = null;
        setDropTarget(null);
        return;
      }

      const dropKind = hit.dataset.dropKind;
      const rect = hit.getBoundingClientRect();
      const relY = rect.height > 0 ? (ev.clientY - rect.top) / rect.height : 0.5;
      let nextTarget: DropTarget | null = null;

      if (pd.kind === 'note') {
        if (dropKind === 'note') {
          const nid = hit.dataset.noteId || '';
          const fid = hit.dataset.folderId || '';
          if (nid && nid !== pd.id) {
            nextTarget = { type: 'note', noteId: nid, folderId: fid, pos: relY < 0.5 ? 'before' : 'after' };
          }
        } else if (dropKind === 'folder') {
          const fid = hit.dataset.folderId || '';
          if (fid) nextTarget = { type: 'folder-into', folderId: fid };
        } else if (dropKind === 'root' && pd.folderId !== '') {
          nextTarget = { type: 'root' };
        }
      } else if (pd.kind === 'folder') {
        if (dropKind === 'folder') {
          const fid = hit.dataset.folderId || '';
          const pid = hit.dataset.parentId || '';
          if (fid && !isFolderSelfOrDescendant(pd.id, fid)) {
            if (relY < 0.28) {
              nextTarget = { type: 'folder-order', folderId: fid, parentId: pid, pos: 'before' };
            } else if (relY > 0.72) {
              nextTarget = { type: 'folder-order', folderId: fid, parentId: pid, pos: 'after' };
            } else {
              nextTarget = { type: 'folder-into', folderId: fid };
            }
          }
        } else if (dropKind === 'root' && pd.parentId !== '') {
          nextTarget = { type: 'root' };
        }
      }

      dropTargetRef.current = nextTarget;
      setDropTarget(nextTarget);
    };

    const onUp = () => {
      const pd = pendingDragRef.current;
      const dt = dropTargetRef.current;
      const didDrag = Boolean(pd?.started);
      const {
        notesByFolder: nMap,
        childFoldersMap: fMap,
        collapsedSet: cSet,
        onToggleFolderCollapse: toggleCol,
        onReorderNote: reorderNoteFn,
        onReorderFolder: reorderFolderFn,
        onMoveFolderDirect: moveFolderFn,
      } = latestRef.current;

      resetDragState();

      if (!didDrag || !pd) return;
      suppressClickRef.current = true;
      window.setTimeout(() => {
        suppressClickRef.current = false;
      }, 0);

      if (!dt) return;

      if (pd.kind === 'note') {
        if (dt.type === 'note') {
          const siblings = (nMap.get(dt.folderId) || []).map((x) => x.note_id);
          const idx = siblings.indexOf(dt.noteId);
          const beforeId = dt.pos === 'before' ? dt.noteId : siblings[idx + 1] || null;
          reorderNoteFn(pd.id, dt.folderId, beforeId);
        } else if (dt.type === 'folder-into') {
          if (cSet.has(dt.folderId)) toggleCol(dt.folderId);
          if (pd.folderId !== dt.folderId) {
            reorderNoteFn(pd.id, dt.folderId, null);
          }
        } else if (dt.type === 'root' && pd.folderId !== '') {
          reorderNoteFn(pd.id, '', null);
        }
      } else if (pd.kind === 'folder') {
        if (dt.type === 'folder-order') {
          const siblings = (fMap.get(dt.parentId) || []).map((x) => x.folder_id);
          const idx = siblings.indexOf(dt.folderId);
          const beforeId = dt.pos === 'before' ? dt.folderId : siblings[idx + 1] || null;
          reorderFolderFn(pd.id, dt.parentId, beforeId);
        } else if (dt.type === 'folder-into') {
          if (cSet.has(dt.folderId)) toggleCol(dt.folderId);
          moveFolderFn(pd.id, dt.folderId);
        } else if (dt.type === 'root' && pd.parentId !== '') {
          moveFolderFn(pd.id, '');
        }
      }
    };

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        resetDragState();
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    window.addEventListener('keydown', onKeyDown);
    dragCleanupRef.current = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
      window.removeEventListener('keydown', onKeyDown);
    };
  };

  const startCreateFolder = (parentId: string) => {
    if (parentId && collapsedSet.has(parentId)) {
      onToggleFolderCollapse(parentId);
    }
    setInlineEdit({ kind: 'create', parentId, value: '' });
  };

  const startRenameFolder = (folder: Folder) => {
    setInlineEdit({ kind: 'rename', folderId: folder.folder_id, value: folder.name });
  };

  const cancelInlineFolder = () => {
    inlineCancelGuardRef.current = true;
    setInlineEdit(null);
  };

  const commitInlineFolder = () => {
    if (!inlineEdit || inlineCancelGuardRef.current || inlineCommittedRef.current) return;
    inlineCommittedRef.current = true;
    const clean = inlineEdit.value.trim();
    const current = inlineEdit;
    setInlineEdit(null);
    if (!clean) return;
    if (current.kind === 'create') {
      void onCreateFolderDirect(current.parentId, clean);
    } else {
      const target = folders.find((f) => f.folder_id === current.folderId);
      if (target && clean !== target.name) {
        void onRenameFolderDirect(current.folderId, clean);
      }
    }
  };

  const renderInlineFolderRow = (key: string) => {
    if (!inlineEdit) return null;
    const isCreate = inlineEdit.kind === 'create';
    return (
      <div
        key={key}
        className="tree-folder-inline-row"
        onClick={(e) => e.stopPropagation()}
      >
        <input
          ref={inlineInputRef}
          type="text"
          className="tree-folder-inline-input"
          placeholder={isCreate ? '输入分组名称...' : '输入新名称...'}
          value={inlineEdit.value}
          onChange={(e) =>
            setInlineEdit((prev) => (prev ? { ...prev, value: e.target.value } : null))
          }
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitInlineFolder();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              cancelInlineFolder();
            }
            e.stopPropagation();
          }}
          onBlur={() => {
            if (inlineCancelGuardRef.current) {
              inlineCancelGuardRef.current = false;
              return;
            }
            commitInlineFolder();
          }}
        />
        <button
          type="button"
          className="tree-folder-inline-btn is-ok"
          title="确认 (Enter)"
          onMouseDown={(e) => e.preventDefault()}
          onClick={commitInlineFolder}
        >
          <Check size={13} />
        </button>
        <button
          type="button"
          className="tree-folder-inline-btn"
          title="取消 (Esc)"
          onMouseDown={(e) => {
            e.preventDefault();
            inlineCancelGuardRef.current = true;
          }}
          onClick={cancelInlineFolder}
        >
          <X size={13} />
        </button>
      </div>
    );
  };

  const renderTreeNoteRow = (note: NoteSummary, isRoot = false) => {
    if (inlineNoteEdit?.noteId === note.note_id) {
      return renderInlineNoteRow(`rename-note-${note.note_id}`);
    }
    const isActive = note.note_id === activeNoteId;
    const isDraggingThis = dragGhost?.kind === 'note' && dragGhost.id === note.note_id;
    const isBefore = dropTarget?.type === 'note' && dropTarget.noteId === note.note_id && dropTarget.pos === 'before';
    const isAfter = dropTarget?.type === 'note' && dropTarget.noteId === note.note_id && dropTarget.pos === 'after';
    const label = note.title || '未命名笔记';
    const tooltip = note.remark ? `${label}\n📌 ${note.remark}` : label;

    return (
      <div
        key={note.note_id}
        data-drop-kind="note"
        data-note-id={note.note_id}
        data-folder-id={note.folder_id || ''}
        title={tooltip}
        className={`tree-note is-compact${isRoot ? ' is-root-note' : ''}${isActive ? ' active' : ''}${isDraggingThis ? ' is-dragging' : ''}${isBefore ? ' drop-before' : ''}${isAfter ? ' drop-after' : ''}`}
        onPointerDown={(e) =>
          beginPointerDrag(e, {
            kind: 'note',
            id: note.note_id,
            folderId: note.folder_id || '',
            label,
          })
        }
        onClick={() => {
          if (suppressClickRef.current) return;
          onSelectNote(note.note_id);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setCtxPos({ left: e.clientX, top: e.clientY });
          setCtxMenu({ kind: 'note', x: e.clientX, y: e.clientY, note });
        }}
      >
        <span className="tree-note-title">{label}</span>
        {(note.important || note.pinned || note.image_count > 0) && (
          <span className="tree-note-meta">
            {note.pinned && (
              <span title="已置顶">
                <Pin size={10} className="note-pin-ico" fill="currentColor" />
              </span>
            )}
            {note.important && <Star size={11} className="note-star" fill="currentColor" />}
            {note.image_count > 0 && (
              <span className="tree-note-img-count" title={`${note.image_count} 张图片/绘图`}>
                <ImageIcon size={10} />
                {note.image_count}
              </span>
            )}
          </span>
        )}
      </div>
    );
  };

  const renderFlatNoteRow = (
    note: NoteSummary,
    opts: { showFolder?: boolean; highlight?: string; isTrash?: boolean; compactStarred?: boolean } = {}
  ) => {
    const isActive = !opts.isTrash && note.note_id === activeNoteId;
    const titleText = note.title || '未命名笔记';
    const highlight = opts.highlight || '';

    if (!opts.isTrash && inlineNoteEdit?.noteId === note.note_id) {
      return renderInlineNoteRow(`rename-flat-${note.note_id}`);
    }

    if (opts.compactStarred) {
      const fullTooltip = note.folder ? `${note.folder} / ${titleText}` : titleText;
      return (
        <div
          key={note.note_id}
          data-note-id={note.note_id}
          className={`tree-note is-compact is-starred-row${isActive ? ' active' : ''}`}
          title={fullTooltip}
          onClick={() => onSelectNote(note.note_id)}
          onContextMenu={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setCtxPos({ left: e.clientX, top: e.clientY });
            setCtxMenu({ kind: 'note', x: e.clientX, y: e.clientY, note });
          }}
        >
          {note.pinned && (
            <span title="已置顶" className="starred-pin-wrap">
              <Pin size={10} className="note-pin-ico" fill="currentColor" />
            </span>
          )}
          <span className="tree-note-title">{titleText}</span>
          {(note.folder || note.image_count > 0) && (
            <span className="tree-note-meta is-starred-meta">
              {note.folder && (
                <span className="tree-note-folder-inline">{note.folder}</span>
              )}
              {note.image_count > 0 && (
                <span className="tree-note-img-count" title={`${note.image_count} 张图片/绘图`}>
                  <ImageIcon size={10} />
                  {note.image_count}
                </span>
              )}
            </span>
          )}
        </div>
      );
    }

    return (
      <div
        key={note.note_id}
        data-note-id={note.note_id}
        className={`tree-note is-card${isActive ? ' active' : ''}`}
        onClick={() => {
          if (!opts.isTrash) onSelectNote(note.note_id);
        }}
        onContextMenu={(e) => {
          if (opts.isTrash) return;
          e.preventDefault();
          e.stopPropagation();
          setCtxPos({ left: e.clientX, top: e.clientY });
          setCtxMenu({ kind: 'note', x: e.clientX, y: e.clientY, note });
        }}
      >
        <div className="tree-note-top">
          {note.pinned && <Pin size={11} className="note-pin-ico" fill="currentColor" />}
          {note.important && <Star size={12} className="note-star" fill="currentColor" />}
          <span className="tree-note-title">{highlight ? renderHighlighted(titleText, highlight) : titleText}</span>
          {note.image_count > 0 && (
            <span className="tree-note-img-count" title={`${note.image_count} 张图片/绘图`}>
              <ImageIcon size={11} />
              {note.image_count}
            </span>
          )}
        </div>
        <div className="tree-note-sub">
          {note.remark ? (
            <span className="note-remark-preview">
              📌 {highlight ? renderHighlighted(note.remark, highlight) : note.remark}
            </span>
          ) : (
            <span className="note-snippet-preview">
              {note.snippet
                ? highlight
                  ? renderHighlighted(note.snippet, highlight)
                  : note.snippet
                : note.image_count > 0
                  ? '图片 / 绘图笔记'
                  : '空白笔记'}
            </span>
          )}
        </div>
        {opts.showFolder && note.folder && (
          <div className="tree-note-folder-tag">
            <FolderIcon size={11} />
            <span>{highlight ? renderHighlighted(note.folder, highlight) : note.folder}</span>
          </div>
        )}
        {opts.isTrash && (
          <div className="trash-row-actions">
            <button
              type="button"
              className="mini-btn"
              onClick={(e) => {
                e.stopPropagation();
                onRestoreNote(note.note_id);
              }}
            >
              <RotateCcw size={12} />
              还原
            </button>
            <button
              type="button"
              className="mini-btn is-danger"
              data-role="trash-delete-now-btn"
              title="直接彻底删除（不再二次确认）"
              onClick={(e) => {
                e.stopPropagation();
                onPermanentDeleteNote(note.note_id);
              }}
            >
              <Trash2 size={12} />
              删除
            </button>
            {note.deleted_at && (() => {
              const msLeft = new Date(note.deleted_at).getTime() + 7 * 86400_000 - Date.now();
              const daysLeft = Math.max(0, Math.ceil(msLeft / 86400_000));
              return (
                <span className="trash-days-left" title="超过 7 天后系统自动彻底清理">
                  {daysLeft > 0 ? `${daysLeft}天后清理` : '即将清理'}
                </span>
              );
            })()}
          </div>
        )}
      </div>
    );
  };

  const getFolderTotalNotes = (folderId: string): number => {
    let total = (notesByFolder.get(folderId) || []).length;
    for (const child of childFoldersMap.get(folderId) || []) {
      total += getFolderTotalNotes(child.folder_id);
    }
    return total;
  };

  const renderFolder = (folder: Folder): React.ReactNode => {
    const isCollapsed = collapsedSet.has(folder.folder_id);
    const childFolders = childFoldersMap.get(folder.folder_id) || [];
    const childNotes = notesByFolder.get(folder.folder_id) || [];
    const totalNotes = isCollapsed ? getFolderTotalNotes(folder.folder_id) : 0;
    const isDraggingThis = dragGhost?.kind === 'folder' && dragGhost.id === folder.folder_id;
    const isDropInto = dropTarget?.type === 'folder-into' && dropTarget.folderId === folder.folder_id;
    const isBefore =
      dropTarget?.type === 'folder-order' &&
      dropTarget.folderId === folder.folder_id &&
      dropTarget.pos === 'before';
    const isAfter =
      dropTarget?.type === 'folder-order' &&
      dropTarget.folderId === folder.folder_id &&
      dropTarget.pos === 'after';
    const isRenamingThis =
      inlineEdit?.kind === 'rename' && inlineEdit.folderId === folder.folder_id;
    const isCreatingChildHere =
      inlineEdit?.kind === 'create' && inlineEdit.parentId === folder.folder_id;

    return (
      <div key={folder.folder_id} className="tree-folder-block">
        {isRenamingThis ? (
          renderInlineFolderRow(`rename-${folder.folder_id}`)
        ) : (
          <div
            data-drop-kind="folder"
            data-folder-id={folder.folder_id}
            data-parent-id={folder.parent_id || ''}
            className={`tree-folder-head${isDraggingThis ? ' is-dragging' : ''}${isDropInto ? ' is-drop-target' : ''}${isBefore ? ' drop-before' : ''}${isAfter ? ' drop-after' : ''}`}
            title={folder.name}
            onPointerDown={(e) =>
              beginPointerDrag(e, {
                kind: 'folder',
                id: folder.folder_id,
                parentId: folder.parent_id || '',
                label: folder.name,
              })
            }
            onClick={() => {
              if (suppressClickRef.current) return;
              onToggleFolderCollapse(folder.folder_id);
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setCtxPos({ left: e.clientX, top: e.clientY });
              setCtxMenu({ kind: 'folder', x: e.clientX, y: e.clientY, folder });
            }}
          >
            <span className="folder-chevron">
              {isCollapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
            </span>
            <span className="folder-name">{folder.name}</span>

            {isCollapsed && totalNotes > 0 && (
              <span
                className="folder-count"
                data-role="folder-collapsed-count"
                title={`包含 ${totalNotes} 篇笔记`}
              >
                {totalNotes}
              </span>
            )}

            <span className="folder-hover-actions" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                title="在此分组下新建笔记"
                onClick={() => {
                  if (collapsedSet.has(folder.folder_id)) {
                    onToggleFolderCollapse(folder.folder_id);
                  }
                  onCreateNote(folder.folder_id);
                }}
              >
                <FilePlus2 size={13} />
              </button>
              <button
                type="button"
                data-role="folder-more-btn"
                title="更多操作（右键分组也可打开）"
                onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setCtxPos({ left: r.left, top: r.bottom + 4 });
                  setCtxMenu({ kind: 'folder', x: r.left, y: r.bottom + 4, folder });
                }}
              >
                <MoreHorizontal size={14} />
              </button>
            </span>
          </div>
        )}

        {(!isCollapsed || isCreatingChildHere) && (
          <div className="tree-folder-children">
            {isCreatingChildHere && renderInlineFolderRow(`create-${folder.folder_id}`)}
            {childFolders.map((cf) => renderFolder(cf))}
            {childNotes.map((cn) => renderTreeNoteRow(cn, false))}
          </div>
        )}
      </div>
    );
  };

  const rootFolders = childFoldersMap.get('') || [];
  const rootNotes = notesByFolder.get('') || [];

  return (
    <aside className="sidebar" style={width > 0 ? { width: `${width}px` } : undefined}>
      {/* Row 1 (36px desktop / 52px mobile): Obsidian-style left-aligned 3 views + right collapse */}
      <div className="sidebar-tabs">
        <div className="sb-tab-strip" role="tablist" aria-label="侧栏视图">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'files'}
            data-tab="files"
            className={`sb-tab-btn${activeTab === 'files' ? ' active' : ''}`}
            title="目录"
            onClick={() => onTabChange('files')}
          >
            <FolderTree size={16} />
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'search'}
            data-tab="search"
            className={`sb-tab-btn${activeTab === 'search' ? ' active' : ''}`}
            title={`搜索 (${modShiftCombo('F')})`}
            onClick={() => {
              if (activeTab === 'search') {
                searchInputRef.current?.focus();
              } else {
                onTabChange('search');
              }
            }}
          >
            <Search size={16} />
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'starred'}
            data-tab="starred"
            className={`sb-tab-btn${activeTab === 'starred' ? ' active' : ''}`}
            title="重点笔记"
            onClick={() => onTabChange('starred')}
          >
            <Star size={16} />
          </button>
        </div>

        <button
          type="button"
          className="sb-tab-btn sb-collapse-btn"
          data-role="sidebar-collapse-btn"
          title="折叠侧边栏"
          onClick={onToggleSidebar}
        >
          <PanelLeft size={16} />
        </button>
      </div>

      {/* Row 2 (exact 40px desktop / 52px mobile across all 4 tabs, aligned with EditorToolbar) */}
      {activeTab === 'files' && (
        <div className="sidebar-actions-bar">
          <button
            type="button"
            className="sb-action-btn"
            title={`新建笔记 (${modCombo('N')})`}
            onClick={() => onCreateNote('')}
          >
            <SquarePen size={16} />
          </button>
          <button
            type="button"
            className="sb-action-btn"
            data-role="sidebar-new-brush-btn"
            title="新建画板笔记"
            onClick={() => onCreateBrushNote('')}
          >
            <CanvasIcon size={16} />
          </button>
          <button
            type="button"
            className="sb-action-btn"
            title="新建分组"
            onClick={() => startCreateFolder('')}
          >
            <FolderPlus size={16} />
          </button>
          <button
            type="button"
            className="sb-action-btn"
            title={`打开本地 .md / .excalidraw (${modCombo('O')}，支持直接拖入窗口)`}
            onClick={onOpenMdFile}
          >
            <FileUp size={16} />
          </button>
          <button
            type="button"
            className="sb-action-btn"
            title={allFoldersCollapsed ? '全部展开分组' : '全部折叠分组'}
            disabled={folders.length === 0}
            onClick={onToggleCollapseAll}
          >
            {allFoldersCollapsed ? <ChevronsUpDown size={16} /> : <ChevronsDownUp size={16} />}
          </button>
        </div>
      )}

      {activeTab === 'search' && (
        <div className="sidebar-search-bar">
          <div className="sidebar-search-input-wrap">
            <Search size={14} className="search-ico" />
            <input
              ref={searchInputRef}
              type="text"
              placeholder="搜标题 / 正文 / 备注 / 分组..."
              value={searchQuery}
              onChange={(e) => onSearchChange(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  if (searchQuery) {
                    onSearchChange('');
                  } else {
                    onTabChange('files');
                  }
                }
              }}
            />
            {searchQuery && (
              <button
                type="button"
                className="search-clear"
                title="清空搜索词"
                onClick={() => {
                  onSearchChange('');
                  searchInputRef.current?.focus();
                }}
              >
                <X size={13} />
              </button>
            )}
          </div>
        </div>
      )}

      {activeTab === 'starred' && (
        <div className="sidebar-view-bar">
          <span className="sb-view-title">
            <Star size={14} className="note-star" fill="currentColor" />
            <span>重点笔记</span>
          </span>
          <span className="sb-view-count">{notes.length} 篇</span>
        </div>
      )}

      {activeTab === 'trash' && (
        <div className="sidebar-view-bar">
          <span className="sb-view-title">
            <Recycle size={14} />
            <span>回收站</span>
            <span className="sb-view-count">
              {notes.length > 0 ? `${notes.length} · 7天清理` : '7天清理'}
            </span>
          </span>
          {notes.length > 0 && (
            <button
              type="button"
              className="mini-btn is-danger"
              data-role="empty-trash-btn"
              title="一键清空回收站（直接删除不再二次确认）"
              onClick={onEmptyTrash}
            >
              <Trash2 size={12} />
              清空
            </button>
          )}
        </div>
      )}

      {/* Sidebar Body: 4 independent deterministic views */}
      <div
        ref={treeRef}
        className="sidebar-tree"
        onContextMenu={(e) => {
          if (activeTab !== 'files') return;
          e.preventDefault();
          setCtxPos({ left: e.clientX, top: e.clientY });
          setCtxMenu({ kind: 'blank', x: e.clientX, y: e.clientY });
        }}
      >
        {activeTab === 'files' && (
          <>
            {inlineEdit?.kind === 'create' &&
              inlineEdit.parentId === '' &&
              renderInlineFolderRow('create-root')}
            {rootFolders.map((f) => renderFolder(f))}
            {rootNotes.length > 0 && (
              <div className="root-notes-section">
                {rootNotes.map((n) => renderTreeNoteRow(n, true))}
              </div>
            )}
            {dragGhost && dragGhost.isNested && (
              <div
                data-drop-kind="root"
                className={`root-drop-zone${dropTarget?.type === 'root' ? ' active' : ''}`}
              >
                松开移回顶层 / 未分组
              </div>
            )}
            {rootFolders.length === 0 &&
              rootNotes.length === 0 &&
              !(inlineEdit?.kind === 'create' && inlineEdit.parentId === '') && (
                <div className="tree-empty-box">
                  <FolderTree size={24} className="tree-empty-ico" />
                  <div className="tree-empty-title">还没有笔记</div>
                  <div className="tree-empty-sub">{renderEmphasisText('点击上方「新建笔记」开始记录')}</div>
                </div>
              )}
          </>
        )}

        {activeTab === 'search' && (
          <>
            {!trimmedQuery ? (
              <div className="tree-empty-box">
                <Search size={24} className="tree-empty-ico" />
                <div className="tree-empty-title">输入关键词搜索全部笔记</div>
                <div className="tree-empty-sub">支持匹配标题、正文、备注与分组（共 {notes.length} 篇）</div>
              </div>
            ) : notes.length === 0 ? (
              <div className="tree-empty-box">
                <Search size={24} className="tree-empty-ico" />
                <div className="tree-empty-title">未找到匹配的笔记</div>
                <div className="tree-empty-sub">{renderEmphasisText(`没有包含「${trimmedQuery}」的内容`)}</div>
              </div>
            ) : (
              <>
                <div className="search-result-meta">找到 {notes.length} 篇匹配笔记</div>
                {notes.map((n) => renderFlatNoteRow(n, { showFolder: true, highlight: trimmedQuery }))}
              </>
            )}
          </>
        )}

        {activeTab === 'starred' && (
          <>
            {notes.length === 0 ? (
              <div className="tree-empty-box">
                <Star size={24} className="tree-empty-ico" />
                <div className="tree-empty-title">暂无重点笔记</div>
                <div className="tree-empty-sub">{renderEmphasisText('在笔记右上角点亮「★」即可加入重点列表')}</div>
              </div>
            ) : (
              notes.map((n) => renderFlatNoteRow(n, { compactStarred: true }))
            )}
          </>
        )}

        {activeTab === 'trash' && (
          <>
            {notes.length === 0 ? (
              <div className="tree-empty-box">
                <Recycle size={24} className="tree-empty-ico" />
                <div className="tree-empty-title">回收站为空</div>
                <div className="tree-empty-sub">删除的笔记暂存在这里，7 天后自动彻底清理</div>
              </div>
            ) : (
              notes.map((n) => renderFlatNoteRow(n, { showFolder: true, isTrash: true }))
            )}
          </>
        )}
      </div>

      <div className="sidebar-foot">
        <button
          ref={vaultBtnRef}
          type="button"
          className="vault-switcher-btn"
          data-role="vault-switcher-btn"
          title={storageInfo?.dataDir || '切换笔记本'}
          onClick={() => {
            setSyncPopoverOpen(false);
            setVaultMenuOpen((v) => !v);
          }}
        >
          <ChevronsUpDown size={13} className="vault-switcher-ico" />
          <span className="vault-switcher-name">
            {(() => {
              const p = String(storageInfo?.dataDir || '').replace(/[\\/]+$/, '');
              if (!p) return '笔记库';
              const parts = p.split(/[\\/]/);
              return parts[parts.length - 1] || p;
            })()}
          </span>
        </button>
        <div className="sidebar-foot-actions">
          <button
            ref={syncBtnRef}
            type="button"
            className={`sb-foot-btn${syncPopoverOpen ? ' active' : ''}`}
            data-role="open-sync-btn"
            title={
              syncStatus?.syncing
                ? '正在云同步...'
                : syncStatus?.lastError
                  ? `云同步异常：${syncStatus.lastError}`
                  : syncStatus?.enabled
                    ? `云端已连接${typeof syncStatus.latencyMs === 'number' ? ` · ${syncStatus.latencyMs} ms` : ''}`
                    : '云同步未开启'
            }
            onClick={() => {
              setVaultMenuOpen(false);
              setSyncPopoverOpen((v) => !v);
            }}
          >
            <Cloud size={14} className={syncStatus?.syncing || syncBusy ? 'sync-pulse' : ''} />
            {syncStatus?.enabled && (
              <span
                className={`sb-sync-dot${syncStatus.lastError ? ' is-err' : syncStatus.syncing || syncBusy ? ' is-busy' : ' is-ok'}`}
              />
            )}
          </button>
          <button
            type="button"
            className={`sb-foot-btn${activeTab === 'trash' ? ' active' : ''}`}
            data-tab="trash"
            data-role="sidebar-trash-btn"
            title={trashCount > 0 ? `回收站 (${trashCount})` : '回收站'}
            onClick={() => onTabChange(activeTab === 'trash' ? 'files' : 'trash')}
          >
            <Recycle size={15} />
            {trashCount > 0 && <span className="sb-foot-badge">{trashCount}</span>}
          </button>
          <button
            type="button"
            className="sb-foot-btn"
            data-role="open-settings-btn"
            title={`设置 (${modCombo(',')})`}
            onClick={() => onOpenSettings('appearance')}
          >
            <Settings size={14} />
          </button>
        </div>

        {vaultMenuOpen && (() => {
          const curDir = storageInfo?.dataDir || '';
          const recents = storageInfo?.recentDirs || [];
          const folderLabel = (p: string) => {
            const parts = String(p || '').replace(/[\\/]+$/, '').split(/[\\/]/);
            return parts[parts.length - 1] || p;
          };
          return (
            <div ref={vaultMenuRef} className="vault-switcher-menu" data-role="vault-switcher-menu">
              {recents.length > 0 ? (
                recents.map((item) => (
                  <button
                    key={item.path}
                    type="button"
                    className={`vault-sw-item${item.isCurrent ? ' is-active' : ''}`}
                    disabled={!item.exists && !item.isCurrent}
                    onClick={() => {
                      setVaultMenuOpen(false);
                      if (!item.isCurrent) onSwitchVault?.(item.path);
                    }}
                  >
                    <span className="vault-sw-check">
                      {item.isCurrent && <Check size={13} />}
                    </span>
                    <span className="vault-sw-label" title={item.path}>
                      {folderLabel(item.path)}
                    </span>
                  </button>
                ))
              ) : (
                <button
                  type="button"
                  className="vault-sw-item is-active"
                  onClick={() => setVaultMenuOpen(false)}
                >
                  <span className="vault-sw-check"><Check size={13} /></span>
                  <span className="vault-sw-label">{folderLabel(curDir) || '笔记库'}</span>
                </button>
              )}

              {blogConfig?.configured && (
                <button
                  type="button"
                  className="vault-sw-item"
                  data-role="switch-to-blog-btn"
                  onClick={() => {
                    setVaultMenuOpen(false);
                    onEnterBlogMode?.();
                  }}
                >
                  <span className="vault-sw-check" />
                  <Globe size={13} className="vault-sw-globe" />
                  <span className="vault-sw-label">{blogConfig.siteName || '我的博客'}</span>
                  <span className="vault-sw-tag">博客</span>
                </button>
              )}

              <div className="vault-sw-sep" />

              {newVaultOpen ? (
                <form
                  className="vault-sw-new-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const nm = newVaultName.trim();
                    if (!nm) return;
                    setVaultMenuOpen(false);
                    setNewVaultOpen(false);
                    setNewVaultName('');
                    void onCreateVault?.(nm);
                  }}
                >
                  <input
                    autoFocus
                    type="text"
                    className="text-input vault-sw-new-input"
                    placeholder="例如：学做菜"
                    value={newVaultName}
                    onChange={(e) => setNewVaultName(e.target.value)}
                  />
                  <button type="submit" className="btn-primary vault-sw-new-ok">创建</button>
                </form>
              ) : (
                <button
                  type="button"
                  className="vault-sw-item"
                  data-role="new-vault-btn"
                  onClick={() => setNewVaultOpen(true)}
                >
                  <span className="vault-sw-check"><Plus size={13} /></span>
                  <span className="vault-sw-label">新建笔记本…</span>
                </button>
              )}
              <button
                type="button"
                className="vault-sw-item"
                onClick={() => {
                  setVaultMenuOpen(false);
                  onOpenSettings('storage');
                }}
              >
                <span className="vault-sw-check" />
                <span className="vault-sw-label">管理储存库…</span>
              </button>
            </div>
          );
        })()}

        {syncPopoverOpen && (() => {
          const enabled = Boolean(syncStatus?.enabled);
          const busy = Boolean(syncStatus?.syncing || syncBusy);
          const hasErr = Boolean(syncStatus?.lastError);
          const ms = typeof syncStatus?.latencyMs === 'number' ? syncStatus.latencyMs : null;
          const msTone = ms === null ? '' : ms < 200 ? 'is-fast' : ms < 600 ? 'is-mid' : 'is-slow';
          const lastTimeExact = syncStatus?.lastSyncAt
            ? new Date(syncStatus.lastSyncAt).toLocaleString('zh-CN', { hour12: false })
            : '';
          const lastTime = (() => {
            if (!syncStatus?.lastSyncAt) return '尚未同步';
            const diffSec = Math.max(0, Math.floor((nowTick - new Date(syncStatus.lastSyncAt).getTime()) / 1000));
            if (diffSec < 5) return '刚刚';
            if (diffSec < 60) return `${diffSec} 秒前`;
            const diffMin = Math.floor(diffSec / 60);
            if (diffMin < 60) return `${diffMin} 分钟前`;
            const diffHr = Math.floor(diffMin / 60);
            if (diffHr < 24) return `${diffHr} 小时前`;
            return `${Math.floor(diffHr / 24)} 天前`;
          })();
          const host = (() => {
            if (!syncStatus?.serverUrl) return '未配置';
            try {
              return new URL(syncStatus.serverUrl).host;
            } catch {
              return syncStatus.serverUrl;
            }
          })();
          const handleSyncNow = async () => {
            if (busy || !enabled) return;
            setSyncBusy(true);
            try {
              const st = await api.runSyncNow();
              onSyncStatusChange?.(st);
            } catch {
              // ignore
            } finally {
              setSyncBusy(false);
            }
          };
          return (
            <div ref={syncPopoverRef} className="sb-sync-popover" data-role="sync-popover">
              <div className="sb-sync-pop-head">
                <span className="sb-sync-pop-status">
                  <span
                    className={`footer-sync-dot${hasErr ? ' is-err' : busy ? ' is-busy' : enabled ? ' is-ok' : ''}`}
                  />
                  <span>
                    {busy ? '正在同步...' : hasErr ? '同步异常' : enabled ? '云端已同步' : '云同步未开启'}
                  </span>
                </span>
                {ms !== null && enabled && !hasErr && (
                  <span className={`sb-sync-pop-ms ${msTone}`}>{ms} ms</span>
                )}
              </div>

              <div className="sb-sync-pop-rows">
                <div className="sb-sync-pop-row">
                  <span>服务器</span>
                  <span className="sb-sync-pop-val" title={syncStatus?.serverUrl || ''}>{host}</span>
                </div>
                <div className="sb-sync-pop-row">
                  <span>已同步文件</span>
                  <span className="sb-sync-pop-val">{syncStatus?.fileCount ?? 0} 个</span>
                </div>
                <div className="sb-sync-pop-row">
                  <span>最近同步</span>
                  <span className="sb-sync-pop-val" title={lastTimeExact}>{lastTime}</span>
                </div>
              </div>

              {hasErr && (
                <div className="sb-sync-pop-err">{syncStatus?.lastError}</div>
              )}

              <div className="sb-sync-pop-actions">
                <button
                  type="button"
                  className="btn-primary sb-sync-pop-btn"
                  disabled={busy || !enabled}
                  onClick={() => void handleSyncNow()}
                >
                  <RefreshCw size={12} className={busy ? 'spin' : ''} />
                  <span>{busy ? '同步中' : '立即同步'}</span>
                </button>
                <button
                  type="button"
                  className="btn-secondary sb-sync-pop-btn"
                  onClick={() => {
                    setSyncPopoverOpen(false);
                    onOpenSettings('sync');
                  }}
                >
                  配置
                </button>
              </div>
            </div>
          );
        })()}
      </div>

      {ctxMenu && (
        <div
          ref={ctxMenuRef}
          className="sb-ctx-menu"
          role="menu"
          data-role="sidebar-ctx-menu"
          style={{ left: `${ctxPos.left}px`, top: `${ctxPos.top}px` }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          {ctxMenu.kind === 'folder' && (() => {
            const f = ctxMenu.folder;
            const isCollapsed = collapsedSet.has(f.folder_id);
            const ensureExpanded = () => {
              if (collapsedSet.has(f.folder_id)) onToggleFolderCollapse(f.folder_id);
            };
            return (
              <>
                <button
                  type="button"
                  role="menuitem"
                  className="sb-ctx-item"
                  data-ctx-action="folder-new-note"
                  onClick={() => {
                    setCtxMenu(null);
                    ensureExpanded();
                    onCreateNote(f.folder_id);
                  }}
                >
                  <FilePlus2 size={14} />
                  <span>新建笔记</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="sb-ctx-item"
                  data-ctx-action="folder-new-brush"
                  onClick={() => {
                    setCtxMenu(null);
                    ensureExpanded();
                    onCreateBrushNote(f.folder_id);
                  }}
                >
                  <CanvasIcon size={14} />
                  <span>新建画板笔记</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="sb-ctx-item"
                  data-ctx-action="folder-new-subfolder"
                  onClick={() => {
                    setCtxMenu(null);
                    startCreateFolder(f.folder_id);
                  }}
                >
                  <FolderPlus size={14} />
                  <span>新建子分组</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="sb-ctx-item"
                  data-ctx-action="folder-import-md"
                  onClick={() => {
                    setCtxMenu(null);
                    ensureExpanded();
                    onImportMdToFolder(f.folder_id);
                  }}
                >
                  <FileUp size={14} />
                  <span>导入 .md 到此分组</span>
                </button>
                <div className="sb-ctx-sep" />
                <button
                  type="button"
                  role="menuitem"
                  className="sb-ctx-item"
                  data-ctx-action="folder-toggle-collapse"
                  onClick={() => {
                    setCtxMenu(null);
                    onToggleFolderCollapse(f.folder_id);
                  }}
                >
                  {isCollapsed ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  <span>{isCollapsed ? '展开分组' : '折叠分组'}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="sb-ctx-item"
                  data-ctx-action="folder-rename"
                  onClick={() => {
                    setCtxMenu(null);
                    startRenameFolder(f);
                  }}
                >
                  <Pencil size={14} />
                  <span>重命名分组</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="sb-ctx-item"
                  data-ctx-action="folder-move"
                  onClick={() => {
                    setCtxMenu(null);
                    onMoveFolderPrompt(f);
                  }}
                >
                  <FolderInput size={14} />
                  <span>移动到其他分组…</span>
                </button>
                <div className="sb-ctx-sep" />
                <button
                  type="button"
                  role="menuitem"
                  className="sb-ctx-item is-danger"
                  data-ctx-action="folder-delete"
                  onClick={() => {
                    setCtxMenu(null);
                    onDeleteFolder(f);
                  }}
                >
                  <Trash2 size={14} />
                  <span>删除分组</span>
                </button>
              </>
            );
          })()}

          {ctxMenu.kind === 'note' && (() => {
            const n = ctxMenu.note;
            return (
              <>
                <button
                  type="button"
                  role="menuitem"
                  className="sb-ctx-item"
                  data-ctx-action="note-open"
                  onClick={() => {
                    setCtxMenu(null);
                    onSelectNote(n.note_id);
                  }}
                >
                  <FileText size={14} />
                  <span>打开笔记</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="sb-ctx-item"
                  data-ctx-action="note-rename"
                  onClick={() => startRenameNote(n)}
                >
                  <Pencil size={14} />
                  <span>重命名笔记</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="sb-ctx-item"
                  data-ctx-action="note-duplicate"
                  onClick={() => {
                    setCtxMenu(null);
                    onDuplicateNote(n.note_id);
                  }}
                >
                  <Copy size={14} />
                  <span>创建副本</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="sb-ctx-item"
                  data-ctx-action="note-toggle-pin"
                  onClick={() => {
                    setCtxMenu(null);
                    onToggleNotePinned(n.note_id);
                  }}
                >
                  <Pin size={14} fill={n.pinned ? 'currentColor' : 'none'} />
                  <span>{n.pinned ? '取消置顶' : '在当前分组置顶'}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="sb-ctx-item"
                  data-ctx-action="note-toggle-star"
                  onClick={() => {
                    setCtxMenu(null);
                    onToggleNoteImportant(n.note_id);
                  }}
                >
                  <Star size={14} fill={n.important ? 'currentColor' : 'none'} />
                  <span>{n.important ? '取消重点' : '设为重点'}</span>
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="sb-ctx-item"
                  data-ctx-action="note-move"
                  onClick={() => {
                    setCtxMenu(null);
                    onMoveNotePrompt(n);
                  }}
                >
                  <FolderInput size={14} />
                  <span>移动到分组…</span>
                </button>
                <div className="sb-ctx-sep" />
                <button
                  type="button"
                  role="menuitem"
                  className="sb-ctx-item is-danger"
                  data-ctx-action="note-delete"
                  onClick={() => {
                    setCtxMenu(null);
                    onDeleteNote(n.note_id);
                  }}
                >
                  <Trash2 size={14} />
                  <span>移入回收站</span>
                </button>
              </>
            );
          })()}

          {ctxMenu.kind === 'blank' && (
            <>
              <button
                type="button"
                role="menuitem"
                className="sb-ctx-item"
                data-ctx-action="root-new-note"
                onClick={() => {
                  setCtxMenu(null);
                  onCreateNote('');
                }}
              >
                <SquarePen size={14} />
                <span>新建笔记</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="sb-ctx-item"
                data-ctx-action="root-new-brush"
                onClick={() => {
                  setCtxMenu(null);
                  onCreateBrushNote('');
                }}
              >
                <CanvasIcon size={14} />
                <span>新建画板笔记</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="sb-ctx-item"
                data-ctx-action="root-new-folder"
                onClick={() => {
                  setCtxMenu(null);
                  startCreateFolder('');
                }}
              >
                <FolderPlus size={14} />
                <span>新建分组</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="sb-ctx-item"
                data-ctx-action="root-open-md"
                onClick={() => {
                  setCtxMenu(null);
                  onOpenMdFile();
                }}
              >
                <FileUp size={14} />
                <span>打开本地 .md 文档</span>
              </button>
              <div className="sb-ctx-sep" />
              <button
                type="button"
                role="menuitem"
                className="sb-ctx-item"
                data-ctx-action="root-toggle-collapse-all"
                disabled={folders.length === 0}
                onClick={() => {
                  setCtxMenu(null);
                  onToggleCollapseAll();
                }}
              >
                {allFoldersCollapsed ? <ChevronsUpDown size={14} /> : <ChevronsDownUp size={14} />}
                <span>{allFoldersCollapsed ? '全部展开分组' : '全部折叠分组'}</span>
              </button>
            </>
          )}
        </div>
      )}

      {dragGhost && (
        <div
          className="drag-ghost-pill"
          style={{ left: `${dragGhost.x + 12}px`, top: `${dragGhost.y + 10}px` }}
        >
          {dragGhost.kind === 'folder' && <FolderIcon size={12} />}
          <span>{dragGhost.label}</span>
        </div>
      )}
    </aside>
  );
};
