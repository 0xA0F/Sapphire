import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useEditor, EditorContent } from '@tiptap/react';
import {
  Star,
  Globe,
  Download,
  Pin,
  Check,
  AlertCircle,
  Loader2,
  CodeXml,
  Eye,
} from 'lucide-react';
import type { AiConfig, BrushModalRequest, ImageSizePreset, MediaViewportState, Note, SyncStatus } from '../types';
import { api, buildNoteBrowserUrl, extractImageNames, getLocalAuthHeaders } from '../services/api';
import { markdownToTipTapHtml, tipTapHtmlToMarkdown } from '../services/markdown';
import { buildEditorExtensions, type NoteImageCallbacks } from '../editor/extensions';
import { EditorToolbar } from './EditorToolbar';
import { TableControls } from './TableControls';
import { modCombo } from '../utils/platform';

interface Props {
  note: Note;
  isActive?: boolean;
  autoOpenBrush?: boolean;
  onAutoOpenBrushConsumed?: () => void;
  imageSize: ImageSizePreset;
  lastHighlightColor: string;
  lastTextColor: string;
  aiConfig: AiConfig;
  syncStatus?: SyncStatus | null;
  onOpenSyncSettings?: () => void;
  onHighlightColorChange: (color: string) => void;
  onTextColorChange: (color: string) => void;
  onImageSizeChange: (size: ImageSizePreset) => void;
  onNoteUpdated: (note: Note) => void;
  onDirtyChange: (dirty: boolean) => void;
  onToast: (msg: string) => void;
  onOpenAiSettings: () => void;
  onOpenLightbox: (
    src: string,
    meta: { noteImg?: string; drawingId?: string; alt?: string },
    onAnnotate?: (viewport?: MediaViewportState) => void
  ) => void;
  onOpenBrushModal: (req: BrushModalRequest) => void;
}

type SaveState = 'saved' | 'saving' | 'dirty' | 'error';

