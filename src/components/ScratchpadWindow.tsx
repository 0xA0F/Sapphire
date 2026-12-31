import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Plus, X, Pin, FilePlus2, Maximize2 } from 'lucide-react';
import type { ScratchpadNote, ScratchpadState } from '../types';
import { api } from '../services/api';
import { getThemeDef, resolveThemeId } from '../services/themes';

function genId(): string {
  return `sp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function nowIso(): string {
  return new Date().toISOString();
}

function formatTimeNow(): string {
  const d = new Date();
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
}

function tabLabel(note: ScratchpadNote, index: number): string {
  const first = (note.content || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find(Boolean);
  if (!first) return `便签 ${index + 1}`;
  return first.length > 10 ? `${first.slice(0, 10)}…` : first;
}

export const ScratchpadWindow: React.FC = () => {
  const [notes, setNotes] = useState<ScratchpadNote[]>([
    { id: 'sp_init', content: '', updatedAt: nowIso() },
  ]);
  const [activeId, setActiveId] = useState('sp_init');
  const [pinned, setPinned] = useState(true);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [savedAt, setSavedAt] = useState('');
  const [toast, setToast] = useState<string | null>(null);
  const [promoting, setPromoting] = useState(false);
  const [fontSize, setFontSize] = useState<number>(() => {
    try {
      const v = Number(window.localStorage.getItem('sapphire_sp_font_size'));
      return Number.isFinite(v) && v >= 12 && v <= 22 ? v : 14;
    } catch {
      return 14;
    }
  });
  const [shortcutInfo, setShortcutInfo] = useState<{
    shortcut: string;
    label: string;
    registered: boolean;
    presets: { id: string; label: string }[];
  }>({
    shortcut: 'Alt+Shift+Space',
    label: '⌥⇧Space',
    registered: true,
    presets: [],
  });

  const notesRef = useRef<ScratchpadNote[]>(notes);
  const activeIdRef = useRef(activeId);
  const pinnedRef = useRef(pinned);
  const dirtyRef = useRef(false);
  const loadedRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  notesRef.current = notes;
  activeIdRef.current = activeId;
  pinnedRef.current = pinned;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 1800);
  }, []);

  const applyTheme = useCallback(async () => {
    try {
      const s = await api.getSettings();
      const tId = resolveThemeId(
        s.theme,
        window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
      );
      const tDef = getThemeDef(tId);
      document.documentElement.setAttribute('data-theme', tDef.polarity);
      document.documentElement.setAttribute('data-theme-id', tDef.id);
    } catch {
      // keep existing theme on transient failure
    }
  }, []);

  const hydrate = useCallback(async () => {
    try {
      const data: ScratchpadState = await api.getScratchpad();
      if (Array.isArray(data.notes) && data.notes.length > 0) {
        setNotes(data.notes);
        notesRef.current = data.notes;
        const nextActive = data.notes.some((n) => n.id === data.activeId)
          ? data.activeId
          : data.notes[0].id;
        setActiveId(nextActive);
        activeIdRef.current = nextActive;
      }
      const nextPinned = data.pinned !== false;
      setPinned(nextPinned);
      pinnedRef.current = nextPinned;
      void window.desktopBridge?.setScratchpadPinned?.(nextPinned);
      loadedRef.current = true;
    } catch {
      loadedRef.current = true;
    }
  }, []);

  const flushSave = useCallback(
    async (opts?: { silent?: boolean }) => {
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (!loadedRef.current) return;
      setSaveState('saving');
      try {
        await api.saveScratchpad({
          activeId: activeIdRef.current,
          pinned: pinnedRef.current,
          notes: notesRef.current,
        });
        dirtyRef.current = false;
        setSaveState('saved');
        setSavedAt(formatTimeNow());
        if (!opts?.silent) showToast('已保存');
      } catch {
        setSaveState('idle');
        if (!opts?.silent) showToast('保存失败');
      }
    },
    [showToast]
  );

  const scheduleSave = useCallback(() => {
    dirtyRef.current = true;
    if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null;
      void flushSave({ silent: true });
    }, 350);
  }, [flushSave]);

  useEffect(() => {
    if (window.desktopBridge?.isElectron && window.desktopBridge?.platform === 'darwin') {
      document.documentElement.classList.add('is-mac-electron');
    }
    void applyTheme();
    void window.desktopBridge?.getScratchpadShortcut?.().then((info) => {
      if (info) setShortcutInfo(info);
    });
    void hydrate().then(() => {
      window.setTimeout(() => textareaRef.current?.focus(), 60);
    });
    const offShown = window.desktopBridge?.onScratchpadShown?.(() => {
      void applyTheme();
      if (!dirtyRef.current) {
        void hydrate();
      }
      window.setTimeout(() => textareaRef.current?.focus(), 30);
    });
    const offSync = window.desktopBridge?.onSyncUpdated?.(() => {
      void applyTheme();
      if (!dirtyRef.current) {
        void hydrate();
      }
    });
    const onBeforeUnload = () => {
      if (!loadedRef.current || !dirtyRef.current) return;
      try {
        void fetch('/api/scratchpad', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            activeId: activeIdRef.current,
            pinned: pinnedRef.current,
            notes: notesRef.current,
          }),
          keepalive: true,
        });
      } catch {
        // ignore
      }
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      offShown?.();
      offSync?.();
      window.removeEventListener('beforeunload', onBeforeUnload);
      if (saveTimerRef.current !== null) window.clearTimeout(saveTimerRef.current);
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, [applyTheme, hydrate]);

  const activeNote = notes.find((n) => n.id === activeId) || notes[0];
  const activeText = activeNote?.content || '';
  const charCount = activeText.length;
  const lineCount = activeText ? activeText.split(/\r?\n/).length : 1;

  const adjustFontSize = (delta: number) => {
    setFontSize((prev) => {
      const next = Math.max(12, Math.min(22, prev + delta));
      try {
        window.localStorage.setItem('sapphire_sp_font_size', String(next));
      } catch {
        // ignore
      }
      return next;
    });
  };

  const handleChangeText = (value: string) => {
    const id = activeIdRef.current;
    const updated = notesRef.current.map((n) =>
      n.id === id ? { ...n, content: value, updatedAt: nowIso() } : n
    );
    setNotes(updated);
    notesRef.current = updated;
    scheduleSave();
  };

  const handleSelectTab = (id: string) => {
    setActiveId(id);
    activeIdRef.current = id;
    scheduleSave();
    window.setTimeout(() => textareaRef.current?.focus(), 20);
  };

  const handleAddTab = useCallback(() => {
    const fresh: ScratchpadNote = { id: genId(), content: '', updatedAt: nowIso() };
    const next = [...notesRef.current, fresh];
    setNotes(next);
    notesRef.current = next;
    setActiveId(fresh.id);
    activeIdRef.current = fresh.id;
    scheduleSave();
    window.setTimeout(() => textareaRef.current?.focus(), 20);
  }, [scheduleSave]);

  const handleCloseTab = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    const cur = notesRef.current;
    if (cur.length <= 1) {
      const cleared = [{ ...cur[0], content: '', updatedAt: nowIso() }];
      setNotes(cleared);
      notesRef.current = cleared;
      scheduleSave();
      textareaRef.current?.focus();
      return;
    }
    const idx = cur.findIndex((n) => n.id === id);
    const next = cur.filter((n) => n.id !== id);
    setNotes(next);
    notesRef.current = next;
    if (activeIdRef.current === id) {
      const fallback = next[Math.min(idx, next.length - 1)] || next[0];
      setActiveId(fallback.id);
      activeIdRef.current = fallback.id;
    }
    scheduleSave();
    window.setTimeout(() => textareaRef.current?.focus(), 20);
  };

  const handleTogglePin = () => {
    const next = !pinnedRef.current;
    setPinned(next);
    pinnedRef.current = next;
    void window.desktopBridge?.setScratchpadPinned?.(next);
    scheduleSave();
    showToast(next ? '已置顶' : '已取消置顶');
  };

  const handlePromote = async () => {
    const cur = notesRef.current.find((n) => n.id === activeIdRef.current);
    const content = cur?.content || '';
    if (!content.trim() || promoting) {
      showToast('先写点内容再转入笔记');
      return;
    }
    setPromoting(true);
    try {
      const created = await api.promoteScratchpad({ content });
      // Remove promoted scratch tab (or clear if it was the only tab)
      const list = notesRef.current;
      let nextList: ScratchpadNote[];
      let nextActive: string;
      if (list.length <= 1) {
        const fresh = { id: genId(), content: '', updatedAt: nowIso() };
        nextList = [fresh];
        nextActive = fresh.id;
      } else {
        const idx = list.findIndex((n) => n.id === activeIdRef.current);
        nextList = list.filter((n) => n.id !== activeIdRef.current);
        nextActive = (nextList[Math.min(idx, nextList.length - 1)] || nextList[0]).id;
      }
      setNotes(nextList);
      notesRef.current = nextList;
      setActiveId(nextActive);
      activeIdRef.current = nextActive;
      await flushSave({ silent: true });
      await window.desktopBridge?.openNoteInMain?.(created.note_id);
      showToast('已转入正式笔记');
    } catch (err: any) {
      showToast(`转入失败：${err?.message || '未知错误'}`);
    } finally {
      setPromoting(false);
    }
  };

  const handleHide = useCallback(() => {
    if (dirtyRef.current) {
      void flushSave({ silent: true });
    }
    void window.desktopBridge?.hideScratchpad?.();
  }, [flushSave]);

  const handleCycleShortcut = async () => {
    const presets = shortcutInfo.presets;
    if (!presets.length || !window.desktopBridge?.setScratchpadShortcut) return;
    const idx = presets.findIndex((p) => p.id === shortcutInfo.shortcut);
    const next = presets[(idx + 1) % presets.length];
    const res = await window.desktopBridge.setScratchpadShortcut(next.id);
    if (res.ok && res.shortcut && res.label) {
      setShortcutInfo((prev) => ({
        ...prev,
        shortcut: res.shortcut!,
        label: res.label!,
        registered: Boolean(res.registered),
      }));
      showToast(`全局快捷键已改为 ${res.label}`);
    } else {
      showToast(res.error || '切换快捷键失败');
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      handleHide();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'w') {
      e.preventDefault();
      if (notesRef.current.length > 1) {
        const fakeEvent = { stopPropagation: () => {} } as React.MouseEvent;
        handleCloseTab(fakeEvent, activeIdRef.current);
      } else {
        handleHide();
      }
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void flushSave({ silent: false });
      return;
    }
    if ((e.metaKey || e.ctrlKey) && (e.key.toLowerCase() === 't' || e.key.toLowerCase() === 'n')) {
      e.preventDefault();
      handleAddTab();
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      const ta = e.currentTarget;
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      const next = `${ta.value.slice(0, start)}  ${ta.value.slice(end)}`;
      handleChangeText(next);
      window.requestAnimationFrame(() => {
        ta.selectionStart = ta.selectionEnd = start + 2;
      });
    }
  };

  return (
    <div className="scratchpad-shell">
      <header
        className="sp-topbar"
        onDoubleClick={(e) => {
          const target = e.target as HTMLElement;
          if (target.closest('button, .sp-tab, .sp-actions')) return;
          void window.desktopBridge?.toggleScratchpadMaximize?.();
        }}
      >
        <div className="sp-tabs" role="tablist" aria-label="随手记标签页">
          {notes.map((n, i) => {
            const active = n.id === activeId;
            return (
              <div
                key={n.id}
                role="tab"
                aria-selected={active}
                className={`sp-tab${active ? ' is-active' : ''}`}
                onClick={() => handleSelectTab(n.id)}
                title={tabLabel(n, i)}
              >
                <span className="sp-tab-label">{tabLabel(n, i)}</span>
                <button
                  type="button"
                  className="sp-tab-close"
                  title={notes.length <= 1 ? '清空内容' : '关闭并删除此便签'}
                  onClick={(e) => handleCloseTab(e, n.id)}
                >
                  <X size={11} />
                </button>
              </div>
            );
          })}
          <button
            type="button"
            className="sp-icon-btn sp-add-btn"
            title="新建随手记标签 (⌘T)"
            onClick={handleAddTab}
          >
            <Plus size={14} />
          </button>
        </div>

        <div className="sp-actions">
          <button
            type="button"
            className={`sp-icon-btn${pinned ? ' is-pinned' : ''}`}
            title={pinned ? '取消置顶' : '窗口置顶（方便边看盘边记）'}
            onClick={handleTogglePin}
          >
            <Pin size={13} />
          </button>
          <button
            type="button"
            className="sp-promote-btn"
            disabled={promoting || !charCount}
            title="将当前内容转为正式 Markdown 笔记并打开"
            onClick={() => void handlePromote()}
          >
            <FilePlus2 size={12} />
            <span>转入笔记</span>
          </button>
        </div>
      </header>

      <textarea
        ref={textareaRef}
        className="sp-textarea"
        style={{ fontSize: `${fontSize}px` }}
        value={activeText}
        onChange={(e) => handleChangeText(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder="随手记点什么…"
        spellCheck={false}
      />

      <footer className="sp-footer">
        <span className="sp-status">
          <span className={`sp-dot${saveState === 'saving' ? ' is-saving' : ''}`} aria-hidden="true" />
          <span className="sp-status-prefix">仅存本地 · </span>
          {saveState === 'saving'
            ? '保存中…'
            : saveState === 'saved' && savedAt
              ? `已保存 ${savedAt}`
              : '自动保存'}
        </span>
        <div className="sp-footer-right">
          <span className="sp-meta-text">
            {charCount} 字<span className="sp-meta-lines"> · {lineCount} 行</span>
          </span>
          <div className="sp-size-group" aria-label="字号调整">
            <button
              type="button"
              className="sp-size-btn"
              title="减小字号"
              onClick={() => adjustFontSize(-1)}
            >
              A-
            </button>
            <button
              type="button"
              className="sp-size-btn"
              title="增大字号"
              onClick={() => adjustFontSize(1)}
            >
              A+
            </button>
          </div>
          <button
            type="button"
            className={`sp-kbd-btn${shortcutInfo.registered ? '' : ' is-warn'}`}
            title={
              shortcutInfo.registered
                ? `当前全局快捷键 ${shortcutInfo.label} · 点击切换快捷键`
                : `快捷键 ${shortcutInfo.label} 注册失败 · 点击切换其他快捷键`
            }
            onClick={() => void handleCycleShortcut()}
          >
            {shortcutInfo.label}
          </button>
          <button
            type="button"
            className="sp-main-btn"
            title="打开蓝宝石主窗口"
            onClick={() => void window.desktopBridge?.showMainWindow?.()}
          >
            <Maximize2 size={11} />
            <span>主窗口</span>
          </button>
        </div>
      </footer>

      {toast && <div className="sp-toast">{toast}</div>}
    </div>
  );
};
