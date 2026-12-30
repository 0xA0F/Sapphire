import { Extension, mergeAttributes } from '@tiptap/core';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import type { Node as PMNode, Schema } from '@tiptap/pm/model';
import StarterKit from '@tiptap/starter-kit';
import Highlight from '@tiptap/extension-highlight';
import Image from '@tiptap/extension-image';
import { TextStyle, Color } from '@tiptap/extension-text-style';
import { Table, TableRow, TableCell, TableHeader } from '@tiptap/extension-table';
import { TaskList, TaskItem } from '@tiptap/extension-list';
import Placeholder from '@tiptap/extension-placeholder';
import { ReactNodeViewRenderer } from '@tiptap/react';
import { getContrastTextColor } from './colorUtils';
import { NoteImageNodeView } from '../components/NoteImageNodeView';
import { modCombo } from '../utils/platform';

/**
 * 1. SmartHighlight (Spec Pitfall #5):
 *    Automatically assigns readable dark (#1f2328) or white (#ffffff) text color
 *    using exact luminance formula: 0.299R + 0.587G + 0.114B > 145
 */
export const SmartHighlight = Highlight.extend({
  name: 'highlight',
  renderHTML({ HTMLAttributes }) {
    // TipTap multicolor Highlight always renders `style="background-color: X; color: inherit"`,
    // so extract style first to avoid concatenating duplicate background-color / color declarations.
    const { style: rawStyle, ...restAttrs } = HTMLAttributes;
    const styleStr = typeof rawStyle === 'string' ? rawStyle : '';
    const styleBg = /background-color:\s*([^;]+)/i.exec(styleStr)?.[1]?.trim() || '';
    const bg =
      (restAttrs['data-color'] as string) || styleBg || (styleStr ? '' : '#fef08a');
    if (bg) {
      const fg = getContrastTextColor(bg);
      return [
        'mark',
        mergeAttributes(this.options.HTMLAttributes, restAttrs, {
          style: `background-color: ${bg}; color: ${fg}; border-radius: 3px; padding: 0 2px;`,
        }),
        0,
      ];
    }
    return ['mark', mergeAttributes(this.options.HTMLAttributes, HTMLAttributes), 0];
  },
}).configure({
  multicolor: true,
});

/**
 * 2a. PreserveEmptyTaskItemOnEnter:
 *     When a user clicks the 待办 (TaskList) button and immediately hits Enter
 *     on the sole empty task item, keep the first checkbox and insert a second
 *     checkbox line below instead of immediately deleting the checkbox.
 *     (Hitting Enter on an empty trailing item when there are >= 2 items still
 *     exits the list normally, and Backspace still removes the empty item.)
 */
export const PreserveEmptyTaskItemOnEnter = Extension.create({
  name: 'preserveEmptyTaskItemOnEnter',
  priority: 120,
  addKeyboardShortcuts() {
    return {
      Enter: ({ editor }) => {
        const { state } = editor;
        const { $from, empty } = state.selection;
        if (!empty) return false;
        if ($from.parent.type.name !== 'paragraph') return false;
        if ($from.parent.content.size !== 0) return false;
        if ($from.depth < 3) return false;

        const taskItemNode = $from.node($from.depth - 1);
        const taskListNode = $from.node($from.depth - 2);
        if (taskItemNode.type.name !== 'taskItem' || taskItemNode.childCount !== 1) {
          return false;
        }
        if (taskListNode.type.name !== 'taskList' || taskListNode.childCount !== 1) {
          return false;
        }

        const insertPos = $from.after($from.depth - 1);
        const newTaskItem = state.schema.nodes.taskItem.create(
          { checked: false },
          state.schema.nodes.paragraph.create()
        );
        const tr = state.tr.insert(insertPos, newTaskItem);
        tr.setSelection(TextSelection.create(tr.doc, insertPos + 2))
          .setStoredMarks([])
          .scrollIntoView();
        editor.view.dispatch(tr);
        return true;
      },
    };
  },
});

/**
 * 2. ResetMarksOnEnter (Spec Pitfall #1):
 *    Prevents bold/red/highlight at the end of a paragraph OR list item from bleeding onto the next new empty line.
 *    Uses splitListItem inside listItem/taskItem so lists NEVER break into orphan <p> tags!
 */
