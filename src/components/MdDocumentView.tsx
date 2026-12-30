import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useEditor, EditorContent } from '@tiptap/react';
import { FileCode2, Save, FolderInput, RefreshCw, Check, CodeXml, Eye } from 'lucide-react';
import type { AiConfig, BrushModalRequest, ImageSizePreset, MediaViewportState, Note } from '../types';
import { api } from '../services/api';
import {
  deriveTitleFromMd,
  importMdHtmlAssets,
  markdownToTipTapHtml,
  stripLeadingDuplicateH1,
  tipTapHtmlToMarkdown,
} from '../services/markdown';
import { buildEditorExtensions, type NoteImageCallbacks } from '../editor/extensions';
import { EditorToolbar } from './EditorToolbar';
import { TableControls } from './TableControls';
import { modCombo } from '../utils/platform';

interface Props {
  filePath: string;
  fileName: string;
  baseDir: string;
  initialMarkdown: string;
  isActive?: boolean;
  imageSize: ImageSizePreset;
  lastHighlightColor: string;
  lastTextColor: string;
  aiConfig: AiConfig;
  onHighlightColorChange: (color: string) => void;
  onTextColorChange: (color: string) => void;
  onImageSizeChange: (size: ImageSizePreset) => void;
  onImportedToNotebook: (note: Note) => void;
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

export const MdDocumentView: React.FC<Props> = ({
  filePath,
  fileName,
  baseDir,
  initialMarkdown,
  isActive = true,
  imageSize,
  lastHighlightColor,
  lastTextColor,
  aiConfig,
  onHighlightColorChange,
  onTextColorChange,
  onImageSizeChange,
  onImportedToNotebook,
  onDirtyChange,
  onToast,
  onOpenAiSettings,
  onOpenLightbox,
  onOpenBrushModal,
}) => {
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [importing, setImporting] = useState(false);
  const [sourceMode, setSourceMode] = useState(false);
  const [sourceText, setSourceText] = useState('');
  const [lastSavedText, setLastSavedText] = useState('直接排版展示（非源码）');
  const [wordCount, setWordCount] = useState(0);
  const editorRef = useRef<ReturnType<typeof useEditor>>(null);
  const sourceTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const editorScrollRef = useRef<HTMLDivElement | null>(null);
  const loadingRef = useRef(false);
  const sourceModeRef = useRef(false);
  const sourceTextRef = useRef('');
  const isActiveRef = useRef(isActive);
  isActiveRef.current = isActive;
  sourceModeRef.current = sourceMode;
  sourceTextRef.current = sourceText;

  const initialHtml = useMemo(
    () =>
      markdownToTipTapHtml(initialMarkdown, {
        baseDir,
        rewriteImagesToLocalApi: true,
      }),
    [initialMarkdown, baseDir]
  );

  const openBrushForMd = useCallback(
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

      const markDirty = () => {
        setDirty(true);
        onDirtyChange(true);
      };

      if (info.drawingId) {
        onOpenBrushModal({
          targetKind: 'md',
          title: '编辑绘图',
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
                markDirty();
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
            markDirty();
          },
        });
      } else if (info.src) {
        const baseUrl = info.src.startsWith('/api/local-asset')
          ? info.src
          : info.src.split('?')[0];
        onOpenBrushModal({
          targetKind: 'md',
          title: '标注图片',
          mode: 'annotate-image',
          baseImageFileName: info.noteImg || '',
          baseImageUrl: baseUrl,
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
                  markDirty();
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
            markDirty();
          },
        });
      } else {
        const savedInsertPos = ed.state.selection.to;
        onOpenBrushModal({
          targetKind: 'md',
          title: '新建绘图',
          mode: 'new',
          initialViewport,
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
            markDirty();
          },
        });
      }
    },
    [onOpenBrushModal, onDirtyChange]
  );

  const onOpenLightboxRef = useRef(onOpenLightbox);
  onOpenLightboxRef.current = onOpenLightbox;
  const openBrushForMdRef = useRef(openBrushForMd);
  openBrushForMdRef.current = openBrushForMd;

  const imageCallbacks = useMemo<NoteImageCallbacks>(
    () => ({
      onOpenLightbox: (src, meta) =>
        onOpenLightboxRef.current(
          src,
          meta,
          meta.noteImg || meta.drawingId
            ? (vp) => openBrushForMdRef.current({ src, ...meta }, vp)
            : undefined
        ),
      onEditOrAnnotate: (info) => openBrushForMdRef.current(info),
    }),
    []
  );

  const extensions = useMemo(
    () => buildEditorExtensions(imageCallbacks, '正在以排版格式显示 Markdown 文档……'),
    []
  );

  const editor = useEditor({
    extensions,
    content: initialHtml,
    shouldRerenderOnTransaction: true,
    editorProps: {
      attributes: { class: 'ink-prose' },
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
      setDirty(true);
      onDirtyChange(true);
    },
  });

  editorRef.current = editor;

  useEffect(() => {
    if (!editor) return;
    loadingRef.current = true;
    editor.commands.setContent(initialHtml, { emitUpdate: false });
    editor.view.dispatch(
      editor.state.tr.setMeta('normalizeImgSplit', true).setMeta('addToHistory', false)
    );
    setWordCount(editor.getText().replace(/\s+/g, '').length);
    setDirty(false);
    onDirtyChange(false);
    setTimeout(() => {
      loadingRef.current = false;
    }, 20);
  }, [filePath, initialHtml]);

  const toggleSourceMode = useCallback(() => {
    const ed = editorRef.current;
    if (!ed) return;
    if (!sourceModeRef.current) {
      const md = tipTapHtmlToMarkdown(ed.getHTML(), {
        preserveOriginalRelativePaths: true,
        preserveRichImageAttrs: true,
      });
      sourceTextRef.current = md;
      setSourceText(md);
      sourceModeRef.current = true;
      setSourceMode(true);
      window.setTimeout(() => sourceTextareaRef.current?.focus(), 0);
    } else {
      const html = markdownToTipTapHtml(sourceTextRef.current, {
        baseDir,
        rewriteImagesToLocalApi: true,
      });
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
    }
  }, [baseDir]);

  const handleSaveBack = async () => {
    const ed = editorRef.current;
    if (!ed && !sourceModeRef.current) return;
    setSaving(true);
    try {
      const mdOut = sourceModeRef.current
        ? sourceTextRef.current
        : tipTapHtmlToMarkdown(ed!.getHTML(), {
            preserveOriginalRelativePaths: true,
            preserveRichImageAttrs: true,
          });
      await api.saveMdPath(filePath, mdOut);
      setDirty(false);
      onDirtyChange(false);
      const d = new Date();
      const pad = (n: number) => String(n).padStart(2, '0');
      setLastSavedText(`已写回原 .md (${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())})`);
      onToast('已保存到原 Markdown 文件');
    } catch (err: any) {
      onToast(`写回失败：${err?.message || '未知错误'}`);
    } finally {
      setSaving(false);
    }
  };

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
        void handleSaveBack();
      } else if (e.key === '/' && !e.shiftKey) {
        e.preventDefault();
        toggleSourceMode();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [filePath, toggleSourceMode]);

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

  const handleReload = async () => {
    try {
      const res = await api.openMdPath(filePath);
      const html = markdownToTipTapHtml(res.content, {
        baseDir: res.baseDir,
        rewriteImagesToLocalApi: true,
      });
      loadingRef.current = true;
      editorRef.current?.commands.setContent(html, { emitUpdate: false });
      setWordCount(editorRef.current?.getText().replace(/\s+/g, '').length || 0);
      setDirty(false);
      onDirtyChange(false);
      setTimeout(() => {
        loadingRef.current = false;
      }, 20);
      onToast('已从硬盘重新加载');
    } catch (err: any) {
      onToast(`重载失败：${err?.message || '未知错误'}`);
    }
  };

  const handleImportToNotebook = async () => {
    const ed = editorRef.current;
    if (!ed) return;
    setImporting(true);
    try {
      const noteTitle = deriveTitleFromMd(fileName, sourceModeRef.current ? sourceTextRef.current : initialMarkdown);
      const rawHtml = sourceModeRef.current
        ? markdownToTipTapHtml(sourceTextRef.current, { baseDir, rewriteImagesToLocalApi: true })
        : ed.getHTML();
      const importedHtml = stripLeadingDuplicateH1(
        await importMdHtmlAssets(rawHtml, baseDir, 'md_import'),
        noteTitle
      );
      const created = await api.createNote({
        folder_id: '',
        title: noteTitle,
        html: importedHtml,
        remark: `从 ${fileName} 导入`,
      });
      onToast(`已导入到笔记本：「${created.title}」`);
      onImportedToNotebook(created);
    } catch (err: any) {
      onToast(`导入失败：${err?.message || '未知错误'}`);
    } finally {
      setImporting(false);
    }
  };

  const handleInsertImages = async () => {
    const ed = editorRef.current;
    if (!ed) return;
    if (window.desktopBridge?.selectImagesDialog) {
      const uploaded = await window.desktopBridge.selectImagesDialog();
      if (!uploaded.length) return;
      const content: any[] = [];
      for (const u of uploaded) {
        content.push({ type: 'image', attrs: { src: u.url, noteImg: u.file_name, alt: '图片' } });
        content.push({ type: 'text', text: ' ' });
      }
      ed.chain().focus().insertContent(content).run();
      return;
    }
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.multiple = true;
    input.onchange = async () => {
      const files = Array.from(input.files || []);
      for (const f of files) {
        const res = await api.uploadImageFile(f, 'md_doc');
        ed.chain()
          .focus()
          .insertContent([
            { type: 'image', attrs: { src: res.url, noteImg: res.file_name, alt: f.name } },
            { type: 'text', text: ' ' },
          ])
          .run();
      }
    };
    input.click();
  };

  return (
    <div className="note-editor-shell is-md-view">
      <EditorToolbar
        editor={editor}
        lastHighlightColor={lastHighlightColor}
        lastTextColor={lastTextColor}
        aiConfig={aiConfig}
        onHighlightColorChange={onHighlightColorChange}
        onTextColorChange={onTextColorChange}
        onInsertImages={handleInsertImages}
        onOpenBrush={() => openBrushForMd({})}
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
            <span className="md-pill" title={filePath}>
              <FileCode2 size={12} />
              MD
            </span>
            <button
              type="button"
              className="fmt-btn"
              onClick={handleReload}
              title="从硬盘重新读取原文件"
            >
              <RefreshCw size={14} />
            </button>
            <button
              type="button"
              className="fmt-btn fmt-labeled"
              disabled={importing}
              onClick={handleImportToNotebook}
              title="把排版后的内容和本地图片一并导入当前笔记库（.md + 附件/）"
            >
              <FolderInput size={13} />
              <span>{importing ? '导入中' : '导入'}</span>
            </button>
            <button
              type="button"
              className={`fmt-btn fmt-labeled${dirty ? ' is-accent-btn' : ''}`}
              disabled={saving}
              onClick={handleSaveBack}
              title={`写回原 .md 文件 (${modCombo('S')})`}
            >
              <Save size={13} />
              <span>{saving ? '保存中' : '保存'}</span>
            </button>
          </>
        }
      />

      <TableControls
        editor={editor}
        scrollContainerRef={editorScrollRef}
        disabled={sourceMode}
      />

      <div
        ref={editorScrollRef}
        className={`editor-scroll img-size-${imageSize}`}
        onMouseDown={(e) => {
          if (sourceMode || !editor || e.button !== 0) return;
          const scroller = e.currentTarget;
          const sRect = scroller.getBoundingClientRect();
          if (e.clientX >= sRect.left + scroller.clientWidth) return;
          const target = e.target as HTMLElement | null;
          if (!target) return;
          if (target.closest('.ProseMirror, .md-inline-path, button, input, textarea, .table-ctrl')) return;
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
          <div className="md-inline-path" title={filePath}>
            <FileCode2 size={12} />
            <span>{filePath}</span>
          </div>
          {sourceMode ? (
            <div className="md-source-wrap">
              <div className="md-source-banner">
                Markdown 源码模式 · 按 {modCombo('/')} 返回排版视图 · {modCombo('S')} 写回原 .md
              </div>
              <textarea
                ref={sourceTextareaRef}
                className="md-source-editor"
                value={sourceText}
                spellCheck={false}
                onChange={(e) => {
                  const next = e.target.value;
                  sourceTextRef.current = next;
                  setSourceText(next);
                  setWordCount(next.replace(/\s+/g, '').length);
                  setDirty(true);
                  onDirtyChange(true);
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
                    setDirty(true);
                    onDirtyChange(true);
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

      <div className="editor-footer">
        <div className="footer-left">
          <span className="md-status">
            {dirty ? <span title={`按 ${modCombo('S')} 写回原 .md`}>未保存</span> : (
              <>
                <Check size={12} /> {lastSavedText}
              </>
            )}
          </span>
          <span className="footer-sep">·</span>
          <span>字数：{wordCount}</span>
        </div>
        <div className="img-size-toggle">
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
      </div>
    </div>
  );
};
