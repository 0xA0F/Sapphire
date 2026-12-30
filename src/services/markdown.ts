import { marked } from 'marked';
import TurndownService from 'turndown';
// @ts-expect-error turndown-plugin-gfm ships no TS types
import { gfm } from 'turndown-plugin-gfm';
import { api } from './api';

marked.setOptions({
  gfm: true,
  breaks: false,
});

function isExternalUrl(src: string): boolean {
  return /^(https?:|data:|blob:|\/note-img\/|\/api\/local-asset)/i.test(src.trim());
}

/**
 * Strip YAML frontmatter cleanly and return body + optional key-value summary.
 */
function parseFrontmatter(raw: string): { body: string; meta: Record<string, string> | null } {
  const m = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
  if (!m) return { body: raw, meta: null };
  const meta: Record<string, string> = {};
  for (const line of m[1].split(/\r?\n/)) {
    const idx = line.indexOf(':');
    if (idx > 0) {
      const k = line.slice(0, idx).trim();
      const v = line.slice(idx + 1).trim();
      if (k && v) meta[k] = v;
    }
  }
  return {
    body: raw.slice(m[0].length),
    meta: Object.keys(meta).length ? meta : null,
  };
}

function escapeHtml(s: string): string {
  return s.replace(/[<>&"]/g, (c) =>
    ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c] || c)
  );
}

/**
 * Convert raw GFM Markdown into clean TipTap v3 HTML (headings, tables, task lists,
 * blockquotes, code blocks, inline images). NEVER shows raw # / ** / ![]() syntax.
 */
export function markdownToTipTapHtml(
  mdText: string,
  options?: { baseDir?: string; rewriteImagesToLocalApi?: boolean }
): string {
  const { body, meta } = parseFrontmatter(mdText || '');
  let html = marked.parse(body, { async: false }) as string;

  // Parse using DOMParser so transforms are safe and exact
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');

  // 1. Transform GFM task lists into TipTap TaskList / TaskItem structure
  const lists = Array.from(doc.querySelectorAll('ul'));
  for (const ul of lists) {
    const items = Array.from(ul.children).filter((el) => el.tagName === 'LI');
    const isTaskList = items.some((li) => li.querySelector(':scope > input[type="checkbox"], :scope > p > input[type="checkbox"]'));
    if (!isTaskList) continue;
    ul.setAttribute('data-type', 'taskList');
    for (const li of items) {
      const checkbox = li.querySelector(':scope > input[type="checkbox"], :scope > p > input[type="checkbox"]') as HTMLInputElement | null;
      if (checkbox) {
        const checked = checkbox.hasAttribute('checked') || checkbox.checked;
        li.setAttribute('data-type', 'taskItem');
        li.setAttribute('data-checked', checked ? 'true' : 'false');
        checkbox.remove();
      } else {
        li.setAttribute('data-type', 'taskItem');
        li.setAttribute('data-checked', 'false');
      }
      // Ensure taskItem wraps inline text in a <p>
      const hasBlock = Array.from(li.children).some((c) => ['P', 'UL', 'OL', 'BLOCKQUOTE', 'PRE'].includes(c.tagName));
      if (!hasBlock) {
        const p = doc.createElement('p');
        while (li.firstChild) p.appendChild(li.firstChild);
        li.appendChild(p);
      }
    }
  }

  // 2. Rewrite relative local images when previewing an external .md file,
  //    and restore data-note-img for /note-img/ assets on source->WYSIWYG round-trips.
  const imgs = Array.from(doc.querySelectorAll('img'));
  for (const img of imgs) {
    const rawSrc = img.getAttribute('src') || '';
    if (options?.baseDir && options?.rewriteImagesToLocalApi && rawSrc && !isExternalUrl(rawSrc)) {
      img.setAttribute('data-orig-src', rawSrc);
      img.setAttribute(
        'src',
        `/api/local-asset?base=${encodeURIComponent(options.baseDir)}&rel=${encodeURIComponent(rawSrc)}`
      );
    } else if (/^\/note-img\/([a-zA-Z0-9._-]+)/i.test(rawSrc) && !img.getAttribute('data-note-img')) {
      const m = rawSrc.match(/^\/note-img\/([a-zA-Z0-9._-]+)/i);
      if (m) img.setAttribute('data-note-img', m[1]);
    }
  }

  // 3. Remove empty paragraphs inside <table> cells cleanly? Keep TipTap happy with <p> inside <td>/<th>
  const cells = Array.from(doc.querySelectorAll('th, td'));
  for (const cell of cells) {
    if (!cell.querySelector('p')) {
      const p = doc.createElement('p');
      while (cell.firstChild) p.appendChild(cell.firstChild);
      cell.appendChild(p);
    }
  }

  let result = doc.body.innerHTML;
  if (meta) {
    const rows = Object.entries(meta)
      .map(([k, v]) => `<strong>${escapeHtml(k)}</strong>: ${escapeHtml(v)}`)
      .join(' · ');
    result = `<blockquote><p>${rows}</p></blockquote>\n${result}`;
  }

  return result || '<p></p>';
}