export const ResetMarksOnEnter = Extension.create({
  name: 'resetMarksOnEnter',
  priority: 100,
  addKeyboardShortcuts() {
    return {
      Enter: ({ editor }) => {
        const { state } = editor;
        const { $from, empty } = state.selection;
        if (!empty) return false;
        if ($from.parent.type.name !== 'paragraph') return false;
        const atEnd = $from.parentOffset === $from.parent.content.size;
        if (!atEnd) return false;
        const hadMarks =
          Boolean(state.storedMarks && state.storedMarks.length > 0) ||
          $from.marks().length > 0;
        if (!hadMarks) return false;

        // Inside a bullet/ordered/task list item: split the list item properly instead of splitBlock!
        const grandParent = $from.depth >= 2 ? $from.node($from.depth - 1) : null;
        if (grandParent && (grandParent.type.name === 'listItem' || grandParent.type.name === 'taskItem')) {
          const ok = editor.commands.splitListItem(grandParent.type.name);
          if (ok) {
            editor.view.dispatch(editor.view.state.tr.setStoredMarks([]));
            return true;
          }
          return false;
        }

        const ok = editor.commands.splitBlock({ keepMarks: false });
        if (ok) {
          editor.view.dispatch(editor.view.state.tr.setStoredMarks([]));
          return true;
        }
        return false;
      },
    };
  },
});

/**
 * 2b. ListTabIndent:
 *     Supports Tab / Shift+Tab indentation inside bullet, ordered, and task lists.
 */
export const ListTabIndent = Extension.create({
  name: 'listTabIndent',
  priority: 100,
  addKeyboardShortcuts() {
    return {
      Tab: ({ editor }) => {
        if (editor.isActive('taskItem')) return editor.commands.sinkListItem('taskItem');
        if (editor.isActive('listItem')) return editor.commands.sinkListItem('listItem');
        return false;
      },
      'Shift-Tab': ({ editor }) => {
        if (editor.isActive('taskItem')) return editor.commands.liftListItem('taskItem');
        if (editor.isActive('listItem')) return editor.commands.liftListItem('listItem');
        return false;
      },
    };
  },
});

export interface NoteImageCallbacks {
  onOpenLightbox: (
    src: string,
    meta: { pos?: number; noteImg?: string; drawingId?: string; alt?: string }
  ) => void;
  onEditOrAnnotate: (info: {
    pos?: number;
    src: string;
    noteImg?: string;
    drawingId?: string;
    alt?: string;
  }) => void;
}

/**
 * 3. NoteImage (Core custom inline image + MacBrush drawing node):
 *    - inline: true => paste screenshot, space, paste another => natural SIDE-BY-SIDE row!
 *    - draggable: true => drag between two side-by-side images to reorder them!
 *    - React NodeView => hover buttons (放大 / 标注 or 编辑绘图 / 还原尺寸) + bottom-right resize handle!
 */
export function createNoteImageExtension(callbacks: NoteImageCallbacks) {
  return Image.extend({
    name: 'image',
    inline: true,
    group: 'inline',
    draggable: true,
    addOptions() {
      return {
        ...this.parent?.(),
        inline: true,
        allowBase64: true,
        HTMLAttributes: {},
        callbacks,
      } as any;
    },
    addAttributes() {
      return {
        ...this.parent?.(),
        noteImg: {
          default: null,
          parseHTML: (el) => el.getAttribute('data-note-img'),
          renderHTML: (attrs) => (attrs.noteImg ? { 'data-note-img': attrs.noteImg } : {}),
        },
        drawingId: {
          default: null,
          parseHTML: (el) => el.getAttribute('data-drawing-id'),
          renderHTML: (attrs) => (attrs.drawingId ? { 'data-drawing-id': attrs.drawingId } : {}),
        },
        origSrc: {
          default: null,
          parseHTML: (el) => el.getAttribute('data-orig-src'),
          renderHTML: (attrs) => (attrs.origSrc ? { 'data-orig-src': attrs.origSrc } : {}),
        },
        customWidth: {
          default: null,
          parseHTML: (el) => {
            const w = el.getAttribute('data-width');
            return w ? Number(w) : null;
          },
          renderHTML: (attrs) =>
            attrs.customWidth ? { 'data-width': String(attrs.customWidth) } : {},
        },
      };
    },
    addNodeView() {
      return ReactNodeViewRenderer(NoteImageNodeView);
    },
  });
}

