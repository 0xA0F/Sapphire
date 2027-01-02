import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/core';
import {
  Bold,
  Italic,
  Underline,
  Strikethrough,
  Eraser,
  Undo2,
  Redo2,
  Highlighter,
  ChevronDown,
  Baseline,
  List,
  ListOrdered,
  CheckSquare,
  Quote,
  Table2,
  Minus,
  Clock,
  ImagePlus,
  Code2,
  Sparkles,
} from 'lucide-react';
import type { AiConfig } from '../types';
import {
  DEFAULT_CUSTOM_HIGHLIGHT_COLORS,
  DEFAULT_CUSTOM_TEXT_COLORS,
  loadCustomColors,
  pushCustomColor,
} from '../editor/colorUtils';
import { ColorMatrixPopover } from './ColorMatrixPopover';
import { CanvasIcon } from './CanvasIcon';
import { AiAssistantPopover } from './AiAssistantPopover';
import { modCombo, modShiftCombo } from '../utils/platform';

interface Props {
  editor: Editor | null;
  lastHighlightColor: string;
  lastTextColor: string;
  aiConfig?: AiConfig;
  onHighlightColorChange: (color: string) => void;
  onTextColorChange: (color: string) => void;
  onInsertImages: () => void;
  onOpenBrush?: () => void;
  onOpenAiSettings?: () => void;
  onToast: (msg: string) => void;
  headingLevels?: number[];
  hideBrush?: boolean;
  hideAi?: boolean;
  hideTimestamp?: boolean;
  insertImageLabel?: string;
  insertImageTitle?: string;
  disabledFormatting?: boolean;
  rightSlot?: React.ReactNode;
}

const HEADING_OPTIONS: Record<number, { label: string; short: string; className: string }> = {
  1: { label: '一级标题 H1', short: 'H1', className: 'pop-h1' },
  2: { label: '二级标题 H2', short: 'H2', className: 'pop-h2' },
  3: { label: '三级标题 H3', short: 'H3', className: 'pop-h3' },
  4: { label: '四级标题 H4', short: 'H4', className: 'pop-h4' },
};

