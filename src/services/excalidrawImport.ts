import LZString from 'lz-string';
import type {
  BoardMode,
  BrushBinding,
  BrushElement,
  BrushPoint,
  BrushStrokeStyle,
} from '../types';
import { api } from './api';
import {
  clampFontSize,
  controlPointForMidpoint,
  drawElement,
  ensureCanvasImageLoaded,
  getBounds,
} from '../components/macbrush/engine';

export interface ExcalidrawRawFile {
  type?: string;
  version?: number;
  elements?: any[];
  appState?: {
    theme?: string;
    viewBackgroundColor?: string;
    [k: string]: any;
  };
  files?: Record<
    string,
    {
      id?: string;
      mimeType?: string;
      dataURL?: string;
      [k: string]: any;
    }
  >;
}

export function isExcalidrawFile(fileName: string, content?: string): boolean {
  const lower = (fileName || '').toLowerCase();
  if (lower.endsWith('.excalidraw') || lower.endsWith('.excalidraw.md')) return true;
  if (!content) return false;
  if (/\bexcalidraw-plugin:\s*(parsed|raw)\b/i.test(content)) return true;
  if (/```compressed-json\s*\n/i.test(content) && /##\s*Drawing\b/i.test(content)) return true;
  if (/^\s*\{/.test(content) && /"type"\s*:\s*"excalidraw"/.test(content)) return true;
  return false;
}

export function deriveExcalidrawTitle(fileName: string): string {
  const base = (fileName || 'Excalidraw 绘图')
    .replace(/\.excalidraw\.md$/i, '')
    .replace(/\.excalidraw$/i, '')
    .replace(/\.(md|markdown|json)$/i, '')
    .trim();
  return base || 'Excalidraw 绘图';
}

export function parseExcalidrawData(content: string): ExcalidrawRawFile {
  const trimmed = (content || '').trim();
  if (!trimmed) throw new Error('文件内容为空');

  // 1. Plain .excalidraw JSON
  if (trimmed.startsWith('{')) {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed?.elements)) return parsed;
    throw new Error('JSON 中缺少 Excalidraw elements 数组');
  }

  // 2. Obsidian Excalidraw .md compressed-json block
  const compMatch = trimmed.match(/```compressed-json\s*([\s\S]*?)```/i);
  if (compMatch) {
    const b64 = compMatch[1].replace(/\s+/g, '');
    const decompressed = LZString.decompressFromBase64(b64);
    if (!decompressed) {
      throw new Error('Excalidraw 压缩数据解压失败（compressed-json 无效）');
    }
    const parsed = JSON.parse(decompressed);
    if (Array.isArray(parsed?.elements)) return parsed;
    throw new Error('解压后的 Excalidraw 数据缺少 elements');
  }

  // 3. Obsidian Excalidraw .md uncompressed json block
  const jsonBlocks = trimmed.matchAll(/```json\s*([\s\S]*?)```/gi);
  for (const m of jsonBlocks) {
    try {
      const parsed = JSON.parse(m[1].trim());
      if (Array.isArray(parsed?.elements)) return parsed;
    } catch {
      // try next block
    }
  }

  throw new Error('未找到有效的 Excalidraw 绘图数据（支持 .excalidraw 和 Obsidian .excalidraw.md）');
}

function isDarkHex(hex: string | undefined): boolean {
  if (!hex || !hex.startsWith('#')) return false;
  const clean = hex.slice(1);
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  if (full.length < 6) return false;
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b < 0.42;
}

function normalizeColor(c: string | undefined, boardMode: BoardMode): string {
  if (!c || c === 'transparent') return boardMode === 'blackboard' ? '#fbfbfd' : '#191a1e';
  const lower = c.trim().toLowerCase();
  // Excalidraw uses #1e1e1e as default ink on light; on dark flip pure black to crisp light ink
  if (boardMode === 'blackboard' && (lower === '#000000' || lower === '#000' || lower === '#1e1e1e')) {
    return '#fbfbfd';
  }
  return c;
}

function mapStrokeStyle(s: string | undefined): BrushStrokeStyle {
  if (s === 'dashed') return 'dashed';
  if (s === 'dotted') return 'dotted';
  return 'solid';
}

function uid(prefix: string, i: number): string {
  return `exc-${prefix}-${Date.now()}-${i}`;
}

export interface ImportedExcalidrawResult {
  noteId: string;
  drawingId: string;
  pngFileName: string;
  title: string;
  elementCount: number;
  skippedCount: number;
  boardMode: BoardMode;
}

export async function renderElementsToPngDataUrl(
  elements: BrushElement[],
  boardMode: BoardMode
): Promise<{ dataUrl: string; width: number; height: number }> {
  await Promise.all(
    elements
      .filter((el) => el.type === 'image' && el.imageFileName)
      .map((el) => ensureCanvasImageLoaded(el.imageFileName!))
  );

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const el of elements) {
    if (el.type === 'eraser') continue;
    const b = getBounds(el);
    if (!Number.isFinite(b.x) || !Number.isFinite(b.y) || b.w <= 0 || b.h <= 0) continue;
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.w);
    maxY = Math.max(maxY, b.y + b.h);
  }

  let exX = 0;
  let exY = 0;
  let exW = 1200;
  let exH = 720;
  if (Number.isFinite(minX) && Number.isFinite(maxX)) {
    const pad = 32;
    exX = Math.floor(minX - pad);
    exY = Math.floor(minY - pad);
    exW = Math.max(120, Math.ceil(maxX - minX + pad * 2));
    exH = Math.max(100, Math.ceil(maxY - minY + pad * 2));
  }

  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const MAX_SIDE = 4096;
  const MAX_AREA = 12_000_000;
  const scale = Math.max(
    0.01,
    Math.min(dpr, MAX_SIDE / Math.max(1, exW, exH), Math.sqrt(MAX_AREA / Math.max(1, exW * exH)))
  );
  const pw = Math.max(1, Math.min(MAX_SIDE, Math.round(exW * scale)));
  const ph = Math.max(1, Math.min(MAX_SIDE, Math.round(exH * scale)));

  const canvas = document.createElement('canvas');
  canvas.width = pw;
  canvas.height = ph;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('无法创建离屏画布渲染预览图');

  const isDark = boardMode === 'blackboard';
  ctx.fillStyle = isDark ? '#1c1e24' : '#fafafc';
  ctx.fillRect(0, 0, pw, ph);

  let gridStep = 28;
  while (gridStep * scale < 16) gridStep *= 2;
  const sx = Math.floor(exX / gridStep) * gridStep;
  const sy = Math.floor(exY / gridStep) * gridStep;
  const dotR = Math.max(0.9, Math.min(1.8, 1.15 * Math.min(dpr, Math.max(0.8, scale))));
  ctx.fillStyle = isDark ? 'rgba(255,255,255,0.085)' : 'rgba(0,0,0,0.095)';
  ctx.beginPath();
  for (let wy = sy; wy <= exY + exH; wy += gridStep) {
    const py = (wy - exY) * scale;
    for (let wx = sx; wx <= exX + exW; wx += gridStep) {
      const px = (wx - exX) * scale;
      ctx.moveTo(px + dotR, py);
      ctx.arc(px, py, dotR, 0, Math.PI * 2);
    }
  }
  ctx.fill();

  ctx.save();
  ctx.setTransform(scale, 0, 0, scale, -exX * scale, -exY * scale);
  for (const el of elements) {
    drawElement(ctx, el, false);
  }
  ctx.restore();

  const dataUrl = canvas.toDataURL('image/png');
  if (!dataUrl || !dataUrl.startsWith('data:image/png;base64,') || dataUrl.length < 100) {
    throw new Error('生成绘图预览 PNG 失败');
  }
  return { dataUrl, width: exW, height: exH };
}

function parseEmbeddedFilesMap(content: string): Map<string, string> {
  const map = new Map<string, string>();
  const match = content.match(/##\s*Embedded Files\s*([\s\S]*?)(?:\n%%|\n##\s+Drawing|$)/i);
  if (!match) return map;
  const re = /^\s*([a-zA-Z0-9_-]+):\s*\[\[([^\]|#]+)/gm;
  let m: RegExpExecArray | null;
  while ((m = re.exec(match[1])) !== null) {
    map.set(m[1].trim(), m[2].trim());
  }
  return map;
}

export async function importExcalidrawToNote(params: {
  fileName: string;
  content: string;
  folderId?: string;
  baseDir?: string;
}): Promise<ImportedExcalidrawResult> {
  const raw = parseExcalidrawData(params.content);
  const rawEls = (raw.elements || []).filter((e) => e && !e.isDeleted);
  const boardMode: BoardMode =
    raw.appState?.theme === 'dark' || isDarkHex(raw.appState?.viewBackgroundColor)
      ? 'blackboard'
      : 'whiteboard';

  // Shift origin nicely so top-left sits near (80, 80) on a clean canvas
  let offsetX = 0;
  let offsetY = 0;
  if (rawEls.length > 0) {
    let minX = Infinity;
    let minY = Infinity;
    for (const el of rawEls) {
      if (typeof el.x === 'number' && Number.isFinite(el.x)) minX = Math.min(minX, el.x);
      if (typeof el.y === 'number' && Number.isFinite(el.y)) minY = Math.min(minY, el.y);
      if (Array.isArray(el.points)) {
        for (const pt of el.points) {
          if (Array.isArray(pt) && pt.length >= 2) {
            minX = Math.min(minX, (el.x || 0) + pt[0]);
            minY = Math.min(minY, (el.y || 0) + pt[1]);
          }
        }
      }
    }
    if (Number.isFinite(minX) && Number.isFinite(minY)) {
      offsetX = 80 - minX;
      offsetY = 80 - minY;
    }
  }

  const title = deriveExcalidrawTitle(params.fileName);
  const createdNote = await api.createNote({
    folder_id: params.folderId || '',
    title,
    html: '<p></p>',
  });

  // Upload any embedded image files referenced by image elements into note_images/
  // Supports BOTH inline dataURL files AND Obsidian wiki-linked attachments (## Embedded Files)
  const uploadedFileCache = new Map<string, string>();
  if (raw.files && typeof raw.files === 'object') {
    for (const [fileId, fileRec] of Object.entries(raw.files)) {
      if (!fileRec?.dataURL || typeof fileRec.dataURL !== 'string') continue;
      if (!fileRec.dataURL.startsWith('data:image/')) continue;
      try {
        const ext = (fileRec.mimeType || 'image/png').split('/')[1]?.replace('jpeg', 'jpg') || 'png';
        const up = await api.uploadImageDataUrl(
          fileRec.dataURL,
          `excalidraw_${fileId.slice(0, 8)}.${ext}`,
          createdNote.note_id
        );
        uploadedFileCache.set(fileId, up.file_name);
      } catch {
        // skip broken embedded asset
      }
    }
  }
  if (params.baseDir) {
    const embeddedMap = parseEmbeddedFilesMap(params.content);
    for (const [fileId, relPath] of embeddedMap.entries()) {
      if (uploadedFileCache.has(fileId)) continue;
      try {
        const up = await api.importMdAsset(params.baseDir, relPath, createdNote.note_id, true);
        uploadedFileCache.set(fileId, up.file_name);
      } catch {
        // skip missing attachment
      }
    }
  }

  const idMap = new Map<string, string>();
  const elements: BrushElement[] = [];
  const rawRectMap = new Map<string, { x: number; y: number; w: number; h: number }>();
  let skippedCount = 0;

  // Pass 1: convert all elements & assign Sapphire IDs
  rawEls.forEach((el, idx) => {
    const x = (el.x || 0) + offsetX;
    const y = (el.y || 0) + offsetY;
    const w = Math.abs(el.width || 0);
    const h = Math.abs(el.height || 0);
    const strokeWidth = Math.max(1.5, Math.min(24, Number(el.strokeWidth || 2)));
    const color = normalizeColor(el.strokeColor, boardMode);
    const strokeStyle = mapStrokeStyle(el.strokeStyle);
    const filled = Boolean(el.backgroundColor && el.backgroundColor !== 'transparent');
    const newId = uid(el.type || 'el', idx);
    if (el.id) idMap.set(el.id, newId);

    if (el.type === 'freedraw' && Array.isArray(el.points) && el.points.length) {
      const pts: BrushPoint[] = el.points.map((p: number[]) => ({
        x: x + (p[0] || 0),
        y: y + (p[1] || 0),
      }));
      elements.push({
        id: newId,
        type: 'pen',
        color,
        width: Math.max(1.5, Math.min(24, strokeWidth * 1.35)),
        points: pts,
        createdAt: idx * 0.001,
      });
    } else if (el.type === 'rectangle' || el.type === 'diamond') {
      const rect = { x, y, w: Math.max(4, w), h: Math.max(4, h) };
      if (el.id) rawRectMap.set(el.id, rect);
      elements.push({
        id: newId,
        type: 'rectangle',
        color,
        width: strokeWidth,
        strokeStyle,
        rect,
        filled,
        createdAt: idx * 0.001,
      });
    } else if (el.type === 'ellipse') {
      const rect = { x, y, w: Math.max(4, w), h: Math.max(4, h) };
      if (el.id) rawRectMap.set(el.id, rect);
      elements.push({
        id: newId,
        type: 'ellipse',
        color,
        width: strokeWidth,
        strokeStyle,
        rect,
        filled,
        createdAt: idx * 0.001,
      });
    } else if (el.type === 'text') {
      const rawText = String(el.text || el.rawText || '').replace(/\r/g, '');
      if (!rawText.trim()) {
        skippedCount++;
        return;
      }
      const fs = clampFontSize(Number(el.fontSize || 20));
      const rect = { x, y, w: Math.max(20, w), h: Math.max(fs, h) };
      if (el.id) rawRectMap.set(el.id, rect);
      elements.push({
        id: newId,
        type: 'text',
        color,
        width: strokeWidth,
        pos: { x: x + 9, y: y + 5 },
        text: rawText,
        fontSize: fs,
        createdAt: idx * 0.001,
      });
    } else if (el.type === 'arrow' || el.type === 'line') {
      const pts: BrushPoint[] = Array.isArray(el.points) && el.points.length >= 2
        ? el.points.map((p: number[]) => ({ x: x + (p[0] || 0), y: y + (p[1] || 0) }))
        : [{ x, y }, { x: x + (el.width || 0), y: y + (el.height || 0) }];

      if (pts.length > 3 && el.type === 'line') {
        elements.push({
          id: newId,
          type: 'pen',
          color,
          width: strokeWidth,
          points: pts,
          createdAt: idx * 0.001,
        });
      } else {
        const start = pts[0];
        const end = pts[pts.length - 1];
        const control =
          pts.length >= 3
            ? controlPointForMidpoint(start, end, pts[Math.floor(pts.length / 2)])
            : undefined;
        elements.push({
          id: newId,
          type: el.type,
          color,
          width: strokeWidth,
          strokeStyle,
          start,
          end,
          control,
          createdAt: idx * 0.001,
        });
      }
    } else if (el.type === 'image' && el.fileId) {
      const fileName = uploadedFileCache.get(el.fileId);
      if (!fileName) {
        skippedCount++;
        return;
      }
      const rect = { x, y, w: Math.max(24, w), h: Math.max(24, h) };
      if (el.id) rawRectMap.set(el.id, rect);
      const rc = el.crop;
      const crop =
        rc && rc.naturalWidth > 0 && rc.naturalHeight > 0
          ? {
              x: Math.max(0, Math.min(0.99, rc.x / rc.naturalWidth)),
              y: Math.max(0, Math.min(0.99, rc.y / rc.naturalHeight)),
              w: Math.max(0.01, Math.min(1, rc.width / rc.naturalWidth)),
              h: Math.max(0.01, Math.min(1, rc.height / rc.naturalHeight)),
            }
          : { x: 0, y: 0, w: 1, h: 1 };
      elements.push({
        id: newId,
        type: 'image',
        color: '#3b82f6',
        width: 2,
        rect,
        imageFileName: fileName,
        naturalWidth: rc?.naturalWidth || rect.w,
        naturalHeight: rc?.naturalHeight || rect.h,
        crop,
        createdAt: idx * 0.001,
      });
    } else {
      skippedCount++;
    }
  });

  // Pass 2: remap arrow/line endpoint bindings cleanly onto converted Sapphire targets
  const makeBinding = (rawBind: any, pt: BrushPoint | undefined): BrushBinding | undefined => {
    if (!rawBind?.elementId || !pt) return undefined;
    const mappedId = idMap.get(rawBind.elementId);
    const targetRect = rawRectMap.get(rawBind.elementId);
    if (!mappedId || !targetRect) return undefined;
    const ax = Math.max(0, Math.min(1, (pt.x - targetRect.x) / Math.max(1, targetRect.w)));
    const ay = Math.max(0, Math.min(1, (pt.y - targetRect.y) / Math.max(1, targetRect.h)));
    return { elementId: mappedId, anchorX: ax, anchorY: ay };
  };

  for (const rawEl of rawEls) {
    if (rawEl.type !== 'arrow' && rawEl.type !== 'line') continue;
    const mappedId = rawEl.id ? idMap.get(rawEl.id) : undefined;
    if (!mappedId) continue;
    const target = elements.find((e) => e.id === mappedId);
    if (!target || (target.type !== 'arrow' && target.type !== 'line')) continue;
    const sb = makeBinding(rawEl.startBinding, target.start);
    const eb = makeBinding(rawEl.endBinding, target.end);
    if (sb) target.startBinding = sb;
    if (eb) target.endBinding = eb;
  }

  const { dataUrl, width, height } = await renderElementsToPngDataUrl(elements, boardMode);
  const saved = await api.saveDrawing({
    note_id: createdNote.note_id,
    png_base64: dataUrl,
    board_mode: boardMode,
    canvas_width: Math.max(1200, width),
    canvas_height: Math.max(720, height),
    elements,
  });

  const html = `<p><img src="${saved.url}" alt="绘图" data-drawing-id="${saved.drawing_id}" data-note-img="${saved.png_file_name}" /></p><p></p>`;
  await api.saveNote(createdNote.note_id, {
    title,
    html,
    plain_text: '',
    images_json: JSON.stringify([saved.png_file_name]),
  });

  return {
    noteId: createdNote.note_id,
    drawingId: saved.drawing_id,
    pngFileName: saved.png_file_name,
    title,
    elementCount: elements.length,
    skippedCount,
    boardMode,
  };
}