/**
 * Import TipTap HTML belonging to an external .md tab into the notebook database:
 * copies any relative local images into 附件/ and rewrites img tags to data-note-img.
 */
export async function importMdHtmlAssets(html: string, baseDir: string, ownerId = 'md_import'): Promise<string> {
  const parser = new DOMParser();
  const doc = parser.parseFromString(html, 'text/html');
  const imgs = Array.from(doc.querySelectorAll('img'));

  for (const img of imgs) {
    const orig = img.getAttribute('data-orig-src');
    const src = img.getAttribute('src') || '';
    let relPath = orig || '';
    if (!relPath && src.startsWith('/api/local-asset')) {
      try {
        const u = new URL(src, window.location.origin);
        relPath = u.searchParams.get('rel') || '';
      } catch {
        relPath = '';
      }
    }
    if (relPath && baseDir) {
      try {
        const uploaded = await api.importMdAsset(baseDir, relPath, ownerId);
        img.setAttribute('src', uploaded.url);
        img.setAttribute('data-note-img', uploaded.file_name);
        img.removeAttribute('data-orig-src');
      } catch {
        // leave original img intact if file couldn't be read
      }
    }
  }

  return doc.body.innerHTML;
}

/**
 * Remove a leading <h1> from imported Markdown HTML when it duplicates the note title.
 */
export function stripLeadingDuplicateH1(html: string, title: string): string {
  const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
  const target = norm(title || '');
  if (!target) return html || '<p></p>';
  const parser = new DOMParser();
  const doc = parser.parseFromString(html || '', 'text/html');
  const first = doc.body.firstElementChild;
  if (first && first.tagName === 'H1' && norm(first.textContent || '') === target) {
    first.remove();
  }
  return doc.body.innerHTML || '<p></p>';
}

/**
 * Convert TipTap v3 HTML back to clean GFM Markdown for saving/exporting .md files.
 */