/**
 * 3. SeparateTextAndImageRows:
 *    Fixes Chromium's tall ::selection bar bug when text and tall inline-block images/drawings
 *    share the same <p> line box.
 *    - Paragraphs containing ONLY images + whitespace (e.g. [img1] [img2] [img3]) stay UNTOUCHED
 *      so consecutive screenshots/drawings remain side-by-side on the exact same row!
 *    - Paragraphs mixing non-whitespace text AND images are cleanly split into separate <p> rows
 *      while keeping adjacent images grouped together and preserving cursor position.
 *    - Protects Chinese/CJK IME composition: never splits while composing.
 */
const splitPluginKey = new PluginKey('separateTextAndImageRows');

function isWhitespaceOnlyText(node: PMNode): boolean {
  return node.isText && !/\S/.test(node.text || '');
}

function paragraphNeedsSplit(node: PMNode): boolean {
  if (node.type.name !== 'paragraph') return false;
  let hasImage = false;
  let hasNonWsText = false;
  node.forEach((child) => {
    if (child.type.name === 'image') hasImage = true;
    else if (child.isText && /\S/.test(child.text || '')) hasNonWsText = true;
    else if (child.type.name === 'hardBreak') return;
  });
  return hasImage && hasNonWsText;
}

function trimEdgeWhitespace(nodes: PMNode[], schema: Schema, trimStart: boolean, trimEnd: boolean): PMNode[] {
  const out = [...nodes];
  if (trimStart) {
    while (out.length > 0) {
      const first = out[0];
      if (isWhitespaceOnlyText(first)) {
        out.shift();
        continue;
      }
      if (first.isText && first.text) {
        const trimmed = first.text.replace(/^\s+/, '');
        if (trimmed !== first.text) {
          out[0] = schema.text(trimmed, first.marks);
        }
      }
      break;
    }
  }
  if (trimEnd) {
    while (out.length > 0) {
      const last = out[out.length - 1];
      if (isWhitespaceOnlyText(last)) {
        out.pop();
        continue;
      }
      if (last.isText && last.text) {
        const trimmed = last.text.replace(/\s+$/, '');
        if (trimmed !== last.text) {
          out[out.length - 1] = schema.text(trimmed, last.marks);
        }
      }
      break;
    }
  }
  return out;
}

function splitMixedParagraph(node: PMNode, schema: Schema): PMNode[] | null {
  const children: PMNode[] = [];
  node.forEach((c) => children.push(c));
  if (children.length === 0) return null;

  type Run = { kind: 'text' | 'image'; nodes: PMNode[] };
  const runs: Run[] = [];

  for (let i = 0; i < children.length; i++) {
    const child = children[i];
    if (child.type.name === 'image') {
      const prev = runs[runs.length - 1];
      if (prev && prev.kind === 'image') {
        prev.nodes.push(child);
      } else {
        runs.push({ kind: 'image', nodes: [child] });
      }
      continue;
    }

    if (isWhitespaceOnlyText(child)) {
      // Keep whitespace between two adjacent images inside the image run so side-by-side images stay grouped!
      const prev = runs[runs.length - 1];
      const next = children[i + 1];
      if (prev && prev.kind === 'image' && next && next.type.name === 'image') {
        prev.nodes.push(child);
        continue;
      }
      if (prev && prev.kind === 'text') {
        prev.nodes.push(child);
      } else if (next && next.type.name !== 'image') {
        runs.push({ kind: 'text', nodes: [child] });
      }
      continue;
    }

    // Non-whitespace text or inline non-image node (e.g. hardBreak)
    const prev = runs[runs.length - 1];
    if (prev && prev.kind === 'text') {
      prev.nodes.push(child);
    } else {
      runs.push({ kind: 'text', nodes: [child] });
    }
  }

  const pType = schema.nodes.paragraph;
  if (!pType || runs.length <= 1) return null;

  const built: PMNode[] = [];
  for (const run of runs) {
    const cleaned =
      run.kind === 'text'
        ? trimEdgeWhitespace(run.nodes, schema, true, true)
        : trimEdgeWhitespace(run.nodes, schema, true, true);
    if (cleaned.length === 0) continue;
    built.push(pType.create(node.attrs, cleaned));
  }
  return built.length > 1 ? built : null;
}

