import React, { useCallback, useEffect, useState } from 'react';
import { Moon, Sun, Minus, ArrowDownToLine } from 'lucide-react';
import type {
  AppSettings,
  BrushModalRequest,
  ImageSizePreset,
  MediaViewportState,
  Note,
  ThemeId,
} from '../types';
import { api } from '../services/api';
import {
  DEFAULT_DARK_THEME,
  DEFAULT_LIGHT_THEME,
  getThemeDef,
  resolveThemeId,
} from '../services/themes';
import { normalizeAiConfig } from '../services/ai';
import { NoteEditor } from './NoteEditor';
import { BrushModal } from './BrushModal';
import { ImageLightbox } from './ImageLightbox';
import { renderEmphasisText } from './HighlightText';

interface Props {
  noteId: string;
  drawingId: string;
}

export const PopOutWindow: React.FC<Props> = ({ noteId, drawingId }) => {
  const [note, setNote] = useState<Note | null>(null);
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [brushReq, setBrushReq] = useState<BrushModalRequest | null>(null);
  const [lightbox, setLightbox] = useState<{
    src: string;
    alt?: string;
    isDrawing?: boolean;
    onAnnotate?: (viewport?: MediaViewportState) => void;
  } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2400);
  }, []);

  useEffect(() => {
    if (window.desktopBridge?.isElectron && window.desktopBridge?.platform === 'darwin') {
      document.documentElement.classList.add('is-mac-electron');
    }
    let mounted = true;
    const load = async () => {
      try {
        const s = await api.getSettings();
        if (!mounted) return;
        const tId = resolveThemeId(
          s.theme,
          window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
        );
        const tDef = getThemeDef(tId);
        document.documentElement.setAttribute('data-theme', tDef.polarity);
        document.documentElement.setAttribute('data-theme-id', tDef.id);
        setSettings(s);
        if (noteId) {
          const n = await api.getNote(noteId);
          if (!mounted) return;
          setNote(n);
          document.title = `${n.title || '未命名笔记'} · Sapphire`;
        } else if (drawingId) {
          document.title = '画板 · Sapphire';
          setBrushReq({
            targetKind: 'note',
            mode: 'edit-drawing',
            drawingId,
            onSaved: () => {
              try {
                const bc = new BroadcastChannel('sapphire-sync');
                bc.postMessage({ type: 'drawing-saved', drawingId });
                bc.close();
              } catch {
                // ignore
              }
            },
          });
        }
      } catch (err: any) {
        if (mounted) setError(err?.message || '加载失败');
      }
    };
    void load();
    return () => {
      mounted = false;
    };
  }, [noteId, drawingId]);

  const updateTheme = (id: ThemeId) => {
    const def = getThemeDef(id);
    document.documentElement.setAttribute('data-theme', def.polarity);
    document.documentElement.setAttribute('data-theme-id', def.id);
    setSettings((s) => (s ? { ...s, theme: id } : s));
    void api.saveSettings({
      theme: id,
      ...(def.polarity === 'light' ? { lastLightTheme: id } : { lastDarkTheme: id }),
    });
  };

  const togglePolarity = () => {
    if (!settings) return;
    const cur = getThemeDef(resolveThemeId(settings.theme, 'light'));
    if (cur.polarity === 'dark') {
      updateTheme(settings.lastLightTheme || DEFAULT_LIGHT_THEME);
    } else {
      updateTheme(settings.lastDarkTheme || DEFAULT_DARK_THEME);
    }
  };

  const zoom = settings?.zoom || 100;
  const activeTheme = settings
    ? getThemeDef(resolveThemeId(settings.theme, 'light'))
    : getThemeDef(DEFAULT_DARK_THEME);

  if (error) {
    return (
      <div className="popout-shell">
        <div className="popout-topbar">
          <span className="popout-title">Sapphire 独立窗口</span>
        </div>
        <div style={{ padding: 32, color: 'var(--md-sys-color-error)' }}>加载失败：{error}</div>
      </div>
    );
  }

  return (
    <div className="popout-shell" style={{ ['--editor-zoom' as any]: String(zoom / 100) }}>
      <div className="popout-topbar">
        <span className="popout-title">
          {brushReq ? '画板编辑' : note?.title || '正在加载…'}
        </span>
        <div className="popout-actions">
          {window.desktopBridge?.dockPopOutWindow && (
            <button
              type="button"
              className="tb-icon-btn icon-only"
              data-role="popout-dock-btn"
              title="吸回主窗口标签栏（也可直接把窗口拖到主窗口顶部）"
              onClick={() => {
                void window.desktopBridge!.dockPopOutWindow!({
                  noteId,
                  drawingId,
                  title: note?.title || '画板',
                });
              }}
            >
              <ArrowDownToLine size={14} />
            </button>
          )}
          <button
            type="button"
            className="tb-icon-btn icon-only"
            title="切换深浅色"
            onClick={togglePolarity}
          >
            {activeTheme.polarity === 'light' ? <Sun size={14} /> : <Moon size={14} />}
          </button>
          <div className="zoom-group">
            <button
              type="button"
              className="zoom-btn"
              onClick={() => {
                const nz = Math.max(70, zoom - 10);
                setSettings((s) => (s ? { ...s, zoom: nz } : s));
              }}
            >
              <Minus size={11} />A
            </button>
            <span className="zoom-val">{zoom}%</span>
            <button
              type="button"
              className="zoom-btn"
              onClick={() => {
                const nz = Math.min(200, zoom + 10);
                setSettings((s) => (s ? { ...s, zoom: nz } : s));
              }}
            >
              A+
            </button>
          </div>
        </div>
      </div>

      <div className="workspace-body">
        {brushReq ? (
          <BrushModal
            request={brushReq}
            isActive
            onReady={() => setLightbox(null)}
            onRequestClose={(dirty) => {
              if (!dirty || window.confirm('有未保存的绘图，确定关闭画板吗？')) {
                if (drawingId && !noteId) window.close();
                else setBrushReq(null);
              }
            }}
            onClose={() => {
              if (drawingId && !noteId) window.close();
              else setBrushReq(null);
            }}
            onToast={showToast}
          />
        ) : note && settings ? (
          <NoteEditor
            note={note}
            isActive
            imageSize={settings.imageSize}
            lastHighlightColor={settings.lastHighlightColor}
            lastTextColor={settings.lastTextColor}
            aiConfig={normalizeAiConfig(settings.ai)}
            onHighlightColorChange={(c) => {
              setSettings((s) => (s ? { ...s, lastHighlightColor: c } : s));
              void api.saveSettings({ lastHighlightColor: c });
            }}
            onTextColorChange={(c) => {
              setSettings((s) => (s ? { ...s, lastTextColor: c } : s));
              void api.saveSettings({ lastTextColor: c });
            }}
            onImageSizeChange={(sz: ImageSizePreset) => {
              setSettings((s) => (s ? { ...s, imageSize: sz } : s));
              void api.saveSettings({ imageSize: sz });
            }}
            onNoteUpdated={(updated) => {
              setNote(updated);
              document.title = `${updated.title || '未命名笔记'} · Sapphire`;
              try {
                const bc = new BroadcastChannel('sapphire-sync');
                bc.postMessage({ type: 'note-saved', noteId: updated.note_id, title: updated.title });
                bc.close();
              } catch {
                // ignore
              }
            }}
            onToast={showToast}
            onDirtyChange={() => {}}
            onOpenAiSettings={() => showToast('请在主窗口设置中配置 AI')}
            onOpenLightbox={(src, meta, onAnnotate) =>
              setLightbox({ src, alt: meta.alt, isDrawing: Boolean(meta.drawingId), onAnnotate })
            }
            onOpenBrushModal={(req) => setBrushReq(req)}
          />
        ) : (
          <div style={{ padding: 24, color: 'var(--md-sys-color-on-surface-variant)' }}>正在加载…</div>
        )}
      </div>

      {lightbox && (
        <ImageLightbox
          src={lightbox.src}
          alt={lightbox.alt}
          isDrawing={lightbox.isDrawing}
          onClose={() => setLightbox(null)}
          onAnnotate={lightbox.onAnnotate}
        />
      )}

      {toast && <div className="app-toast">{renderEmphasisText(toast)}</div>}
    </div>
  );
};