export const NoteEditor: React.FC<Props> = ({
  note,
  isActive = true,
  autoOpenBrush = false,
  onAutoOpenBrushConsumed,
  imageSize,
  lastHighlightColor,
  lastTextColor,
  aiConfig,
  syncStatus,
  onOpenSyncSettings,
  onHighlightColorChange,
  onTextColorChange,
  onImageSizeChange,
  onNoteUpdated,
  onDirtyChange,
  onToast,
  onOpenAiSettings,
  onOpenLightbox,
  onOpenBrushModal,
}) => {
  const [title, setTitle] = useState(note.title);
  const [important, setImportant] = useState(Boolean(note.important));
  const [pinned, setPinned] = useState(Boolean(note.pinned));
  const [remark, setRemark] = useState(note.remark || '');
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>('saved');
  const [savedTime, setSavedTime] = useState('');
  const [wordCount, setWordCount] = useState(0);
  const [sourceMode, setSourceMode] = useState(false);
  const [sourceText, setSourceText] = useState('');

  const noteIdRef = useRef(note.note_id);
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  const autoOpenFiredRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const metaRef = useRef({ title, important, pinned, remark });
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<ReturnType<typeof useEditor>>(null);
  const sourceTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const editorScrollRef = useRef<HTMLDivElement | null>(null);
  const loadingRef = useRef(false);
  const dirtyRef = useRef(false);
  const editVersionRef = useRef(0);
  const sourceModeRef = useRef(false);
  const sourceTextRef = useRef('');
  const onNoteUpdatedRef = useRef(onNoteUpdated);
  const onAutoOpenBrushConsumedRef = useRef(onAutoOpenBrushConsumed);

  metaRef.current = { title, important, pinned, remark };
  noteIdRef.current = note.note_id;
  sourceModeRef.current = sourceMode;
  sourceTextRef.current = sourceText;
  onNoteUpdatedRef.current = onNoteUpdated;
  onAutoOpenBrushConsumedRef.current = onAutoOpenBrushConsumed;

  const formatTime = (iso?: string) => {
    const d = iso ? new Date(iso) : new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  };

  const formatMetaDateTime = (iso?: string) => {
    if (!iso) return '—';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '—';
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  useEffect(() => {
    setSavedTime(formatTime(note.updated_at));
  }, [note.note_id]);

  // Keep editor header synced when renamed or starred from Sidebar context menu
  useEffect(() => {
    if (!dirtyRef.current && note.title !== metaRef.current.title) {
      setTitle(note.title);
    }
  }, [note.title]);

  useEffect(() => {
    if (Boolean(note.important) !== metaRef.current.important) {
      setImportant(Boolean(note.important));
    }
  }, [note.important]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setShowExportMenu(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, []);

  const openBrushForNode = useCallback(
    (
      info: { pos?: number; src?: string; noteImg?: string; drawingId?: string; alt?: string },
      initialViewport?: MediaViewportState
    ) => {
      const ed = editorRef.current;
      if (!ed) return;

      const findImagePos = (
        edInstance: NonNullable<typeof ed>,
        preferredPos: number | undefined,
        matchDrawingId?: string,
        matchNoteImg?: string
      ): number | null => {
        if (typeof preferredPos === 'number') {
          const at = edInstance.state.doc.nodeAt(preferredPos);
          if (at && at.type.name === 'image') return preferredPos;
        }
        let found: number | null = null;
        edInstance.state.doc.descendants((node, pos) => {
          if (found !== null || node.type.name !== 'image') return;
          if (matchDrawingId && node.attrs.drawingId === matchDrawingId) {
            found = pos;
            return false;
          }
          if (matchNoteImg && node.attrs.noteImg === matchNoteImg) {
            found = pos;
            return false;
          }
        });
        return found;
      };

      if (info.drawingId) {
        onOpenBrushModal({
          targetKind: 'note',
          title: '编辑绘图',
          noteId: noteIdRef.current,
          mode: 'edit-drawing',
          drawingId: info.drawingId,
          targetPos: info.pos,
          existingPngFileName: info.noteImg,
          initialViewport,
          onSaved: (res) => {
            const targetPos = findImagePos(ed, info.pos, res.drawingId, info.noteImg);
            if (targetPos !== null) {
              const nodeAt = ed.state.doc.nodeAt(targetPos);
              if (nodeAt && nodeAt.type.name === 'image') {
                ed.view.dispatch(
                  ed.state.tr.setNodeMarkup(targetPos, undefined, {
                    ...nodeAt.attrs,
                    src: res.url,
                    noteImg: res.pngFileName,
                    drawingId: res.drawingId,
                  })
                );
                void flushSave();
                return;
              }
            }
            ed.chain()
              .focus()
              .insertContent([
                {
                  type: 'image',
                  attrs: {
                    src: res.url,
                    noteImg: res.pngFileName,
                    drawingId: res.drawingId,
                    alt: '绘图',
                  },
                },
                { type: 'text', text: ' ' },
              ])
              .run();
            void flushSave();
          },
        });
      } else if (info.src && info.noteImg) {
        onOpenBrushModal({
          targetKind: 'note',
          title: '标注图片',
          noteId: noteIdRef.current,
          mode: 'annotate-image',
          baseImageFileName: info.noteImg,
          baseImageUrl: info.src.split('?')[0],
          targetPos: info.pos,
          initialViewport,
          onSaved: (res) => {
            const targetPos = findImagePos(ed, info.pos, undefined, info.noteImg);
            if (res.replaceExisting) {
              if (targetPos !== null) {
                const nodeAt = ed.state.doc.nodeAt(targetPos);
                if (nodeAt && nodeAt.type.name === 'image') {
                  ed.view.dispatch(
                    ed.state.tr.setNodeMarkup(targetPos, undefined, {
                      ...nodeAt.attrs,
                      src: res.url,
                      noteImg: res.pngFileName,
                      drawingId: res.drawingId,
                    })
                  );
                  void flushSave();
                  return;
                }
              }
            }
            const nodes = [
              { type: 'text', text: ' ' },
              {
                type: 'image',
                attrs: {
                  src: res.url,
                  noteImg: res.pngFileName,
                  drawingId: res.drawingId,
                  alt: info.alt ? `${info.alt}（已标注）` : '标注图',
                },
              },
              { type: 'text', text: ' ' },
            ];
            if (targetPos !== null) {
              const nodeAt = ed.state.doc.nodeAt(targetPos);
              const insertAt = Math.min(
                ed.state.doc.content.size,
                targetPos + (nodeAt ? nodeAt.nodeSize : 1)
              );
              ed.chain().focus().insertContentAt(insertAt, nodes).run();
            } else {
              ed.chain().focus().insertContent(nodes).run();
            }
            void flushSave();
          },
        });
      } else {
        const savedInsertPos = ed.state.selection.to;
        onOpenBrushModal({
          targetKind: 'note',
          title: '新建绘图',
          noteId: noteIdRef.current,
          mode: 'new',
          onSaved: (res) => {
            const safePos = Math.max(0, Math.min(ed.state.doc.content.size, savedInsertPos));
            const needsLeadingSpace = ed.state.doc.resolve(safePos).parentOffset > 0;
            const nodes = [
              ...(needsLeadingSpace ? [{ type: 'text', text: ' ' }] : []),
              {
                type: 'image',
                attrs: {
                  src: res.url,
                  noteImg: res.pngFileName,
                  drawingId: res.drawingId,
                  alt: '绘图',
                },
              },
              { type: 'text', text: ' ' },
            ];
            ed.chain().focus().insertContentAt(safePos, nodes).run();
            void flushSave();
          },
        });
      }
    },
    [onOpenBrushModal]
  );

  const onOpenLightboxRef = useRef(onOpenLightbox);
  onOpenLightboxRef.current = onOpenLightbox;
  const openBrushForNodeRef = useRef(openBrushForNode);
  openBrushForNodeRef.current = openBrushForNode;

  const imageCallbacks = useMemo<NoteImageCallbacks>(
    () => ({
      onOpenLightbox: (src, meta) => {
        onOpenLightboxRef.current(
          src,
          meta,
          meta.noteImg || meta.drawingId
            ? (vp) => openBrushForNodeRef.current({ src, ...meta }, vp)
            : undefined
        );
      },
      onEditOrAnnotate: (info) => openBrushForNodeRef.current(info),
    }),
    []
  );

  const extensions = useMemo(() => buildEditorExtensions(imageCallbacks), []);

  const editor = useEditor({
    extensions,
    content: note.html || (note.markdown ? markdownToTipTapHtml(note.markdown) : '<p></p>'),
    shouldRerenderOnTransaction: true,
    editorProps: {
      attributes: {
        class: 'ink-prose',
      },
      handlePaste: (_view, event) => {
        const items = Array.from(event.clipboardData?.items || []);
        const imageFiles = items
          .filter((it) => it.kind === 'file' && it.type.startsWith('image/'))
          .map((it) => it.getAsFile())
          .filter((f): f is File => Boolean(f));
        if (imageFiles.length === 0) return false;
        event.preventDefault();
        void uploadAndInsertFiles(imageFiles);
        return true;
      },
      handleDrop: (_view, event, _slice, moved) => {
        if (moved) return false;
        const files = Array.from(event.dataTransfer?.files || []).filter((f) =>
          f.type.startsWith('image/')
        );
        if (files.length === 0) return false;
        event.preventDefault();
        void uploadAndInsertFiles(files);
        return true;
      },
    },
    onCreate: ({ editor: ed }) => {
      loadingRef.current = true;
      ed.view.dispatch(
        ed.state.tr.setMeta('normalizeImgSplit', true).setMeta('addToHistory', false)
      );
      setWordCount(ed.getText().replace(/\s+/g, '').length);
      setTimeout(() => {
        loadingRef.current = false;
      }, 20);
    },
    onUpdate: ({ editor: ed }) => {
      setWordCount(ed.getText().replace(/\s+/g, '').length);
      if (loadingRef.current) return;
      scheduleSave();
    },
    onBlur: () => {
      if (dirtyRef.current) {
        void flushSave();
      }
    },
  });

  editorRef.current = editor;

  useEffect(() => {
    if (!autoOpenBrush) {
      autoOpenFiredRef.current = false;
      return;
    }
    if (!editor || autoOpenFiredRef.current) return;
    autoOpenFiredRef.current = true;
    const timer = window.setTimeout(() => {
      onAutoOpenBrushConsumedRef.current?.();
      openBrushForNodeRef.current({});
    }, 40);
    return () => {
      window.clearTimeout(timer);
      autoOpenFiredRef.current = false;
    };
  }, [autoOpenBrush, editor]);

  // Sync content whenever switching to a different note
  useEffect(() => {
    setTitle(note.title);
    setImportant(Boolean(note.important));
    setPinned(Boolean(note.pinned));
    setRemark(note.remark || '');
    setSaveState('saved');
    setSourceMode(false);
    setSourceText('');
    dirtyRef.current = false;
    editVersionRef.current = 0;
    onDirtyChange(false);

    if (editor) {
      loadingRef.current = true;
      editor.commands.setContent(
        note.html || (note.markdown ? markdownToTipTapHtml(note.markdown) : '<p></p>'),
        { emitUpdate: false }
      );
      editor.view.dispatch(
        editor.state.tr.setMeta('normalizeImgSplit', true).setMeta('addToHistory', false)
      );
      setWordCount(editor.getText().replace(/\s+/g, '').length);
      setTimeout(() => {
        loadingRef.current = false;
      }, 20);
    }
  }, [note.note_id]);

  // Refresh open editor when cloud sync pulls newer content for this note (only if no local unsaved typing)
  useEffect(() => {
    if (dirtyRef.current || sourceModeRef.current || !editor) return;
    const incomingHtml = note.html || (note.markdown ? markdownToTipTapHtml(note.markdown) : '<p></p>');
    if (incomingHtml !== editor.getHTML()) {
      loadingRef.current = true;
      editor.commands.setContent(incomingHtml, { emitUpdate: false });
      editor.view.dispatch(
        editor.state.tr.setMeta('normalizeImgSplit', true).setMeta('addToHistory', false)
      );
      setWordCount(editor.getText().replace(/\s+/g, '').length);
      setSavedTime(formatTime(note.updated_at));
      setTitle(note.title);
      setRemark(note.remark || '');
      setTimeout(() => {
        loadingRef.current = false;
      }, 20);
    }
  }, [note.updated_at, note.html, note.markdown, editor]);

  // Keep toolbar Star/Pin synced when toggled from sidebar right-click menu
  useEffect(() => {
    setImportant(Boolean(note.important));
  }, [note.important]);

  useEffect(() => {
    setPinned(Boolean(note.pinned));
  }, [note.pinned]);

  const buildCurrentPayload = useCallback((overrideMeta?: Partial<typeof metaRef.current>) => {
    const ed = editorRef.current;
    const m = { ...metaRef.current, ...(overrideMeta || {}) };
    let html = ed ? ed.getHTML() : '<p></p>';
    let plain = ed ? ed.getText() : '';
    if (sourceModeRef.current) {
      html = markdownToTipTapHtml(sourceTextRef.current);
      // Use DOMParser (inert document) so raw HTML like <img onerror> never executes in the renderer
      const parsedDoc = new DOMParser().parseFromString(html, 'text/html');
      plain = (parsedDoc.body.textContent || '').trim();
    }
    const imgNames = extractImageNames(html);
    return {
      title: m.title.trim() || '未命名笔记',
      important: m.important,
      pinned: m.pinned,
      remark: m.remark,
      html,
      plain_text: plain,
      images_json: JSON.stringify(imgNames),
    };
  }, []);

  const flushSave = useCallback(async (overrideMeta?: Partial<typeof metaRef.current>) => {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const ed = editorRef.current;
    if (!ed && !sourceModeRef.current) return;
    const saveVer = editVersionRef.current;
    const payload = buildCurrentPayload(overrideMeta);

    setSaveState('saving');
    try {
      const updated = await api.saveNote(noteIdRef.current, payload);
      setSavedTime(formatTime(updated.updated_at));
      onNoteUpdated(updated);
      // Only mark clean if no newer keystrokes arrived while this PUT was in flight
      if (editVersionRef.current === saveVer) {
        dirtyRef.current = false;
        setSaveState('saved');
        onDirtyChange(false);
      } else {
        setSaveState('dirty');
      }
    } catch (err: any) {
      setSaveState('error');
      onToast(`保存失败：${err?.message || '未知错误'}`);
    }
  }, [buildCurrentPayload, onNoteUpdated, onDirtyChange, onToast]);

  const scheduleSave = useCallback(() => {
    editVersionRef.current += 1;
    dirtyRef.current = true;
    setSaveState('dirty');
    onDirtyChange(true);
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      void flushSave();
    }, 650);
  }, [flushSave, onDirtyChange]);

  // Zero-data-loss flush when closing/hiding window or switching away from note rapidly
  const flushKeepalive = useCallback(() => {
    if (!dirtyRef.current) return;
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    const payload = buildCurrentPayload();
    dirtyRef.current = false;
    void fetch(`/api/notes/${encodeURIComponent(noteIdRef.current)}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...getLocalAuthHeaders() },
      body: JSON.stringify(payload),
      keepalive: true,
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((updated) => {
        if (updated) onNoteUpdatedRef.current(updated);
      })
      .catch(() => {});
  }, [buildCurrentPayload]);

  useEffect(() => {
    const onBeforeUnload = () => flushKeepalive();
    const onVisChange = () => {
      if (document.visibilityState === 'hidden') flushKeepalive();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('visibilitychange', onVisChange);
    return () => {
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('visibilitychange', onVisChange);
      // Save unsaved edits immediately when unmounting (e.g. rapid tab switch!)
      flushKeepalive();
    };
  }, [flushKeepalive]);

  const toggleSourceMode = useCallback(() => {
    const ed = editorRef.current;
    if (!ed) return;
    if (!sourceModeRef.current) {
      const md = tipTapHtmlToMarkdown(ed.getHTML(), { preserveRichImageAttrs: true });
      sourceTextRef.current = md;
      setSourceText(md);
      sourceModeRef.current = true;
      setSourceMode(true);
      window.setTimeout(() => sourceTextareaRef.current?.focus(), 0);
    } else {
      const html = markdownToTipTapHtml(sourceTextRef.current);
      loadingRef.current = true;
      ed.commands.setContent(html, { emitUpdate: false });
      ed.view.dispatch(
        ed.state.tr.setMeta('normalizeImgSplit', true).setMeta('addToHistory', false)
      );
      setWordCount(ed.getText().replace(/\s+/g, '').length);
      sourceModeRef.current = false;
      setSourceMode(false);
      window.setTimeout(() => {
        loadingRef.current = false;
      }, 20);
      if (dirtyRef.current) {
        void flushSave();
      }
    }
  }, [flushSave]);

  // Ctrl+S / Cmd+S immediate save & Ctrl+/ toggle source/WYSIWYG mode
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isActiveRef.current) return;
      if (document.querySelector('.lightbox-overlay, .modal-backdrop')) {
        return;
      }
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      if (e.key.toLowerCase() === 's') {
        e.preventDefault();
        void flushSave();
      } else if (e.key === '/' && !e.shiftKey) {
        e.preventDefault();
        toggleSourceMode();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [flushSave, toggleSourceMode]);

  useEffect(() => {
    const onMenuHistory = (e: Event) => {
      if (!isActiveRef.current || sourceMode) return;
      const ed = editorRef.current;
      if (!ed) return;
      const detail = (e as CustomEvent<'undo' | 'redo'>).detail;
      if (detail === 'undo') ed.chain().focus().undo().run();
      else if (detail === 'redo') ed.chain().focus().redo().run();
    };
    window.addEventListener('sapphire:editor-history', onMenuHistory);
    return () => window.removeEventListener('sapphire:editor-history', onMenuHistory);
  }, [sourceMode]);

  const uploadAndInsertFiles = async (files: File[]) => {
    const ed = editorRef.current;
    if (!ed || files.length === 0) return;
    onToast(`正在插入 ${files.length} 张图片...`);
    try {
      const content: any[] = [];
      for (const file of files) {
        const res = await api.uploadImageFile(file, noteIdRef.current);
        content.push({
          type: 'image',
          attrs: { src: res.url, noteImg: res.file_name, alt: file.name || '截图' },
        });
        // Add a single space so consecutive pasted images sit naturally side-by-side!
        content.push({ type: 'text', text: ' ' });
      }
      ed.chain().focus().insertContent(content).run();
      await flushSave();
    } catch (err: any) {
      onToast(`图片上传失败：${err?.message || '未知错误'}`);
    }
  };

  const handleInsertImagesClick = async () => {
    if (window.desktopBridge?.selectImagesDialog) {
      const uploaded = await window.desktopBridge.selectImagesDialog();
      if (uploaded.length === 0) return;
      const ed = editorRef.current;
      if (!ed) return;
      const content: any[] = [];
      for (const res of uploaded) {
        content.push({
          type: 'image',
          attrs: { src: res.url, noteImg: res.file_name, alt: '图片' },
        });
        content.push({ type: 'text', text: ' ' });
      }
      ed.chain().focus().insertContent(content).run();
      await flushSave();
      return;
    }
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.multiple = true;
    input.onchange = () => {
      const files = Array.from(input.files || []);
      if (files.length) void uploadAndInsertFiles(files);
    };
    input.click();
  };

  const handleOpenInBrowser = async () => {
    const url = buildNoteBrowserUrl(note.note_id);
    if (window.desktopBridge?.openExternalUrl) {
      await window.desktopBridge.openExternalUrl(url);
    } else {
      window.open(url, '_blank');
    }
  };

  const handleExportMd = async () => {
    setShowExportMenu(false);
    const ed = editorRef.current;
    if (!ed && !sourceModeRef.current) return;
    const html = sourceModeRef.current ? buildCurrentPayload().html : ed!.getHTML();
    const md = `# ${title}\n\n` + (sourceModeRef.current ? sourceTextRef.current : tipTapHtmlToMarkdown(html));
    const imageNames = extractImageNames(html);
    if (window.desktopBridge?.saveMarkdownExport) {
      const res = await window.desktopBridge.saveMarkdownExport({
        defaultName: title || '笔记',
        markdown: md,
        imageNames,
      });
      if (res.ok) onToast(`已导出 Markdown：${res.filePath}`);
      return;
    }
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${title || 'note'}.md`;
    a.click();
    onToast('已下载 Markdown 文件');
  };

  const handleExportHtml = async () => {
    setShowExportMenu(false);
    const ed = editorRef.current;
    if (!ed && !sourceModeRef.current) return;
    const htmlBody = sourceModeRef.current ? buildCurrentPayload().html : ed!.getHTML();
    if (window.desktopBridge?.saveHtmlExport) {
      const res = await window.desktopBridge.saveHtmlExport({
        defaultName: title || '笔记',
        htmlBody,
        title: title || '笔记',
        imageSize,
        createdAt: note.created_at,
        updatedAt: note.updated_at,
      });
      if (res.ok) onToast(`已导出独立 HTML：${res.filePath}`);
      return;
    }
    const blob = new Blob([`<h1>${title}</h1>\n${htmlBody}`], { type: 'text/html;charset=utf-8' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${title || 'note'}.html`;
    a.click();
    onToast('已下载 HTML 文件');
  };

  const handleExportPdf = async () => {
    setShowExportMenu(false);
    const ed = editorRef.current;
    if (!ed && !sourceModeRef.current) return;
    const htmlBody = sourceModeRef.current ? buildCurrentPayload().html : ed!.getHTML();
    if (window.desktopBridge?.exportPdf) {
      const res = await window.desktopBridge.exportPdf({
        defaultName: title || '笔记',
        htmlBody,
        title: title || '笔记',
        imageSize,
        createdAt: note.created_at,
        updatedAt: note.updated_at,
      });
      if (res.ok) onToast(`已导出 PDF：${res.filePath}`);
    } else {
      window.print();
    }
  };

  return (
    <div className="note-editor-shell">
      {/* Compact Single-Row Top Formatting + Note Actions Toolbar */}
      <EditorToolbar
        editor={editor}
        lastHighlightColor={lastHighlightColor}
        lastTextColor={lastTextColor}
        aiConfig={aiConfig}
        onHighlightColorChange={onHighlightColorChange}
        onTextColorChange={onTextColorChange}
        onInsertImages={handleInsertImagesClick}
        onOpenBrush={() => openBrushForNode({})}
        onOpenAiSettings={onOpenAiSettings}
        onToast={onToast}
        disabledFormatting={sourceMode}
        rightSlot={
          <>
            <button
              type="button"
              className={`fmt-btn fmt-labeled${sourceMode ? ' active' : ''}`}
              title={`切换 Markdown 源码 / 排版视图 (${modCombo('/')})`}
              onClick={toggleSourceMode}
            >
              {sourceMode ? <Eye size={13} /> : <CodeXml size={13} />}
              <span>{sourceMode ? '排版' : '源码'}</span>
            </button>

            <button
              type="button"
              className={`fmt-btn${important ? ' is-starred' : ''}`}
              title="标记为重点笔记"
              onClick={() => {
                const next = !important;
                setImportant(next);
                void flushSave({ important: next });
              }}
            >
              <Star size={15} fill={important ? 'currentColor' : 'none'} />
            </button>

            <button
              type="button"
              className={`fmt-btn${pinned ? ' is-pinned' : ''}`}
              title={pinned ? '取消置顶' : '在当前分组置顶此笔记'}
              onClick={() => {
                const next = !pinned;
                setPinned(next);
                void flushSave({ pinned: next });
                onToast(next ? '已在当前分组置顶' : '已取消置顶');
              }}
            >
              <Pin size={14} fill={pinned ? 'currentColor' : 'none'} />
            </button>

            <button
              type="button"
              className="fmt-btn"
              title="在浏览器中打开同一份笔记"
              onClick={handleOpenInBrowser}
            >
              <Globe size={14} />
            </button>

            <div className="hdr-export-wrap" ref={exportMenuRef}>
              <button
                type="button"
                className="fmt-btn"
                title="导出笔记（Markdown / HTML / PDF）"
                onClick={() => setShowExportMenu((v) => !v)}
              >
                <Download size={14} />
              </button>
              {showExportMenu && (
                <div className="tb-popover export-popover">
                  <button type="button" className="pop-row" onClick={handleExportMd}>
                    导出 Markdown（含图片目录）
                  </button>
                  <button type="button" className="pop-row" onClick={handleExportHtml}>
                    导出独立 HTML（图片内嵌）
                  </button>
                  <button type="button" className="pop-row" onClick={handleExportPdf}>
                    导出 PDF 文档
                  </button>
                </div>
              )}
            </div>
          </>
        }
      />

      <TableControls
        editor={editor}
        scrollContainerRef={editorScrollRef}
        disabled={sourceMode}
      />

      {/* Scrollable Writing Surface (Title + Folder + Remark scroll naturally with text!) */}
      <div
        ref={editorScrollRef}
        className={`editor-scroll img-size-${imageSize}`}
        onMouseDown={(e) => {
          if (sourceMode || !editor || e.button !== 0) return;
          const scroller = e.currentTarget;
          // Ignore scrollbar clicks
          const sRect = scroller.getBoundingClientRect();
          if (e.clientX >= sRect.left + scroller.clientWidth) return;
          const target = e.target as HTMLElement | null;
          if (!target) return;
          if (target.closest('.ProseMirror, .doc-header-inline, button, input, textarea, .table-ctrl')) return;
          e.preventDefault();
          const { lastChild } = editor.state.doc;
          const isContainerOrText =
            !lastChild ||
            lastChild.isTextblock ||
            lastChild.type.name === 'bulletList' ||
            lastChild.type.name === 'orderedList' ||
            lastChild.type.name === 'taskList' ||
            lastChild.type.name === 'blockquote';
          if (!isContainerOrText) {
            const endPos = editor.state.doc.content.size;
            editor.chain().insertContentAt(endPos, { type: 'paragraph' }).focus('end').run();
          } else {
            editor.chain().focus('end').run();
          }
        }}
      >
        <div className="editor-paper">
          <div className="doc-header-inline">
            <div className="doc-title-row">
              <input
                type="text"
                className="doc-title-input"
                value={title}
                placeholder="请输入标题..."
                onChange={(e) => {
                  setTitle(e.target.value);
                  scheduleSave();
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    if (sourceMode) {
                      sourceTextareaRef.current?.focus();
                    } else {
                      editor?.chain().focus('start').run();
                    }
                  }
                }}
                onBlur={() => {
                  if (dirtyRef.current) void flushSave();
                }}
              />
              <div
                className="doc-title-meta"
                data-role="doc-title-meta"
                aria-label="笔记时间记录（系统自动维护，不可编辑）"
              >
                <span>创建 {formatMetaDateTime(note.created_at)}</span>
                <span className="doc-meta-sep" aria-hidden="true">·</span>
                <span>更新 {formatMetaDateTime(note.updated_at)}</span>
              </div>
            </div>
          </div>

          {sourceMode ? (
            <div className="md-source-wrap">
              <div className="md-source-banner">
                Markdown 源码模式 · 按 {modCombo('/')} 返回排版视图 · {modCombo('S')} 保存
              </div>
              <textarea
                ref={sourceTextareaRef}
                className="md-source-editor"
                value={sourceText}
                spellCheck={false}
                placeholder="在此直接编辑 Markdown 源码……"
                onChange={(e) => {
                  const next = e.target.value;
                  sourceTextRef.current = next;
                  setSourceText(next);
                  setWordCount(next.replace(/\s+/g, '').length);
                  scheduleSave();
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Tab') {
                    e.preventDefault();
                    const el = e.currentTarget;
                    const start = el.selectionStart;
                    const end = el.selectionEnd;
                    const next = sourceTextRef.current.slice(0, start) + '  ' + sourceTextRef.current.slice(end);
                    sourceTextRef.current = next;
                    setSourceText(next);
                    scheduleSave();
                    window.requestAnimationFrame(() => {
                      el.selectionStart = el.selectionEnd = start + 2;
                    });
                  }
                }}
              />
            </div>
          ) : (
            <EditorContent editor={editor} />
          )}
        </div>
      </div>

      {/* Slim Bottom Status Bar */}
      <div className="editor-footer">
        <div className="footer-left">
          {syncStatus?.enabled ? (() => {
            const ms = typeof syncStatus.latencyMs === 'number' ? syncStatus.latencyMs : null;
            const msTone = ms === null ? '' : ms < 200 ? 'is-fast' : ms < 600 ? 'is-mid' : 'is-slow';
            const cls = syncStatus.lastError
              ? 'is-err'
              : syncStatus.syncing
                ? 'is-busy'
                : syncStatus.pendingPush
                  ? 'is-pending'
                  : 'is-ok';
            const label = syncStatus.lastError
              ? '云端离线'
              : syncStatus.syncing
                ? '云端同步中...'
                : syncStatus.pendingPush
                  ? '待推送至云端...'
                  : '云端已同步';
            return (
              <span
                className={`footer-sync-pill ${cls}`}
                title={
                  syncStatus.lastError
                    ? `云同步异常：${syncStatus.lastError}（本地文件安全）`
                    : syncStatus.lastSyncAt
                      ? `上次同步：${new Date(syncStatus.lastSyncAt).toLocaleTimeString('zh-CN', { hour12: false })}`
                      : undefined
                }
              >
                <span className="footer-sync-dot" />
                <span>{label}</span>
                {ms !== null && !syncStatus.lastError && !syncStatus.syncing && (
                  <span className={`footer-sync-ms ${msTone}`}>{ms} ms</span>
                )}
              </span>
            );
          })() : (
            <span className="footer-sync-pill is-off">
              <span className="footer-sync-dot" />
              <span>仅本地存储</span>
            </span>
          )}
        </div>
        <div className="footer-right">
          <span className={`save-badge is-${saveState}`}>
            {saveState === 'saved' && (
              <>
                <Check size={12} />
                <span>本地已保存 {savedTime}</span>
              </>
            )}
            {saveState === 'saving' && (
              <>
                <Loader2 size={12} className="spin" />
                <span>本地保存中...</span>
              </>
            )}
            {saveState === 'dirty' && <span>本地未保存</span>}
            {saveState === 'error' && (
              <>
                <AlertCircle size={12} />
                <span>本地保存失败</span>
              </>
            )}
          </span>
          <div className="img-size-toggle" title="全局图片显示尺寸（三档记忆）">
            <button
              type="button"
              className={imageSize === 'small' ? 'active' : ''}
              onClick={() => onImageSizeChange('small')}
            >
              小图
            </button>
            <button
              type="button"
              className={imageSize === 'medium' ? 'active' : ''}
              onClick={() => onImageSizeChange('medium')}
            >
              适中
            </button>
            <button
              type="button"
              className={imageSize === 'large' ? 'active' : ''}
              onClick={() => onImageSizeChange('large')}
            >
              大图
            </button>
          </div>
          <span className="footer-word-count">字数：{wordCount}</span>
        </div>
      </div>
    </div>
  );
};