export function tipTapHtmlToMarkdown(
  html: string,
  options?: { preserveOriginalRelativePaths?: boolean; preserveRichImageAttrs?: boolean }
): string {
  const td = new TurndownService({
    headingStyle: 'atx',
    codeBlockStyle: 'fenced',
    bulletListMarker: '-',
    emDelimiter: '*',
    strongDelimiter: '**',
  });
  td.use(gfm);

  // Preserve TipTap TaskList / TaskItem
  td.addRule('tiptapTaskItem', {
    filter: (node) =>
      node.nodeName === 'LI' && node.getAttribute('data-type') === 'taskItem',
    replacement: (content, node) => {
      const el = node as HTMLElement;
      const checked = el.getAttribute('data-checked') === 'true';
      const cleaned = content.replace(/^\n+|\n+$/g, '').replace(/\n/gm, '\n    ');
      return `- [${checked ? 'x' : ' '}] ${cleaned}\n`;
    },
  });

  // Preserve relative local image paths when saving back to original .md
  td.addRule('noteImagePreserve', {
    filter: 'img',
    replacement: (_content, node) => {
      const el = node as HTMLElement;
      const alt = el.getAttribute('alt') || '';
      const orig = el.getAttribute('data-orig-src');
      const rawSrc = el.getAttribute('src') || '';
      const noteImg = el.getAttribute('data-note-img');
      const drawingId = el.getAttribute('data-drawing-id');
      const customWidth = el.getAttribute('data-width');
      const origSrc = el.getAttribute('data-orig-src');

      if (options?.preserveRichImageAttrs && (drawingId || customWidth)) {
        const safeSrc =
          options.preserveOriginalRelativePaths && origSrc
            ? origSrc
            : rawSrc || (noteImg ? `/note-img/${noteImg}` : '');
        const attrs = [`src="${escapeHtml(safeSrc)}"`];
        if (noteImg) attrs.push(`data-note-img="${escapeHtml(noteImg)}"`);
        if (drawingId) attrs.push(`data-drawing-id="${escapeHtml(drawingId)}"`);
        if (customWidth) attrs.push(`data-width="${escapeHtml(customWidth)}"`);
        if (options.preserveOriginalRelativePaths && origSrc) {
          attrs.push(`data-orig-src="${escapeHtml(origSrc)}"`);
        }
        attrs.push(`alt="${escapeHtml(alt)}"`);
        return `<img ${attrs.join(' ')} />`;
      }

      if (options?.preserveOriginalRelativePaths && orig) {
        return `![${alt}](${orig})`;
      }
      if (rawSrc.startsWith('/api/local-asset')) {
        try {
          const u = new URL(rawSrc, window.location.origin);
          const rel = u.searchParams.get('rel');
          if (rel) return `![${alt}](${rel})`;
        } catch {
          // ignore
        }
      }
      if (noteImg) {
        return `![${alt}](/note-img/${noteImg})`;
      }
      return rawSrc ? `![${alt}](${rawSrc})` : '';
    },
  });

  // Preserve custom highlight <mark> softly as inline HTML so highlights survive round-trips
  td.addRule('smartHighlight', {
    filter: 'mark',
    replacement: (content, node) => {
      const el = node as HTMLElement;
      const bg = el.style?.backgroundColor || el.getAttribute('data-color') || '';
      if (bg) {
        const fg = el.style?.color || '';
        return `<mark style="background-color:${bg}${fg ? `;color:${fg}` : ''}">${content}</mark>`;
      }
      return `<mark>${content}</mark>`;
    },
  });

  // Preserve colored text spans
  td.addRule('coloredText', {
    filter: (node) =>
      node.nodeName === 'SPAN' && Boolean((node as HTMLElement).style?.color),
    replacement: (content, node) => {
      const el = node as HTMLElement;
      const c = el.style?.color;
      return c ? `<span style="color:${c}">${content}</span>` : content;
    },
  });

  // Preserve underline formatting losslessly
  td.addRule('underlineTag', {
    filter: 'u',
    replacement: (content) => `<u>${content}</u>`,
  });

  // Preserve headerless tables and merged cells (colspan/rowspan) as compact HTML
  // so Source <-> WYSIWYG round-trips never drop structure or fabricate headers.
  td.addRule('richOrHeaderlessTable', {
    filter: (node) => {
      if (node.nodeName !== 'TABLE') return false;
      const el = node as HTMLElement;
      const hasMerge = Boolean(
        el.querySelector('[colspan]:not([colspan="1"]), [rowspan]:not([rowspan="1"])')
      );
      const firstRow = el.querySelector('tr');
      const hasHeaderRow = Boolean(firstRow && firstRow.querySelector('th'));
      return hasMerge || !hasHeaderRow;
    },
    replacement: (_content, node) => {
      const clone = (node as HTMLElement).cloneNode(true) as HTMLElement;
      clone.querySelectorAll('colgroup').forEach((cg) => cg.remove());
      clone.querySelectorAll('th, td').forEach((cell) => {
        const ps = Array.from(cell.children).filter((c) => c.tagName === 'P');
        if (ps.length === 1 && cell.children.length === 1) {
          cell.innerHTML = ps[0].innerHTML;
        }
      });
      return `\n\n${clone.outerHTML}\n\n`;
    },
  });

  // Keep table cells clean (remove inner <p> newlines added by TipTap)
  td.addRule('tableCellP', {
    filter: (node) => {
      if (node.nodeName !== 'P') return false;
      const p = node.parentNode?.nodeName;
      return p === 'TD' || p === 'TH';
    },
    replacement: (content) => content.trim(),
  });

  return td.turndown(html || '').trim() + '\n';
}

export function deriveTitleFromMd(fileName: string, mdText: string): string {
  const h1 = mdText.match(/^#\s+(.+)$/m);
  if (h1 && h1[1].trim()) return h1[1].trim().slice(0, 80);
  return fileName.replace(/\.(md|markdown|mdown|txt)$/i, '');
}
