import React, { useEffect, useRef, useState } from 'react';
import {
  FileText,
  FileCode2,
  X,
  Plus,
  PanelLeft,
  Sun,
  Moon,
  Minus,
  Palette,
  Check,
  Columns2,
  ExternalLink,
} from 'lucide-react';
import type { TabItem, ThemeId, ThemePolarity } from '../types';
import { CanvasIcon } from './CanvasIcon';
import { DARK_THEMES, LIGHT_THEMES, type ThemeDefinition } from '../services/themes';
import { modCombo } from '../utils/platform';

interface Props {
  tabs: TabItem[];
  activeTabId: string | null;
  splitTabId?: string | null;
  dockPreview?: { active: boolean; title?: string } | null;
  sidebarCollapsed: boolean;
  themeId: ThemeId;
  themePolarity: ThemePolarity;
  themeName: string;
  zoom: number;
  onSelectTab: (id: string) => void;
  onCloseTab: (id: string) => void;
  onNewNote: () => void;
  onNewBrushNote: () => void;
  onToggleSidebar: () => void;
  onToggleSplit?: () => void;
  onSplitTab?: (id: string) => void;
  onPopOutTab?: (id: string, pos?: { x: number; y: number }) => void;
  onReorderTabs?: (fromTabId: string, toTabId: string) => void;
  onSelectTheme: (id: ThemeId) => void;
  onCycleTheme: () => void;
  onZoomChange: (zoom: number) => void;
}

