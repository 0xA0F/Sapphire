import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import { toggleHeader } from '@tiptap/pm/tables';
import {
  ArrowDownToLine,
  ArrowLeftToLine,
  ArrowRightToLine,
  ArrowUpToLine,
  Columns3,
  CornerDownLeft,
  Heading,
  Merge,
  Rows3,
  Split,
  Trash2,
} from 'lucide-react';

interface Props {
  editor: Editor | null;
  scrollContainerRef: React.RefObject<HTMLDivElement | null>;
  disabled?: boolean;
}

function insertParagraphAfterTable(editor: Editor) {
  const { state, view } = editor;
  const { $from } = state.selection;
  let tableDepth = -1;
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.name === 'table') {
      tableDepth = d;
      break;
    }
  }
  if (tableDepth < 0) return;

  const afterPos = $from.after(tableDepth);
  const nextNode = state.doc.nodeAt(afterPos);
  if (nextNode && nextNode.type.name === 'paragraph') {
    const tr = state.tr
      .setSelection(TextSelection.near(state.doc.resolve(afterPos + 1)))
      .scrollIntoView();
    view.dispatch(tr);
    editor.commands.focus();
    return;
  }

  const pType = state.schema.nodes.paragraph;
  if (!pType) return;
  const tr = state.tr.insert(afterPos, pType.create());
  tr.setSelection(TextSelection.create(tr.doc, afterPos + 1)).scrollIntoView();
  view.dispatch(tr);
  editor.commands.focus();
}

// Always toggles the FIRST row / FIRST column as header (new prosemirror-tables logic),
// instead of TipTap's deprecated "current row" behaviour.
function toggleFirstHeader(editor: Editor, kind: 'row' | 'column') {
  editor
    .chain()
    .focus()
    .command(({ state, dispatch }) => toggleHeader(kind)(state, dispatch))
    .run();
}