export const EditorToolbar: React.FC<Props> = ({
  editor,
  lastHighlightColor,
  lastTextColor,
  aiConfig,
  onHighlightColorChange,
  onTextColorChange,
  onInsertImages,
  onOpenBrush,
  onOpenAiSettings,
  onToast,
  headingLevels = [1, 2, 3],
  hideBrush = false,
  hideAi = false,
  hideTimestamp = false,
  insertImageLabel = '插图',
  insertImageTitle,
  disabledFormatting = false,
  rightSlot,
}) => {
  const [openMenu, setOpenMenu] = useState<'hl' | 'text' | 'heading' | 'table' | 'ai' | null>(null);
  const [aiSelection, setAiSelection] = useState<{ from: number; to: number; text: string }>({
    from: 0,
    to: 0,
    text: '',
  });
  const [hoverGrid, setHoverGrid] = useState<{ rows: number; cols: number }>({ rows: 0, cols: 0 });
  const [customRowsText, setCustomRowsText] = useState('3');
  const [customColsText, setCustomColsText] = useState('3');
  const [withHeaderRow, setWithHeaderRow] = useState(true);
  const [popoverShiftX, setPopoverShiftX] = useState(0);
  const [customHlColors, setCustomHlColors] = useState<string[]>(() =>
    loadCustomColors('sapphire_custom_hl_colors', DEFAULT_CUSTOM_HIGHLIGHT_COLORS)
  );
  const [customTextColors, setCustomTextColors] = useState<string[]>(() =>
    loadCustomColors('sapphire_custom_text_colors', DEFAULT_CUSTOM_TEXT_COLORS)
  );
  const savedSelRef = useRef<{ from: number; to: number } | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  const closeMenu = useCallback(() => {
    setOpenMenu(null);
    savedSelRef.current = null;
    setPopoverShiftX(0);
  }, []);

  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        closeMenu();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeMenu();
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [closeMenu]);

  useLayoutEffect(() => {
    if (!openMenu || openMenu === 'heading' || !popoverRef.current || window.innerWidth < 600) {
      setPopoverShiftX(0);
      return;
    }
    const el = popoverRef.current;
    // Measure natural unshifted position relative to anchor
    el.style.transform = '';
    const r = el.getBoundingClientRect();
    let shift = 0;
    if (r.right > window.innerWidth - 12) {
      shift = Math.round(window.innerWidth - 12 - r.right);
    }
    if (r.left + shift < 8) {
      shift += Math.round(8 - (r.left + shift));
    }
    setPopoverShiftX(shift);
  }, [openMenu]);

  if (!editor) return null;

  const captureSelection = () => {
    const { from, to } = editor.state.selection;
    savedSelRef.current = { from, to };
  };

  const captureAiSelection = () => {
    const { from, to } = editor.state.selection;
    const text = from < to ? editor.state.doc.textBetween(from, to, '\n').trim() : '';
    setAiSelection({ from, to, text });
  };

  const restoreSelectionChain = (refocus = true) => {
    const chain = refocus ? editor.chain().focus() : editor.chain();
    if (!editor.isFocused && savedSelRef.current) {
      const maxPos = editor.state.doc.content.size;
      const from = Math.max(0, Math.min(maxPos, savedSelRef.current.from));
      const to = Math.max(0, Math.min(maxPos, savedSelRef.current.to));
      chain.setTextSelection({ from, to });
    }
    return chain;
  };

  const applyHighlight = (color: string, refocus = true) => {
    onHighlightColorChange(color);
    // SmartHighlight renders readable contrast text color directly on <mark>, never polluting text color marks
    restoreSelectionChain(refocus).setHighlight({ color }).run();
  };

  const clearHighlight = () => {
    restoreSelectionChain(true).unsetHighlight().run();
    closeMenu();
  };

  const applyTextColor = (color: string, refocus = true) => {
    onTextColorChange(color);
    restoreSelectionChain(refocus).setColor(color).run();
  };

  // CRITICAL (Spec Pitfall #2): Clearing text color ONLY removes color, NEVER bold/italic/highlight!
  const clearTextColorOnly = () => {
    restoreSelectionChain(true).unsetColor().run();
    closeMenu();
  };

  const parseDim = (raw: string, max: number, fallback = 3) => {
    const n = parseInt(raw, 10);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(1, Math.min(max, n));
  };

  const insertTimestamp = () => {
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())} `;
    editor.chain().focus().insertContent(stamp).run();
  };

  const insertTableWithTrailingSpace = (rows: number, cols: number, header: boolean) => {
    const safeRows = Math.max(1, Math.min(20, Math.round(rows) || 1));
    const safeCols = Math.max(1, Math.min(12, Math.round(cols) || 1));
    editor.chain().focus().insertTable({ rows: safeRows, cols: safeCols, withHeaderRow: header }).run();
    // Ensure there is always a clickable paragraph below a table inserted at the end of the doc
    const { doc } = editor.state;
    if (doc.lastChild && doc.lastChild.type.name === 'table' && editor.state.schema.nodes.paragraph) {
      const tr = editor.state.tr
        .insert(doc.content.size, editor.state.schema.nodes.paragraph.create())
        .setMeta('addToHistory', false);
      editor.view.dispatch(tr);
    }
    closeMenu();
    setHoverGrid({ rows: 0, cols: 0 });
  };

  const activeHeadingLevel = headingLevels.find((lvl) =>
    editor.isActive('heading', { level: lvl })
  );
  const currentHeadingLabel = activeHeadingLevel
    ? HEADING_OPTIONS[activeHeadingLevel]?.short || `H${activeHeadingLevel}`
    : editor.isActive('heading', { level: 1 })
      ? 'H1'
      : editor.isActive('heading', { level: 2 })
        ? 'H2'
        : editor.isActive('heading', { level: 3 })
          ? 'H3'
          : editor.isActive('heading', { level: 4 })
            ? 'H4'
            : '正文';

  return (
    <div className="editor-toolbar" ref={barRef}>
      <div
        className={`tb-fmt-section${disabledFormatting ? ' is-disabled' : ''}`}
        aria-disabled={disabledFormatting || undefined}
      >
      {/* Undo / Redo */}
      <div className="tb-group">
        <button
          type="button"
          className="fmt-btn"
          title={`撤销 (${modCombo('Z')})`}
          disabled={!editor.can().undo()}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().undo().run()}
        >
          <Undo2 size={15} />
        </button>
        <button
          type="button"
          className="fmt-btn"
          title={`重做 (${modShiftCombo('Z')})`}
          disabled={!editor.can().redo()}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().redo().run()}
        >
          <Redo2 size={15} />
        </button>
      </div>

      <span className="tb-divider" />

      {/* Block Heading selector */}
      <div className="tb-group tb-dropdown-wrap">
        <button
          type="button"
          className="fmt-btn fmt-select"
          title="段落与标题"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => setOpenMenu(openMenu === 'heading' ? null : 'heading')}
        >
          <span>{currentHeadingLabel}</span>
          <ChevronDown size={13} />
        </button>
        {openMenu === 'heading' && (
          <div className="tb-popover heading-popover" onMouseDown={(e) => e.preventDefault()}>
            <button
              type="button"
              className={`pop-row${editor.isActive('paragraph') ? ' active' : ''}`}
              onClick={() => {
                editor.chain().focus().setParagraph().run();
                setOpenMenu(null);
              }}
            >
              正文
            </button>
            {headingLevels.map((lvl) => {
              const meta = HEADING_OPTIONS[lvl];
              if (!meta) return null;
              return (
                <button
                  key={lvl}
                  type="button"
                  className={`pop-row ${meta.className}${editor.isActive('heading', { level: lvl }) ? ' active' : ''}`}
                  onClick={() => {
                    editor.chain().focus().toggleHeading({ level: lvl as 1 | 2 | 3 | 4 }).run();
                    setOpenMenu(null);
                  }}
                >
                  {meta.label}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <span className="tb-divider" />

      {/* Basic marks */}
      <div className="tb-group">
        <button
          type="button"
          className={`fmt-btn${editor.isActive('bold') ? ' active' : ''}`}
          title={`加粗 (${modCombo('B')})`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().toggleBold().run()}
        >
          <Bold size={15} />
        </button>
        <button
          type="button"
          className={`fmt-btn${editor.isActive('italic') ? ' active' : ''}`}
          title={`斜体 (${modCombo('I')})`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().toggleItalic().run()}
        >
          <Italic size={15} />
        </button>
        <button
          type="button"
          className={`fmt-btn${editor.isActive('underline') ? ' active' : ''}`}
          title={`下划线 (${modCombo('U')})`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().toggleUnderline().run()}
        >
          <Underline size={15} />
        </button>
        <button
          type="button"
          className={`fmt-btn${editor.isActive('strike') ? ' active' : ''}`}
          title="删除线"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().toggleStrike().run()}
        >
          <Strikethrough size={15} />
        </button>
        <button
          type="button"
          className={`fmt-btn${editor.isActive('code') ? ' active' : ''}`}
          title="行内标注"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().toggleCode().run()}
        >
          <Code2 size={15} />
        </button>
      </div>

      <span className="tb-divider" />

      {/* Smart Highlighter Split Button */}
      <div className="tb-group tb-dropdown-wrap">
        <div className="split-btn">
          <button
            type="button"
            className="fmt-btn split-main"
            title="荧光笔高亮（点一下直接用上次颜色）"
            onMouseDown={(e) => {
              e.preventDefault();
              captureSelection();
            }}
            onClick={() => applyHighlight(lastHighlightColor)}
          >
            <Highlighter size={15} />
            <span className="color-bar" style={{ background: lastHighlightColor }} />
          </button>
          <button
            type="button"
            className="fmt-btn split-arrow"
            title="选择荧光笔颜色"
            onMouseDown={(e) => {
              e.preventDefault();
              captureSelection();
            }}
            onClick={() => setOpenMenu(openMenu === 'hl' ? null : 'hl')}
          >
            <ChevronDown size={12} />
          </button>
        </div>

        {openMenu === 'hl' && (
          <ColorMatrixPopover
            ref={popoverRef}
            className="tb-popover color-matrix-popover"
            style={popoverShiftX ? { transform: `translateX(${popoverShiftX}px)` } : undefined}
            selectedColor={lastHighlightColor}
            customColors={customHlColors}
            customLabel="自定义高亮颜色"
            clearTitle="清除荧光笔高亮"
            onSelectColor={(hex) => {
              applyHighlight(hex, true);
              closeMenu();
            }}
            onPreviewCustomColor={(hex) => applyHighlight(hex, false)}
            onCommitCustomColor={(hex) => {
              applyHighlight(hex, true);
              setCustomHlColors(
                pushCustomColor('sapphire_custom_hl_colors', hex, DEFAULT_CUSTOM_HIGHLIGHT_COLORS)
              );
            }}
            onClear={clearHighlight}
            onBeforeNativePicker={() => {
              if (!savedSelRef.current) captureSelection();
            }}
          />
        )}
      </div>

      {/* Text Color Split Button */}
      <div className="tb-group tb-dropdown-wrap">
        <div className="split-btn">
          <button
            type="button"
            className="fmt-btn split-main"
            title="文字颜色（点一下直接用上次颜色）"
            onMouseDown={(e) => {
              e.preventDefault();
              captureSelection();
            }}
            onClick={() => applyTextColor(lastTextColor)}
          >
            <Baseline size={15} />
            <span className="color-bar" style={{ background: lastTextColor }} />
          </button>
          <button
            type="button"
            className="fmt-btn split-arrow"
            title="选择文字颜色"
            onMouseDown={(e) => {
              e.preventDefault();
              captureSelection();
            }}
            onClick={() => setOpenMenu(openMenu === 'text' ? null : 'text')}
          >
            <ChevronDown size={12} />
          </button>
        </div>

        {openMenu === 'text' && (
          <ColorMatrixPopover
            ref={popoverRef}
            className="tb-popover color-matrix-popover"
            style={popoverShiftX ? { transform: `translateX(${popoverShiftX}px)` } : undefined}
            selectedColor={lastTextColor}
            customColors={customTextColors}
            customLabel="自定义文字颜色"
            clearTitle="还原默认文字颜色（不影响加粗与高亮）"
            onSelectColor={(hex) => {
              applyTextColor(hex, true);
              closeMenu();
            }}
            onPreviewCustomColor={(hex) => applyTextColor(hex, false)}
            onCommitCustomColor={(hex) => {
              applyTextColor(hex, true);
              setCustomTextColors(
                pushCustomColor('sapphire_custom_text_colors', hex, DEFAULT_CUSTOM_TEXT_COLORS)
              );
            }}
            onClear={clearTextColorOnly}
            onBeforeNativePicker={() => {
              if (!savedSelRef.current) captureSelection();
            }}
          />
        )}
      </div>

      <button
        type="button"
        className="fmt-btn"
        title="清除全部格式"
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => editor.chain().focus().unsetAllMarks().clearNodes().run()}
      >
        <Eraser size={15} />
      </button>

      <span className="tb-divider" />

      {/* Lists, Quote, Table, HR, Timestamp */}
      <div className="tb-group">
        <button
          type="button"
          className={`fmt-btn${editor.isActive('bulletList') ? ' active' : ''}`}
          title="无序列表"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().toggleBulletList().run()}
        >
          <List size={15} />
        </button>
        <button
          type="button"
          className={`fmt-btn${editor.isActive('orderedList') ? ' active' : ''}`}
          title="编号列表"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().toggleOrderedList().run()}
        >
          <ListOrdered size={15} />
        </button>
        <button
          type="button"
          className={`fmt-btn${editor.isActive('taskList') ? ' active' : ''}`}
          title="待办勾选列表"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().toggleTaskList().run()}
        >
          <CheckSquare size={15} />
        </button>
        <button
          type="button"
          className={`fmt-btn${editor.isActive('blockquote') ? ' active' : ''}`}
          title="引用块"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().toggleBlockquote().run()}
        >
          <Quote size={15} />
        </button>
        <div className="tb-dropdown-wrap">
          <button
            type="button"
            className={`fmt-btn${editor.isActive('table') || openMenu === 'table' ? ' active' : ''}`}
            data-role="insert-table-btn"
            title="插入表格（选择行列）"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setHoverGrid({ rows: 0, cols: 0 });
              setOpenMenu(openMenu === 'table' ? null : 'table');
            }}
          >
            <Table2 size={15} />
          </button>

          {openMenu === 'table' && (
            <div
              ref={popoverRef}
              className="tb-popover table-picker-popover"
              style={popoverShiftX ? { transform: `translateX(${popoverShiftX}px)` } : undefined}
              role="dialog"
              aria-label="插入表格"
              onMouseDown={(e) => {
                if ((e.target as HTMLElement).tagName !== 'INPUT') e.preventDefault();
              }}
            >
              <div className="table-picker-head">
                <span className="table-picker-title">插入表格</span>
                <span className="table-grid-size" data-role="table-grid-size">
                  {hoverGrid.rows || parseDim(customRowsText, 20)} × {hoverGrid.cols || parseDim(customColsText, 12)}
                </span>
              </div>

              <div
                className="table-grid-matrix"
                onMouseLeave={() => setHoverGrid({ rows: 0, cols: 0 })}
              >
                {Array.from({ length: 8 }, (_, rIdx) => {
                  const r = rIdx + 1;
                  return Array.from({ length: 8 }, (_, cIdx) => {
                    const c = cIdx + 1;
                    const active =
                      hoverGrid.rows > 0 && r <= hoverGrid.rows && c <= hoverGrid.cols;
                    return (
                      <button
                        key={`${r}-${c}`}
                        type="button"
                        className={`table-grid-cell${active ? ' active' : ''}`}
                        data-grid-row={r}
                        data-grid-col={c}
                        title={`${r} 行 × ${c} 列`}
                        onMouseEnter={() => {
                          setHoverGrid({ rows: r, cols: c });
                          setCustomRowsText(String(r));
                          setCustomColsText(String(c));
                        }}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => insertTableWithTrailingSpace(r, c, withHeaderRow)}
                      />
                    );
                  });
                })}
              </div>

              <div className="table-picker-custom">
                <div className="table-dim-fields">
                  <input
                    type="number"
                    className="table-dim-input"
                    data-role="table-custom-rows"
                    min={1}
                    max={20}
                    value={customRowsText}
                    aria-label="行数"
                    onChange={(e) => setCustomRowsText(e.target.value)}
                    onBlur={() => setCustomRowsText(String(parseDim(customRowsText, 20, 3)))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        insertTableWithTrailingSpace(
                          parseDim(customRowsText, 20, 3),
                          parseDim(customColsText, 12, 3),
                          withHeaderRow
                        );
                      }
                    }}
                  />
                  <span className="table-dim-x">×</span>
                  <input
                    type="number"
                    className="table-dim-input"
                    data-role="table-custom-cols"
                    min={1}
                    max={12}
                    value={customColsText}
                    aria-label="列数"
                    onChange={(e) => setCustomColsText(e.target.value)}
                    onBlur={() => setCustomColsText(String(parseDim(customColsText, 12, 3)))}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        insertTableWithTrailingSpace(
                          parseDim(customRowsText, 20, 3),
                          parseDim(customColsText, 12, 3),
                          withHeaderRow
                        );
                      }
                    }}
                  />
                  <label className="table-header-chk" title="首行设为表头样式">
                    <input
                      type="checkbox"
                      data-role="table-header-toggle"
                      checked={withHeaderRow}
                      onChange={(e) => setWithHeaderRow(e.target.checked)}
                    />
                    <span>表头</span>
                  </label>
                </div>
                <button
                  type="button"
                  className="table-custom-btn"
                  data-role="table-custom-insert"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() =>
                    insertTableWithTrailingSpace(
                      parseDim(customRowsText, 20, 3),
                      parseDim(customColsText, 12, 3),
                      withHeaderRow
                    )
                  }
                >
                  插入
                </button>
              </div>
            </div>
          )}
        </div>
        <button
          type="button"
          className="fmt-btn"
          title="分割线"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => editor.chain().focus().setHorizontalRule().run()}
        >
          <Minus size={15} />
        </button>
        {!hideTimestamp && (
          <button
            type="button"
            className="fmt-btn"
            title="插入当前日期时间"
            onMouseDown={(e) => e.preventDefault()}
            onClick={insertTimestamp}
          >
            <Clock size={15} />
          </button>
        )}
      </div>

      <span className="tb-divider" />

      {/* Insert Image, Native MacBrush Studio & AI Writing Assistant */}
      <div className="tb-group tb-group-pills">
        <button
          type="button"
          className="fmt-btn fmt-labeled"
          title={insertImageTitle || `插入本地图片（也支持直接 ${modCombo('V')} 粘贴多张截图并排显示）`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={onInsertImages}
        >
          <ImagePlus size={15} />
          <span>{insertImageLabel}</span>
        </button>
        {!hideBrush && onOpenBrush && (
          <button
            type="button"
            className="fmt-btn fmt-labeled is-brush"
            title="打开内置 MacBrush 画板绘制并插入（双击绘图可随时修改）"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onOpenBrush}
          >
            <CanvasIcon size={15} />
            <span>绘图</span>
          </button>
        )}
        {!hideAi && aiConfig && onOpenAiSettings && (
          <div className="tb-dropdown-wrap">
            <button
              type="button"
              className={`fmt-btn fmt-labeled is-ai${openMenu === 'ai' ? ' active' : ''}`}
              data-role="ai-toolbar-btn"
              title="AI 写作助手（选中文字后点击，可润色、重写、精简、翻译等）"
              onMouseDown={(e) => {
                e.preventDefault();
                captureAiSelection();
              }}
              onClick={() => {
                if (openMenu === 'ai') {
                  closeMenu();
                } else {
                  captureAiSelection();
                  setOpenMenu('ai');
                }
              }}
            >
              <Sparkles size={14} />
              <span>AI</span>
            </button>

            {openMenu === 'ai' && (
              <AiAssistantPopover
                ref={popoverRef}
                editor={editor}
                aiConfig={aiConfig}
                selection={aiSelection}
                style={popoverShiftX ? { transform: `translateX(${popoverShiftX}px)` } : undefined}
                onOpenAiSettings={onOpenAiSettings}
                onClose={closeMenu}
                onToast={onToast}
              />
            )}
          </div>
        )}
      </div>

      </div>

      {rightSlot && <div className="toolbar-right-slot">{rightSlot}</div>}
    </div>
  );
};
