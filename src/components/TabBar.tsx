import React, { useEffect, useRef, useState } from 'react';
import { FileText, FileCode2, PenTool, X, Plus, PanelLeft, Sun, Moon, Minus, Palette, Check } from 'lucide-react';
import type { TabItem, ThemeId, ThemePolarity } from '../types';
import { DARK_THEMES, LIGHT_THEMES, type ThemeDefinition } from '../services/themes';
import { modCombo } from '../utils/platform';

interface Props {
  tabs: TabItem[];
  activeTabId: string | null;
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
  onSelectTheme: (id: ThemeId) => void;
  onCycleTheme: () => void;
  onZoomChange: (zoom: number) => void;
}

export const TabBar: React.FC<Props> = ({
  tabs,
  activeTabId,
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
  onSelectTheme,
  onCycleTheme,
  onZoomChange,
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const [themePickerOpen, setThemePickerOpen] = useState(false);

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
    <div className={`tabbar${sidebarCollapsed ? ' is-sidebar-collapsed' : ''}`}>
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
                className={`tab-pill${active ? ' active' : ''}${tab.kind === 'md' ? ' is-md' : ''}${tab.kind === 'brush' ? ' is-brush-tab' : ''}`}
                onClick={() => onSelectTab(tab.id)}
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
                  <PenTool size={13} className="tab-icon" />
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
            <PenTool size={14} />
          </button>
        </div>
      </div>

      <div className="tabbar-right">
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
    </div>
  );
};