export const SeparateTextAndImageRows = Extension.create({
  name: 'separateTextAndImageRows',
  addProseMirrorPlugins() {
    let isComposing = false;
    return [
      new Plugin({
        key: splitPluginKey,
        props: {
          handleDOMEvents: {
            compositionstart: () => {
              isComposing = true;
              return false;
            },
            compositionend: (view) => {
              isComposing = false;
              setTimeout(() => {
                if (!view.isDestroyed) {
                  view.dispatch(
                    view.state.tr
                      .setMeta('normalizeImgSplit', true)
                      .setMeta('addToHistory', false)
                  );
                }
              }, 0);
              return false;
            },
          },
        },
        appendTransaction(transactions, _oldState, newState) {
          if (isComposing) return null;
          const shouldCheck = transactions.some(
            (tr) => tr.docChanged || Boolean(tr.getMeta('normalizeImgSplit'))
          );
          if (!shouldCheck) return null;

          const targets: { pos: number; node: PMNode; replacement: PMNode[] }[] = [];
          newState.doc.descendants((node, pos) => {
            if (paragraphNeedsSplit(node)) {
              const replacement = splitMixedParagraph(node, newState.schema);
              if (replacement && replacement.length > 1) {
                targets.push({ pos, node, replacement });
              }
              return false;
            }
          });

          if (targets.length === 0) return null;

          const tr = newState.tr;
          const prevSel = newState.selection;
          let mappedAnchor: number | null = null;
          let mappedHead: number | null = null;

          // Apply from bottom to top so earlier document positions never shift
          for (let i = targets.length - 1; i >= 0; i--) {
            const { pos, node, replacement } = targets[i];
            const from = pos;
            const to = pos + node.nodeSize;

            // Track approximate cursor placement inside this paragraph
            const insideStart = pos + 1;
            const insideEnd = to - 1;
            const hadAnchor = prevSel.anchor >= insideStart && prevSel.anchor <= insideEnd;
            const hadHead = prevSel.head >= insideStart && prevSel.head <= insideEnd;
            const relAnchor = prevSel.anchor - insideStart;
            const relHead = prevSel.head - insideStart;

            tr.replaceWith(from, to, replacement);

            if (hadAnchor || hadHead) {
              // Map relative offset into the closest position inside the replacement paragraphs
              let totalLen = 0;
              for (const rNode of replacement) totalLen += rNode.nodeSize;
              const clampPos = (rel: number) => {
                const candidate = Math.max(from + 1, Math.min(from + totalLen - 1, from + 1 + rel));
                return candidate;
              };
              if (hadAnchor) mappedAnchor = clampPos(relAnchor);
              if (hadHead) mappedHead = clampPos(relHead);
            }
          }

          try {
            if (mappedHead !== null) {
              const safePos = Math.max(0, Math.min(tr.doc.content.size, mappedHead));
              tr.setSelection(TextSelection.near(tr.doc.resolve(safePos)));
            } else if (mappedAnchor !== null) {
              const safePos = Math.max(0, Math.min(tr.doc.content.size, mappedAnchor));
              tr.setSelection(TextSelection.near(tr.doc.resolve(safePos)));
            }
          } catch {
            // keep mapped selection safely
          }

          if (transactions.every((t) => t.getMeta('addToHistory') === false)) {
            tr.setMeta('addToHistory', false);
          }
          return tr;
        },
      }),
    ];
  },
});

export function buildEditorExtensions(callbacks: NoteImageCallbacks, placeholderText = `开始像写日记一样记录……可直接 ${modCombo('V')} 粘贴多张截图并排显示，或拖入 .md 文档`) {
  return [
    // Note: TipTap v3 StarterKit already includes Underline, Link, and ListKeymap!
    StarterKit.configure({
      heading: { levels: [1, 2, 3, 4] },
      link: {
        openOnClick: false,
        autolink: true,
      },
    }),
    TextStyle,
    Color,
    SmartHighlight,
    PreserveEmptyTaskItemOnEnter,
    ResetMarksOnEnter,
    ListTabIndent,
    createNoteImageExtension(callbacks),
    SeparateTextAndImageRows,
    Table.configure({ resizable: true }),
    TableRow,
    TableHeader,
    TableCell,
    TaskList,
    TaskItem.configure({ nested: true }),
    Placeholder.configure({
      placeholder: placeholderText,
    }),
  ];
}