export const TabBar: React.FC<Props> = ({
  tabs,
  activeTabId,
  splitTabId,
  dockPreview,
  sidebarCollapsed,
  themeId,
  themePolarity,
  themeName,
  zoom,
  onSelectTab,
  onCloseTab,
  onNewNote,
  onNewBrushNote,
  onToggleSidebar,
  onToggleSplit,
  onSplitTab,
  onPopOutTab,
  onReorderTabs,
  onSelectTheme,
  onCycleTheme,
  onZoomChange,
}) => {
  const tabbarRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const ctxRef = useRef<HTMLDivElement | null>(null);
  const [themePickerOpen, setThemePickerOpen] = useState(false);
  const [tabCtx, setTabCtx] = useState<{ tabId: string; x: number; y: number } | null>(null);
  const [tearGhost, setTearGhost] = useState<{
    tabId: string;
    title: string;
    x: number;
    y: number;
  } | null>(null);
  const [draggingTabId, setDraggingTabId] = useState<string | null>(null);
  const tearRef = useRef<{
    tabId: string;
    title: string;
    canPopOut: boolean;
    startX: number;
    startY: number;
    barTop: number;
    barBottom: number;
    tearing: boolean;
    reordered: boolean;
    fromIdx: number;
    targetIdx: number;
    stride: number;
    minDx: number;
    maxDx: number;
    items: { id: string; el: HTMLElement; left: number; width: number; midX: number }[];
  } | null>(null);
  const suppressTabClickRef = useRef(false);
  const onPopOutTabRef = useRef(onPopOutTab);
  onPopOutTabRef.current = onPopOutTab;
  const onReorderTabsRef = useRef(onReorderTabs);
  onReorderTabsRef.current = onReorderTabs;

  useEffect(() => {
    const clearTransforms = (items: { el: HTMLElement }[]) => {
      for (const it of items) {
        it.el.style.transition = '';
        it.el.style.transform = '';
      }
    };

    const onMove = (e: PointerEvent) => {
      const tr = tearRef.current;
      if (!tr) return;
      const rawDx = e.clientX - tr.startX;
      const rawDy = e.clientY - tr.startY;
      const distOutY = Math.max(0, tr.barTop - e.clientY, e.clientY - tr.barBottom);

      // Instant, sensitive Chrome-like tear-off detection (~20px pull down, zero dead zone!)
      // Hysteresis: once tearing, stay tearing until cursor actually returns inside the tabbar strip.
      const enterTear =
        tr.canPopOut &&
        (distOutY > 8 || (rawDy > 22 && Math.abs(rawDy) > Math.abs(rawDx) * 0.45) || (rawDy < -20 && Math.abs(rawDy) > Math.abs(rawDx) * 0.45));
      const stayTear = tr.tearing && tr.canPopOut && e.clientY > tr.barBottom - 4;
      const tearing = tr.tearing ? (stayTear || distOutY > 2) : enterTear;

      if (tearing !== tr.tearing) {
        tr.tearing = tearing;
        if (tearing) {
          setDraggingTabId(null);
          document.body.style.cursor = 'grabbing';
          // Smoothly close the gap inside TabBar when tearing out, just like Chrome!
          for (let i = 0; i < tr.items.length; i++) {
            const it = tr.items[i];
            if (i === tr.fromIdx) {
              it.el.style.transition = 'opacity 100ms ease';
              it.el.style.transform = '';
            } else {
              it.el.style.transition = 'transform 160ms cubic-bezier(0.2, 0.9, 0.25, 1)';
              it.el.style.transform =
                i > tr.fromIdx ? `translate3d(${-tr.stride}px, 0, 0)` : 'translate3d(0, 0, 0)';
            }
          }
        } else {
          document.body.style.cursor = '';
        }
      }

      if (tearing) {
        setTearGhost({
          tabId: tr.tabId,
          title: tr.title,
          x: e.clientX,
          y: e.clientY,
        });
        return;
      }
      setTearGhost((cur) => (cur ? null : cur));

      // True Chrome-style 120fps GPU-translated horizontal drag (zero DOM thrashing!)
      if (!tr.reordered && Math.abs(rawDx) < 5 && Math.abs(rawDy) < 5) return;
      if (!tr.reordered) {
        tr.reordered = true;
        setDraggingTabId(tr.tabId);
        document.body.style.cursor = 'grabbing';
      }

      const clampedDx = Math.max(tr.minDx, Math.min(tr.maxDx, rawDx));
      // Subtle immediate vertical lift when pulling downward so user feels intent from pixel 1!
      const liftY = tr.canPopOut ? Math.max(-6, Math.min(18, rawDy * 0.55)) : 0;
      const draggedItem = tr.items[tr.fromIdx];

      // Use cursor clientX against un-shifted slot midpoints so WIDE tabs drop cleanly past NARROW tabs!
      let targetIdx = tr.fromIdx;
      for (let i = 0; i < tr.items.length; i++) {
        if (i === tr.fromIdx) continue;
        if (i > tr.fromIdx && e.clientX > tr.items[i].midX) {
          targetIdx = i;
        } else if (i < tr.fromIdx && e.clientX < tr.items[i].midX) {
          targetIdx = i;
          break;
        }
      }
      tr.targetIdx = targetIdx;

      // Dragged tab glued 1:1 to cursor with zero transition lag (+ subtle vertical lift hint)
      draggedItem.el.style.transition = 'none';
      draggedItem.el.style.transform = `translate3d(${clampedDx.toFixed(1)}px, ${liftY.toFixed(1)}px, 0)`;

      // Siblings smoothly glide aside with spring-like easing!
      for (let i = 0; i < tr.items.length; i++) {
        if (i === tr.fromIdx) continue;
        const el = tr.items[i].el;
        let shift = 0;
        if (targetIdx > tr.fromIdx && i > tr.fromIdx && i <= targetIdx) {
          shift = -tr.stride;
        } else if (targetIdx < tr.fromIdx && i >= targetIdx && i < tr.fromIdx) {
          shift = tr.stride;
        }
        el.style.transition = 'transform 180ms cubic-bezier(0.2, 0.9, 0.25, 1)';
        el.style.transform = `translate3d(${shift}px, 0, 0)`;
      }
    };

    const onUp = (e: PointerEvent) => {
      const tr = tearRef.current;
      tearRef.current = null;
      document.body.style.cursor = '';
      setTearGhost(null);
      setDraggingTabId(null);
      if (!tr) return;

      // Clear inline GPU transforms cleanly before committing React order (zero bounce!)
      clearTransforms(tr.items);

      if (tr.tearing || tr.reordered) {
        suppressTabClickRef.current = true;
        window.setTimeout(() => {
          suppressTabClickRef.current = false;
        }, 80);
      }
      if (tr.tearing && tr.canPopOut) {
        // Spawn standalone window centered right on its titlebar under the user's cursor!
        onPopOutTabRef.current?.(tr.tabId, {
          x: Math.round(e.screenX - 490),
          y: Math.round(e.screenY - 18),
        });
      } else if (tr.reordered && tr.targetIdx !== tr.fromIdx) {
        const toId = tr.items[tr.targetIdx]?.id;
        if (toId && toId !== tr.tabId) {
          onReorderTabsRef.current?.(tr.tabId, toId);
        }
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      document.body.style.cursor = '';
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, []);

  useEffect(() => {
    if (!tabCtx) return;
    const onDown = (e: MouseEvent) => {
      if (ctxRef.current && !ctxRef.current.contains(e.target as Node)) {
        setTabCtx(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setTabCtx(null);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [tabCtx]);

  useEffect(() => {
    const activeEl = scrollRef.current?.querySelector('.tab-pill.active') as HTMLElement | null;
    if (activeEl) {
      activeEl.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
    }
  }, [activeTabId]);

  useEffect(() => {
    if (!themePickerOpen) return;
    const onDown = (e: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(e.target as Node)) {
        setThemePickerOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setThemePickerOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [themePickerOpen]);

  const renderThemeCard = (t: ThemeDefinition) => {
    const active = t.id === themeId;
    return (
      <button
        key={t.id}
        type="button"
        className={`theme-card${active ? ' active' : ''}`}
        data-theme-option={t.id}
        aria-pressed={active}
        onClick={() => {
          onSelectTheme(t.id);
          setThemePickerOpen(false);
        }}
      >
        <div
          className="theme-swatch"
          style={{ borderColor: t.preview.border, background: t.preview.surface }}
        >
          <div
            className="theme-swatch-side"
            style={{ background: t.preview.sidebar, borderColor: t.preview.border }}
          >
            <div className="theme-swatch-side-line" style={{ background: t.preview.muted }} />
            <div className="theme-swatch-side-line short" style={{ background: t.preview.accent }} />
            <div className="theme-swatch-side-line" style={{ background: t.preview.muted }} />
          </div>
          <div className="theme-swatch-main" style={{ background: t.preview.canvas }}>
            <div className="theme-swatch-line" style={{ background: t.preview.text }} />
            <div className="theme-swatch-line muted" style={{ background: t.preview.muted }} />
            <div className="theme-swatch-pill" style={{ background: t.preview.accent }} />
          </div>
        </div>
        <div className="theme-card-meta">
          <span className="theme-card-name">{t.name}</span>
          {active && <Check size={13} className="theme-card-check" />}
        </div>
        <div className="theme-card-sub">{t.subtitle}</div>
      </button>
    );
  };

  return (
    <div
      ref={tabbarRef}
      className={`tabbar${sidebarCollapsed ? ' is-sidebar-collapsed' : ''}${dockPreview?.active ? ' is-dock-target' : ''}`}
    >
      <div className="tabbar-left">
        {sidebarCollapsed && (
          <button
            type="button"
            className="tb-icon-btn"
            data-role="tabbar-expand-sidebar-btn"
            title="展开侧边栏"
            onClick={onToggleSidebar}
          >
            <PanelLeft size={16} />
          </button>
        )}

        <div ref={scrollRef} className="tabs-scroll">
          {tabs.map((tab) => {
            const active = tab.id === activeTabId;
            const showDirty = (tab.kind === 'md' || tab.kind === 'brush') && Boolean(tab.dirty);
            return (
              <div
                key={tab.id}
                data-tab-id={tab.id}
                className={`tab-pill${active ? ' active' : ''}${tab.id === splitTabId ? ' is-split-target' : ''}${tearGhost?.tabId === tab.id ? ' is-tearing' : ''}${draggingTabId === tab.id ? ' is-reordering' : ''}${tab.kind === 'md' ? ' is-md' : ''}${tab.kind === 'brush' ? ' is-brush-tab' : ''}`}
                onClick={() => {
                  if (suppressTabClickRef.current) return;
                  onSelectTab(tab.id);
                }}
                onPointerDown={(e) => {
                  if (e.button !== 0 || (e.target as HTMLElement)?.closest?.('.tab-close')) return;
                  const canPopOut =
                    tab.kind === 'note' ||
                    (tab.kind === 'brush' && Boolean(tab.request.drawingId));
                  const barRect = tabbarRef.current?.getBoundingClientRect();
                  const container = scrollRef.current;
                  if (!barRect || !container) return;
                  const pillEls = Array.from(
                    container.querySelectorAll<HTMLElement>('.tab-pill[data-tab-id]')
                  );
                  const items = pillEls.map((el) => {
                    const r = el.getBoundingClientRect();
                    return { id: el.dataset.tabId || '', el, left: r.left, width: r.width, midX: r.left + r.width * 0.5 };
                  });
                  const fromIdx = items.findIndex((it) => it.id === tab.id);
                  if (fromIdx < 0) return;
                  const gap =
                    items.length >= 2
                      ? Math.max(0, items[1].left - (items[0].left + items[0].width))
                      : 6;
                  const stride = items[fromIdx].width + gap;
                  const firstLeft = items[0].left;
                  const lastRight = items[items.length - 1].left + items[items.length - 1].width;
                  const self = items[fromIdx];
                  tearRef.current = {
                    tabId: tab.id,
                    title: tab.title || '未命名笔记',
                    canPopOut,
                    startX: e.clientX,
                    startY: e.clientY,
                    barTop: barRect.top,
                    barBottom: barRect.bottom,
                    tearing: false,
                    reordered: false,
                    fromIdx,
                    targetIdx: fromIdx,
                    stride,
                    minDx: firstLeft - self.left - 8,
                    maxDx: lastRight - (self.left + self.width) + 8,
                    items,
                  };
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const x = Math.min(window.innerWidth - 190, e.clientX);
                  const y = Math.min(window.innerHeight - 140, e.clientY);
                  setTabCtx({ tabId: tab.id, x, y });
                }}
                onMouseDown={(e) => {
                  if (e.button === 1) e.preventDefault();
                }}
                onAuxClick={(e) => {
                  if (e.button === 1) {
                    e.preventDefault();
                    e.stopPropagation();
                    onCloseTab(tab.id);
                  }
                }}
                title={tab.kind === 'md' ? tab.filePath : tab.title}
              >
                {tab.kind === 'md' ? (
                  <FileCode2 size={13} className="tab-icon" />
                ) : tab.kind === 'brush' ? (
                  <CanvasIcon size={13} className="tab-icon" />
                ) : (
                  <FileText size={13} className="tab-icon" />
                )}
                <span className="tab-label">{tab.title || '未命名笔记'}</span>
                <button
                  type="button"
                  className={`tab-close${showDirty ? ' is-dirty' : ''}`}
                  title={
                    showDirty
                      ? tab.kind === 'brush'
                        ? '画板有未保存绘制（点击关闭会提示确认）'
                        : '有未保存修改（点击关闭）'
                      : '关闭标签'
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    onCloseTab(tab.id);
                  }}
                >
                  {showDirty && (
                    <span className="tab-dirty-dot" aria-hidden="true" />
                  )}
                  <X size={12} className="tab-close-x" />
                </button>
              </div>
            );
          })}
          <button
            type="button"
            className="tab-add-btn"
            title="新建笔记标签"
            onClick={onNewNote}
          >
            <Plus size={15} />
          </button>
          <button
            type="button"
            className="tab-add-btn"
            data-role="tabbar-new-brush-btn"
            title="新建画板笔记"
            onClick={onNewBrushNote}
          >
            <CanvasIcon size={15} />
          </button>
        </div>
      </div>

      <div className="tabbar-right">
        {onToggleSplit && (
          <button
            type="button"
            className={`tb-icon-btn icon-only${splitTabId ? ' is-active' : ''}`}
            data-role="tabbar-split-btn"
            title={splitTabId ? '关闭左右分屏' : '左右分屏并排查看两篇笔记'}
            onClick={onToggleSplit}
          >
            <Columns2 size={14} />
          </button>
        )}
        <button
          type="button"
          className="tb-icon-btn icon-only"
          data-role="theme-quick-toggle"
          title={
            themePolarity === 'light'
              ? `当前浅色（${themeName}）· 点击切换深色`
              : `当前深色（${themeName}）· 点击切换浅色`
          }
          onClick={onCycleTheme}
        >
          {themePolarity === 'light' ? <Sun size={14} /> : <Moon size={14} />}
        </button>

        <div className="theme-picker-anchor" ref={pickerRef}>
          <button
            type="button"
            className={`theme-palette-btn${themePickerOpen ? ' open' : ''}`}
            data-role="theme-picker-btn"
            title={`选择内置主题（当前：${themeName}）`}
            aria-expanded={themePickerOpen}
            aria-haspopup="dialog"
            onClick={() => setThemePickerOpen((v) => !v)}
          >
            <Palette size={14} />
            <span className="theme-accent-dot" />
          </button>

          {themePickerOpen && (
            <>
              <div
                className="theme-popover-scrim"
                onClick={() => setThemePickerOpen(false)}
              />
              <div
                className="theme-popover"
                role="dialog"
                aria-label="选择内置主题"
              >
                <div className="theme-popover-head">
                  <span className="theme-popover-title">外观主题</span>
                  <span className="theme-popover-badge">护眼对比度 · 记忆切换</span>
                </div>

                <div className="theme-section-label">浅色系 · 4 套</div>
                <div className="theme-grid">{LIGHT_THEMES.map(renderThemeCard)}</div>

                <div className="theme-section-label">深色系 · 4 套</div>
                <div className="theme-grid">{DARK_THEMES.map(renderThemeCard)}</div>
              </div>
            </>
          )}
        </div>

        <div className="zoom-group" title="正文字号缩放">
          <button
            type="button"
            className="zoom-btn"
            title={`缩小字号 (${modCombo('-')})`}
            disabled={zoom <= 70}
            onClick={() => onZoomChange(Math.max(70, zoom - 10))}
          >
            <Minus size={11} />A
          </button>
          <button
            type="button"
            className="zoom-val"
            title={`点击还原 100% (${modCombo('0')})`}
            onClick={() => onZoomChange(100)}
          >
            {zoom}%
          </button>
          <button
            type="button"
            className="zoom-btn"
            title={`放大字号 (${modCombo('+')})`}
            disabled={zoom >= 200}
            onClick={() => onZoomChange(Math.min(200, zoom + 10))}
          >
            A+
          </button>
        </div>
      </div>

      {dockPreview?.active && (
        <div className="tab-dock-banner" data-role="tab-dock-banner">
          松开即可将「{dockPreview.title || '窗口'}」吸回标签栏
        </div>
      )}

      {tearGhost && (
        <div
          className="tab-tear-window-preview"
          data-role="tab-tear-ghost"
          style={{ left: `${tearGhost.x - 110}px`, top: `${tearGhost.y - 16}px` }}
        >
          <div className="tear-preview-bar">
            <span className="tear-dot r" />
            <span className="tear-dot y" />
            <span className="tear-dot g" />
            <span className="tear-preview-title">{tearGhost.title}</span>
          </div>
          <div className="tear-preview-body">
            <div className="tear-line title" />
            <div className="tear-line" />
            <div className="tear-line short" />
            <div className="tear-preview-hint">松开脱离为独立窗口</div>
          </div>
        </div>
      )}

      {tabCtx && (() => {
        const ctxTab = tabs.find((t) => t.id === tabCtx.tabId);
        if (!ctxTab) return null;
        const canPopOut =
          ctxTab.kind === 'note' ||
          (ctxTab.kind === 'brush' && Boolean(ctxTab.request.drawingId));
        return (
          <div
            ref={ctxRef}
            className="context-menu tab-ctx-menu"
            data-role="tab-ctx-menu"
            style={{ left: `${tabCtx.x}px`, top: `${tabCtx.y}px`, position: 'fixed', zIndex: 1200 }}
            onClick={(e) => e.stopPropagation()}
          >
            {onSplitTab && (
              <button
                type="button"
                className="ctx-item"
                data-role="tab-ctx-split"
                onClick={() => {
                  setTabCtx(null);
                  onSplitTab(ctxTab.id);
                }}
              >
                <Columns2 size={14} />
                <span>向右分屏打开</span>
              </button>
            )}
            {onPopOutTab && canPopOut && (
              <button
                type="button"
                className="ctx-item"
                data-role="tab-ctx-popout"
                onClick={() => {
                  setTabCtx(null);
                  onPopOutTab(ctxTab.id);
                }}
              >
                <ExternalLink size={14} />
                <span>脱离为独立窗口</span>
              </button>
            )}
            <div className="ctx-divider" />
            <button
              type="button"
              className="ctx-item is-danger"
              data-role="tab-ctx-close"
              onClick={() => {
                setTabCtx(null);
                onCloseTab(ctxTab.id);
              }}
            >
              <X size={14} />
              <span>关闭标签</span>
            </button>
          </div>
        );
      })()}
    </div>
  );
};