export const TableControls: React.FC<Props> = ({
  editor,
  scrollContainerRef,
  disabled = false,
}) => {
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number } | null>(null);
  const [clampedPos, setClampedPos] = useState<{ left: number; top: number } | null>(null);
  const ctxMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!editor || disabled) {
      setCtxMenu(null);
      setClampedPos(null);
      return;
    }
    const dom = editor.view.dom;
    const onContextMenu = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      const cell = target?.closest('td, th');
      if (!cell || !dom.contains(cell)) return;

      e.preventDefault();
      // Preserve multi-cell CellSelection when right-clicking an already selected cell
      if (!cell.classList.contains('selectedCell')) {
        const coords = editor.view.posAtCoords({ left: e.clientX, top: e.clientY });
        if (coords) {
          try {
            editor.commands.setTextSelection(coords.pos);
          } catch {
            // keep existing selection
          }
        }
      }
      setClampedPos({ left: Math.round(e.clientX), top: Math.round(e.clientY) });
      setCtxMenu({ x: Math.round(e.clientX), y: Math.round(e.clientY) });
    };
    dom.addEventListener('contextmenu', onContextMenu);
    return () => dom.removeEventListener('contextmenu', onContextMenu);
  }, [editor, disabled]);

  useLayoutEffect(() => {
    if (!ctxMenu || !ctxMenuRef.current) return;
    const r = ctxMenuRef.current.getBoundingClientRect();
    const left = Math.max(8, Math.min(window.innerWidth - r.width - 8, ctxMenu.x));
    const top = Math.max(8, Math.min(window.innerHeight - r.height - 8, ctxMenu.y));
    setClampedPos((prev) =>
      prev && prev.left === Math.round(left) && prev.top === Math.round(top)
        ? prev
        : { left: Math.round(left), top: Math.round(top) }
    );
  }, [ctxMenu]);

  useEffect(() => {
    if (!ctxMenu) return;
    const scroller = scrollContainerRef.current;
    const onDown = (e: MouseEvent) => {
      if (ctxMenuRef.current && !ctxMenuRef.current.contains(e.target as Node)) {
        setCtxMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCtxMenu(null);
    };
    const onScroll = () => setCtxMenu(null);
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    scroller?.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      scroller?.removeEventListener('scroll', onScroll);
    };
  }, [ctxMenu, scrollContainerRef]);

  if (!editor || disabled) return null;

  const inTable = editor.isActive('table');
  const canMerge = editor.can().mergeCells();
  const canSplit = editor.can().splitCell();

  const runAndClose = (fn: () => void) => {
    fn();
    setCtxMenu(null);
  };

  return (
    <>
      {inTable && (
        <div
          className="table-dock-bar"
          role="toolbar"
          aria-label="表格编辑工具栏"
          onMouseDown={(e) => e.preventDefault()}
        >
          <span className="table-dock-label">表格</span>
          <button
            type="button"
            className="tf-btn"
            title="在当前行上方插入一行"
            onClick={() => editor.chain().focus().addRowBefore().run()}
          >
            上方+行
          </button>
          <button
            type="button"
            className="tf-btn"
            title="在当前行下方插入一行"
            onClick={() => editor.chain().focus().addRowAfter().run()}
          >
            下方+行
          </button>
          <button
            type="button"
            className="tf-btn"
            title="删除当前行"
            onClick={() => editor.chain().focus().deleteRow().run()}
          >
            删行
          </button>

          <span className="tf-sep" />

          <button
            type="button"
            className="tf-btn"
            title="在当前列左侧插入一列"
            onClick={() => editor.chain().focus().addColumnBefore().run()}
          >
            左侧+列
          </button>
          <button
            type="button"
            className="tf-btn"
            title="在当前列右侧插入一列"
            onClick={() => editor.chain().focus().addColumnAfter().run()}
          >
            右侧+列
          </button>
          <button
            type="button"
            className="tf-btn"
            title="删除当前列"
            onClick={() => editor.chain().focus().deleteColumn().run()}
          >
            删列
          </button>

          <span className="tf-sep" />

          <button
            type="button"
            className="tf-btn"
            title="合并选中的单元格（拖拽跨格选中后可用）"
            disabled={!canMerge}
            onClick={() => editor.chain().focus().mergeCells().run()}
          >
            合并
          </button>
          <button
            type="button"
            className="tf-btn"
            title="拆分已合并的单元格"
            disabled={!canSplit}
            onClick={() => editor.chain().focus().splitCell().run()}
          >
            拆分
          </button>
          <button
            type="button"
            className="tf-btn"
            title="切换首行表头样式"
            onClick={() => toggleFirstHeader(editor, 'row')}
          >
            表头行
          </button>
          <button
            type="button"
            className="tf-btn"
            title="切换首列表头样式"
            onClick={() => toggleFirstHeader(editor, 'column')}
          >
            表头列
          </button>

          <span className="tf-sep" />

          <button
            type="button"
            className="tf-btn"
            title="在表格下方插入空行并跳出"
            onClick={() => insertParagraphAfterTable(editor)}
          >
            下方空行
          </button>
          <button
            type="button"
            className="tf-btn is-danger"
            title="删除整个表格"
            onClick={() => editor.chain().focus().deleteTable().run()}
          >
            删表
          </button>
        </div>
      )}

      {ctxMenu && clampedPos && (
        <div
          ref={ctxMenuRef}
          className="table-ctx-menu"
          role="menu"
          aria-label="表格右键菜单"
          style={{ left: `${clampedPos.left}px`, top: `${clampedPos.top}px` }}
          onMouseDown={(e) => e.preventDefault()}
        >
          <button
            type="button"
            className="table-ctx-item"
            role="menuitem"
            onClick={() => runAndClose(() => editor.chain().focus().addRowBefore().run())}
          >
            <ArrowUpToLine size={14} />
            <span>在上方插入行</span>
          </button>
          <button
            type="button"
            className="table-ctx-item"
            role="menuitem"
            onClick={() => runAndClose(() => editor.chain().focus().addRowAfter().run())}
          >
            <ArrowDownToLine size={14} />
            <span>在下方插入行</span>
          </button>
          <button
            type="button"
            className="table-ctx-item"
            role="menuitem"
            onClick={() => runAndClose(() => editor.chain().focus().deleteRow().run())}
          >
            <Rows3 size={14} />
            <span>删除当前行</span>
          </button>

          <div className="table-ctx-sep" />

          <button
            type="button"
            className="table-ctx-item"
            role="menuitem"
            onClick={() => runAndClose(() => editor.chain().focus().addColumnBefore().run())}
          >
            <ArrowLeftToLine size={14} />
            <span>在左侧插入列</span>
          </button>
          <button
            type="button"
            className="table-ctx-item"
            role="menuitem"
            onClick={() => runAndClose(() => editor.chain().focus().addColumnAfter().run())}
          >
            <ArrowRightToLine size={14} />
            <span>在右侧插入列</span>
          </button>
          <button
            type="button"
            className="table-ctx-item"
            role="menuitem"
            onClick={() => runAndClose(() => editor.chain().focus().deleteColumn().run())}
          >
            <Columns3 size={14} />
            <span>删除当前列</span>
          </button>

          <div className="table-ctx-sep" />

          <button
            type="button"
            className="table-ctx-item"
            role="menuitem"
            disabled={!canMerge}
            onClick={() => runAndClose(() => editor.chain().focus().mergeCells().run())}
          >
            <Merge size={14} />
            <span>合并选中单元格</span>
          </button>
          <button
            type="button"
            className="table-ctx-item"
            role="menuitem"
            disabled={!canSplit}
            onClick={() => runAndClose(() => editor.chain().focus().splitCell().run())}
          >
            <Split size={14} />
            <span>拆分单元格</span>
          </button>
          <button
            type="button"
            className="table-ctx-item"
            role="menuitem"
            onClick={() => runAndClose(() => toggleFirstHeader(editor, 'row'))}
          >
            <Heading size={14} />
            <span>切换表头行</span>
          </button>
          <button
            type="button"
            className="table-ctx-item"
            role="menuitem"
            onClick={() => runAndClose(() => toggleFirstHeader(editor, 'column'))}
          >
            <Heading size={14} />
            <span>切换表头列</span>
          </button>

          <div className="table-ctx-sep" />

          <button
            type="button"
            className="table-ctx-item"
            role="menuitem"
            onClick={() => runAndClose(() => insertParagraphAfterTable(editor))}
          >
            <CornerDownLeft size={14} />
            <span>在表格下方插入空行</span>
          </button>
          <button
            type="button"
            className="table-ctx-item is-danger"
            role="menuitem"
            onClick={() => runAndClose(() => editor.chain().focus().deleteTable().run())}
          >
            <Trash2 size={14} />
            <span>删除整个表格</span>
          </button>
        </div>
      )}
    </>
  );
};
