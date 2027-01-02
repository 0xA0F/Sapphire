import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  X,
  Undo2,
  Redo2,
  Trash2,
  HelpCircle,
  Check,
  CopyPlus,
  Moon,
  Sun,
  Download,
  Crop,
  RotateCcw,
  Palette,
} from 'lucide-react';
import type {
  BoardMode,
  BrushElement,
  BrushModalRequest,
  BrushPoint,
  BrushStrokeStyle,
  BrushToolId,
  MediaViewportState,
} from '../types';
import { api } from '../services/api';
import {
  DEFAULT_CUSTOM_BRUSH_COLORS,
  loadCustomColors,
  pushCustomColor,
} from '../editor/colorUtils';
import { ColorMatrixPopover } from './ColorMatrixPopover';
import { modCombo, modShiftCombo } from '../utils/platform';
import {
  MACBRUSH_COLORS,
  TEXT_FONT_FAMILY,
  clampEraserSize,
  clampFontSize,
  clampLineWidth,
  colorNeedsDarkBg,
  controlPointForMidpoint,
  drawBindTargetHighlight,
  drawBrushSizePreview,
  drawElement,
  drawSelectionRing,
  drawTextSizePreview,
  ensureCanvasImageLoaded,
  findNearestBindable,
  getBounds,
  getCachedCanvasImage,
  getMidpointOnLineOrArrow,
  hitTest,
  makeRect,
  requestCanvasImage,
  resolveBoundPoint,
  snapLine,
  translateEl,
} from './macbrush/engine';

interface Props {
  request: BrushModalRequest;
  isActive: boolean;
  onReady?: () => void;
  onDirtyChange?: (dirty: boolean) => void;
  onRequestClose: (dirty: boolean) => void;
  onClose: () => void;
  onToast: (msg: string) => void;
}

const TOOLS: { id: BrushToolId; name: string; key: string; svg: string }[] = [
  { id: 'pen', name: '画笔', key: 'F', svg: '<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>' },
  { id: 'highlighter', name: '荧光笔', key: 'H', svg: '<path d="M9 11l-6 6v3h9l3-3"/><path d="M22 12l-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4"/><path d="M3 20h18" stroke-width="2.6" opacity="0.45"/>' },
  { id: 'arrow', name: '箭头', key: 'A', svg: '<path d="M5 19L19 5"/><path d="M9 5h10v10"/>' },
  { id: 'line', name: '直线', key: 'I', svg: '<path d="M4 20L20 4"/>' },
  { id: 'rectangle', name: '矩形', key: 'R', svg: '<rect x="4" y="6" width="16" height="12" rx="2"/>' },
  { id: 'ellipse', name: '圆形', key: 'C', svg: '<ellipse cx="12" cy="12" rx="8" ry="6"/>' },
  { id: 'text', name: '文字标签', key: 'T', svg: '<path d="M4 7V5h16v2"/><path d="M12 5v14"/><path d="M8 19h8"/>' },
  { id: 'stepBadge', name: '序号', key: 'N', svg: '<circle cx="12" cy="12" r="9"/><path d="M11 9l2-1v8"/>' },
  { id: 'mosaic', name: '马赛克', key: 'M', svg: '<rect x="3" y="3" width="5" height="5" rx="1" fill="currentColor" stroke="none"/><rect x="13" y="3" width="5" height="5" rx="1" fill="currentColor" stroke="none" opacity="0.45"/><rect x="8" y="8" width="5" height="5" rx="1" fill="currentColor" stroke="none"/><rect x="17" y="8" width="4" height="5" rx="1" fill="currentColor" stroke="none" opacity="0.65"/><rect x="3" y="13" width="5" height="5" rx="1" fill="currentColor" stroke="none" opacity="0.45"/><rect x="13" y="13" width="5" height="5" rx="1" fill="currentColor" stroke="none"/><rect x="8" y="18" width="5" height="3" rx="1" fill="currentColor" stroke="none" opacity="0.65"/><rect x="17" y="18" width="4" height="3" rx="1" fill="currentColor" stroke="none" opacity="0.35"/>' },
  { id: 'select', name: '选择/移动', key: 'V', svg: '<path d="M5 3l14 9-6 2-2 6L5 3z"/>' },
  { id: 'pan', name: '抓手拖动画布', key: 'G', svg: '<path d="M18 11V6a2 2 0 0 0-4 0v4"/><path d="M14 10V4a2 2 0 0 0-4 0v6"/><path d="M10 10.5V6a2 2 0 0 0-4 0v8"/><path d="M18 8a2 2 0 1 1 4 0v6a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15"/>' },
  { id: 'eraser', name: '橡皮擦', key: 'E', svg: '<path d="M20 20H7L3 16l9-9 8 8-4 5"/><path d="M9 10l5 5"/>' },
];

function computeBaseSize(
  stageW: number,
  stageH: number,
  cw: number,
  ch: number,
  fullBleed = false
) {
  if (fullBleed) {
    return { w: Math.max(1, stageW), h: Math.max(1, stageH) };
  }
  const availW = Math.max(240, stageW - 16);
  const availH = Math.max(200, stageH - 16);
  const fit = Math.min(availW / cw, availH / ch, 1);
  return { w: Math.max(1, cw * fit), h: Math.max(1, ch * fit) };
}

function matchVisualRect(
  stageEl: HTMLElement,
  vr: MediaViewportState['visualRect'],
  bSize: { w: number; h: number }
) {
  const stageRect = stageEl.getBoundingClientRect();
  const naturalCX = stageRect.left + stageRect.width / 2;
  const naturalCY = stageRect.top + stageRect.height / 2;
  const targetCX = vr.left + vr.width / 2;
  const targetCY = vr.top + vr.height / 2;
  const matchedScale = Math.max(0.25, Math.min(8, vr.width / Math.max(1, bSize.w)));
  const matchedOffset = { x: targetCX - naturalCX, y: targetCY - naturalCY };
  return { scale: matchedScale, offset: matchedOffset };
}

function nowSec() {
  return performance.now() / 1000;
}

let seq = 0;
function uid() {
  return `el-${Date.now()}-${++seq}`;
}

function pointInPolygon(pt: BrushPoint, poly: BrushPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > pt.y !== yj > pt.y &&
      pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi || 1e-9) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function elementInsideLasso(el: BrushElement, poly: BrushPoint[]): boolean {
  if (el.type === 'eraser' || poly.length < 3) return false;
  if ((el.type === 'pen' || el.type === 'highlighter') && el.points?.length) {
    const pts = el.points;
    const step = Math.max(1, Math.floor(pts.length / 40));
    let inside = 0;
    let total = 0;
    for (let i = 0; i < pts.length; i += step) {
      total++;
      if (pointInPolygon(pts[i], poly)) inside++;
    }
    return total > 0 && inside / total >= 0.5;
  }
  if ((el.type === 'arrow' || el.type === 'line') && el.start && el.end) {
    const mid = getMidpointOnLineOrArrow(el);
    let hits = 0;
    if (pointInPolygon(el.start, poly)) hits++;
    if (pointInPolygon(mid, poly)) hits++;
    if (pointInPolygon(el.end, poly)) hits++;
    return hits >= 2;
  }
  const b = getBounds(el);
  if (b.w <= 0 && b.h <= 0) return false;
  return pointInPolygon({ x: b.x + b.w * 0.5, y: b.y + b.h * 0.5 }, poly);
}

interface InlineTextState {
  visible: boolean;
  editingId: string | null;
  x: number;
  y: number;
  screenX: number;
  screenY: number;
  color: string;
  isRainbow: boolean;
  fontSize: number;
  value: string;
}

export const BrushModal: React.FC<Props> = ({
  request,
  isActive,
  onReady,
  onDirtyChange,
  onRequestClose,
  onClose,
  onToast,
}) => {
  const [tool, setTool] = useState<BrushToolId>(
    request.mode === 'annotate-image' ? 'arrow' : 'pan'
  );
  const [colorIdx, setColorIdx] = useState<number>(request.mode === 'annotate-image' ? 1 : 5);
  const [customHex, setCustomHex] = useState<string>('#ff3b30');
  const [useCustomColor, setUseCustomColor] = useState(false);
  const [brushColorOpen, setBrushColorOpen] = useState(false);
  const [brushPickerPos, setBrushPickerPos] = useState<{ left: number; top: number }>({ left: 16, top: 120 });
  const [customBrushColors, setCustomBrushColors] = useState<string[]>(() =>
    loadCustomColors('sapphire_custom_brush_colors', DEFAULT_CUSTOM_BRUSH_COLORS)
  );
  const brushColorBtnRef = useRef<HTMLButtonElement | null>(null);
  const brushPickerRef = useRef<HTMLDivElement | null>(null);

  const [lineWidth, setLineWidth] = useState<number>(4);
  const [textFontSize, setTextFontSize] = useState<number>(22);
  const [eraserSize, setEraserSize] = useState<number>(22);
  const [strokeStyle, setStrokeStyle] = useState<BrushStrokeStyle>('solid');
  const [showBindHint, setShowBindHint] = useState(false);
  const [boardMode, setBoardMode] = useState<BoardMode>('whiteboard');
  const [canvasSize, setCanvasSize] = useState({ w: 1200, h: 720 });
  const [baseSize, setBaseSize] = useState({ w: 1000, h: 600 });
  const [viewScale, setViewScale] = useState(1);
  const [viewOffset, setViewOffset] = useState({ x: 0, y: 0 });
  const [spacePanning, setSpacePanning] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const [showHud, setShowHud] = useState(false);
  const [selectedCount, setSelectedCount] = useState(0);
  const [croppingId, setCroppingId] = useState<string | null>(null);
  const [selectedImageId, setSelectedImageId] = useState<string | null>(null);
  const croppingIdRef = useRef<string | null>(null);
  croppingIdRef.current = croppingId;
  const imageHandleDragRef = useRef<{
    elementId: string;
    mode: 'resize' | 'crop';
    handle: 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'w' | 'e';
    startRect: { x: number; y: number; w: number; h: number };
    startCrop: { x: number; y: number; w: number; h: number };
    fullRect: { x: number; y: number; w: number; h: number };
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [autoSaving, setAutoSaving] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState('');
  const savingRef = useRef(false);
  const autoSaveTimerRef = useRef<number | null>(null);
  const pendingCloseAfterSaveRef = useRef(false);
  const handleSaveRef = useRef<
    (replaceExisting: boolean, opts?: { closeAfter?: boolean; silent?: boolean }) => Promise<void>
  >(async () => {});
  const [loading, setLoading] = useState(true);
  const [canvasReady, setCanvasReady] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const dirtyRef = useRef(false);
  const savedSnapshotRef = useRef<string | null>(null);
  const [historyMeta, setHistoryMeta] = useState({ undo: 0, redo: 0 });
  const [elementCount, setElementCount] = useState(0);
  const [drawingId, setDrawingId] = useState<string | undefined>(request.drawingId);
  const drawingIdRef = useRef<string | undefined>(request.drawingId);
  drawingIdRef.current = drawingId;
  const [baseImgFileName, setBaseImgFileName] = useState<string>(request.baseImageFileName || '');

  const [inlineInput, setInlineInput] = useState<InlineTextState>({
    visible: false,
    editingId: null,
    x: 0,
    y: 0,
    screenX: 0,
    screenY: 0,
    color: '#ff3b30',
    isRainbow: false,
    fontSize: 22,
    value: '',
  });

  const stageRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const layerCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const cursorStageRef = useRef<{ x: number; y: number } | null>(null);
  const eraserSizeRef = useRef<number>(22);
  eraserSizeRef.current = eraserSize;
  const minimapCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const minimapMetaRef = useRef({
    worldX: 0,
    worldY: 0,
    scale: 1,
    originX: 0,
    originY: 0,
    dragging: false,
  });
  const textInputRef = useRef<HTMLTextAreaElement | null>(null);
  const bgImgRef = useRef<HTMLImageElement | null>(null);
  const elementsRef = useRef<BrushElement[]>([]);
  const activeElRef = useRef<BrushElement | null>(null);
  const undoRef = useRef<BrushElement[][]>([]);
  const redoRef = useRef<BrushElement[][]>([]);
  const selectedIdRef = useRef<string | null>(null);
  const selectedIdsRef = useRef<Set<string>>(new Set());
  const lassoRef = useRef<{ points: BrushPoint[]; baseIds: string[] } | null>(null);
  const hoveredIdRef = useRef<string | null>(null);
  const handleDragRef = useRef<{ elementId: string; handle: 'start' | 'mid' | 'end' } | null>(null);
  const bindPreviewRef = useRef<{ target: BrushElement; point: BrushPoint } | null>(null);
  const strokeStyleRef = useRef<BrushStrokeStyle>('solid');
  strokeStyleRef.current = strokeStyle;
  const nextStepRef = useRef<number>(1);
  const inlineInputRef = useRef(inlineInput);
  inlineInputRef.current = inlineInput;

  // Grouped undo state for MacBrush scroll-wheel resizing
  const lastResizeRef = useRef<{ id: string | null; at: number }>({ id: null, at: 0 });
  // Floating live cursor size preview pill (canvas-overlay space)
  const previewRef = useRef<{
    kind: 'brush' | 'text';
    value: number;
    color: string;
    isRainbow: boolean;
    stageX: number;
    stageY: number;
    until: number;
  } | null>(null);
  const previewRafRef = useRef<number | null>(null);

  const dragStateRef = useRef<{
    isDown: boolean;
    start: BrushPoint | null;
    last: BrushPoint | null;
    undoPushed: boolean;
  }>({ isDown: false, start: null, last: null, undoPushed: false });
  const panDragRef = useRef({
    active: false,
    pointerId: -1,
    startX: 0,
    startY: 0,
    originX: 0,
    originY: 0,
  });
  const appliedInitialViewportRef = useRef(false);
  const readySignaledRef = useRef(false);

  const toolRef = useRef(tool);
  const lineWidthRef = useRef(lineWidth);
  const textFontSizeRef = useRef(textFontSize);
  const boardModeRef = useRef(boardMode);
  const canvasSizeRef = useRef(canvasSize);
  const baseSizeRef = useRef(baseSize);
  const viewScaleRef = useRef(viewScale);
  const viewOffsetRef = useRef(viewOffset);
  const spacePanningRef = useRef(spacePanning);
  const colorCfgRef = useRef({ colorIdx, customHex, useCustomColor });

  toolRef.current = tool;
  lineWidthRef.current = lineWidth;
  textFontSizeRef.current = textFontSize;
  boardModeRef.current = boardMode;
  canvasSizeRef.current = canvasSize;
  baseSizeRef.current = baseSize;
  viewScaleRef.current = viewScale;
  viewOffsetRef.current = viewOffset;
  spacePanningRef.current = spacePanning;
  colorCfgRef.current = { colorIdx, customHex, useCustomColor };

  const resolveColorCfg = useCallback(() => {
    const cfg = colorCfgRef.current;
    if (cfg.useCustomColor) return { color: cfg.customHex, isRainbow: false };
    const c = MACBRUSH_COLORS.find((x) => x.id === cfg.colorIdx) || MACBRUSH_COLORS[0];
    return { color: c.hex, isRainbow: c.rainbow };
  }, []);

  // ===== Viewport ↔ World coordinate transform (TRUE vector zoom, zero CSS bitmap blur!) =====
  const getStageTransform = useCallback(() => {
    const stageEl = stageRef.current;
    const sr = stageEl ? stageEl.getBoundingClientRect() : { width: 1000, height: 600, left: 0, top: 0 };
    const sw = Math.max(1, sr.width);
    const sh = Math.max(1, sr.height);
    const cw = Math.max(1, canvasSizeRef.current.w);
    const ch = Math.max(1, canvasSizeRef.current.h);
    const bw = Math.max(1, baseSizeRef.current.w);
    const bh = Math.max(1, baseSizeRef.current.h);
    const s = viewScaleRef.current;
    const off = viewOffsetRef.current;
    const scaleX = (bw * s) / cw;
    const scaleY = (bh * s) / ch;
    const originX = sw / 2 + off.x - (bw * s) / 2;
    const originY = sh / 2 + off.y - (bh * s) / 2;
    return { sw, sh, left: sr.left, top: sr.top, cw, ch, scaleX, scaleY, originX, originY };
  }, []);

  // ===== Main canvas render: crisp Retina vector redraw at ANY zoom level (10% - 3200%) =====
  const renderCanvas = useCallback(
    (includeSelection = true) => {
      const canvas = canvasRef.current;
      const stageEl = stageRef.current;
      if (!canvas || !stageEl) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      const { sw, sh, cw, ch, scaleX, scaleY, originX, originY } = getStageTransform();
      const effScale = Math.max(0.05, Math.min(scaleX, scaleY));
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const pw = Math.max(1, Math.round(sw * dpr));
      const ph = Math.max(1, Math.round(sh * dpr));
      if (canvas.width !== pw || canvas.height !== ph) {
        canvas.width = pw;
        canvas.height = ph;
      }

      // 1. Background fill & adaptive infinite crisp dot grid (screen-space dots stay razor sharp!)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const bgImg = bgImgRef.current;
      if (bgImg && bgImg.complete && bgImg.naturalWidth > 0) {
        ctx.fillStyle = '#111318';
        ctx.fillRect(0, 0, sw, sh);
        ctx.save();
        ctx.setTransform(dpr * scaleX, 0, 0, dpr * scaleY, dpr * originX, dpr * originY);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, cw, ch);
        ctx.imageSmoothingEnabled = effScale < 2.2;
        ctx.drawImage(bgImg, 0, 0, cw, ch);
        ctx.strokeStyle = 'rgba(255,255,255,0.12)';
        ctx.lineWidth = 1 / Math.max(0.1, effScale);
        ctx.strokeRect(0, 0, cw, ch);
        ctx.restore();
      } else {
        const isDark = boardModeRef.current === 'blackboard';
        ctx.fillStyle = isDark ? '#1c1e24' : '#fafafc';
        ctx.fillRect(0, 0, sw, sh);

        // Adaptive infinite dot grid (fixed 1.15px CSS radius regardless of zoom!)
        let gridStep = 28;
        while (gridStep * effScale < 18) gridStep *= 2;
        while (gridStep * effScale > 120) gridStep /= 2;
        const startX = Math.floor(-originX / scaleX / gridStep) * gridStep;
        const endX = Math.ceil((sw - originX) / scaleX / gridStep) * gridStep;
        const startY = Math.floor(-originY / scaleY / gridStep) * gridStep;
        const endY = Math.ceil((sh - originY) / scaleY / gridStep) * gridStep;
        ctx.fillStyle = isDark ? 'rgba(255,255,255,0.085)' : 'rgba(0,0,0,0.095)';
        ctx.beginPath();
        for (let wy = startY; wy <= endY; wy += gridStep) {
          const sy = originY + wy * scaleY;
          for (let wx = startX; wx <= endX; wx += gridStep) {
            const sx = originX + wx * scaleX;
            ctx.moveTo(sx + 1.15, sy);
            ctx.arc(sx, sy, 1.15, 0, Math.PI * 2);
          }
        }
        ctx.fill();
      }

      // 2. Render EVERY annotation as crisp native vectors in zoomed world space!
      // When any path-eraser stroke exists, composite annotations onto a transparent offscreen layer
      // so `destination-out` erases ONLY drawn pixels — never the dot grid or base screenshot!
      const editingId = inlineInputRef.current.visible ? inlineInputRef.current.editingId : null;
      const cropActiveId = croppingIdRef.current;
      const hasEraser =
        elementsRef.current.some((el) => el.type === 'eraser') ||
        activeElRef.current?.type === 'eraser';

      const drawAnnotationLayer = (targetCtx: CanvasRenderingContext2D, withSel: boolean) => {
        targetCtx.save();
        targetCtx.setTransform(dpr * scaleX, 0, 0, dpr * scaleY, dpr * originX, dpr * originY);
        for (const el of elementsRef.current) {
          if (editingId && el.id === editingId) continue;
          if (el.type === 'image' && el.imageFileName) {
            const cached = getCachedCanvasImage(el.imageFileName);
            if (!cached) {
              requestCanvasImage(el.imageFileName, () => {
                window.requestAnimationFrame(() => renderCanvasRef.current(true));
              });
            } else if (cropActiveId === el.id && el.rect) {
              // Draw ghosted full uncropped image underneath so user sees exactly what is trimmed
              const c = el.crop || { x: 0, y: 0, w: 1, h: 1 };
              const fullW = el.rect.w / Math.max(0.01, c.w);
              const fullH = el.rect.h / Math.max(0.01, c.h);
              const fullX = el.rect.x - c.x * fullW;
              const fullY = el.rect.y - c.y * fullH;
              targetCtx.save();
              targetCtx.globalAlpha = 0.28;
              targetCtx.drawImage(cached, fullX, fullY, fullW, fullH);
              targetCtx.restore();
            }
          }
          drawElement(targetCtx, el, withSel && selectedIdsRef.current.has(el.id));
        }
        if (activeElRef.current) {
          drawElement(targetCtx, activeElRef.current, false);
        }
        targetCtx.restore();
      };

      if (hasEraser) {
        if (!layerCanvasRef.current) layerCanvasRef.current = document.createElement('canvas');
        const layer = layerCanvasRef.current;
        if (layer.width !== pw || layer.height !== ph) {
          layer.width = pw;
          layer.height = ph;
        }
        const lctx = layer.getContext('2d');
        if (lctx) {
          lctx.setTransform(1, 0, 0, 1, 0, 0);
          lctx.clearRect(0, 0, pw, ph);
          drawAnnotationLayer(lctx, false);
          ctx.save();
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.drawImage(layer, 0, 0);
          ctx.restore();
        }
        // Draw selection rings AFTER compositing so eraser strokes never cut through UI outlines
        if (includeSelection && selectedIdsRef.current.size > 0) {
          ctx.save();
          ctx.setTransform(dpr * scaleX, 0, 0, dpr * scaleY, dpr * originX, dpr * originY);
          for (const el of elementsRef.current) {
            if (!selectedIdsRef.current.has(el.id)) continue;
            if (el.type !== 'arrow' && el.type !== 'line' && el.type !== 'image' && el.type !== 'eraser') {
              drawSelectionRing(ctx, el, false);
            }
          }
          ctx.restore();
        }
      } else {
        drawAnnotationLayer(ctx, includeSelection);
      }
    },
    [getStageTransform]
  );

  // ===== Offscreen export canvas (exact logical output, independent of live viewport zoom/pan) =====
  const renderExportCanvas = useCallback((): HTMLCanvasElement => {
    const { w: cw, h: ch } = canvasSizeRef.current;
    const bgImg = bgImgRef.current;
    let exX = 0;
    let exY = 0;
    let exW = cw;
    let exH = ch;

    // On blank infinite boards, tightly crop around actual drawn elements (+ clean 32px margin)
    // so small sketches in notes stay compact instead of dragging in a giant empty 16:10 screen box
    if (!bgImg && elementsRef.current.length > 0) {
      let elMinX = Infinity;
      let elMinY = Infinity;
      let elMaxX = -Infinity;
      let elMaxY = -Infinity;
      for (const el of elementsRef.current) {
        if (el.type === 'eraser') continue;
        const b = getBounds(el);
        if (!Number.isFinite(b.x) || !Number.isFinite(b.y) || b.w <= 0 || b.h <= 0) continue;
        elMinX = Math.min(elMinX, b.x);
        elMinY = Math.min(elMinY, b.y);
        elMaxX = Math.max(elMaxX, b.x + b.w);
        elMaxY = Math.max(elMaxY, b.y + b.h);
      }
      if (Number.isFinite(elMinX) && Number.isFinite(elMaxX)) {
        const pad = 32;
        exX = Math.floor(elMinX - pad);
        exY = Math.floor(elMinY - pad);
        exW = Math.max(1, Math.ceil(elMaxX - elMinX + pad * 2));
        exH = Math.max(1, Math.ceil(elMaxY - elMinY + pad * 2));
      }
    }

    // Clamp export bitmap safely within Chromium/GPU limits (prevents toDataURL returning "data:,")
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const MAX_SIDE = 4096;
    const MAX_AREA = 12_000_000;
    const sideScale = MAX_SIDE / Math.max(1, exW, exH);
    const areaScale = Math.sqrt(MAX_AREA / Math.max(1, exW * exH));
    const exportScale = Math.max(0.01, Math.min(dpr, sideScale, areaScale));
    const pw = Math.max(1, Math.min(MAX_SIDE, Math.round(exW * exportScale)));
    const ph = Math.max(1, Math.min(MAX_SIDE, Math.round(exH * exportScale)));

    const out = document.createElement('canvas');
    out.width = pw;
    out.height = ph;
    const ctx = out.getContext('2d');
    if (!ctx) return out;

    // 1. Background fill + adaptive dot grid (never loops excessively on giant infinite boards)
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (bgImg && bgImg.complete && bgImg.naturalWidth > 0) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, pw, ph);
      ctx.drawImage(bgImg, 0, 0, cw * exportScale, ch * exportScale);
    } else if (boardModeRef.current === 'whiteboard' || boardModeRef.current === 'blackboard') {
      const isDark = boardModeRef.current === 'blackboard';
      ctx.fillStyle = isDark ? '#1c1e24' : '#fafafc';
      ctx.fillRect(0, 0, pw, ph);

      let gridStep = 28;
      while (gridStep * exportScale < 16) gridStep *= 2;
      const sx = Math.floor(exX / gridStep) * gridStep;
      const sy = Math.floor(exY / gridStep) * gridStep;
      const dotR = Math.max(0.9, Math.min(1.8, 1.15 * Math.min(dpr, Math.max(0.8, exportScale))));
      ctx.fillStyle = isDark ? 'rgba(255,255,255,0.085)' : 'rgba(0,0,0,0.095)';
      ctx.beginPath();
      for (let wy = sy; wy <= exY + exH; wy += gridStep) {
        const py = (wy - exY) * exportScale;
        for (let wx = sx; wx <= exX + exW; wx += gridStep) {
          const px = (wx - exX) * exportScale;
          ctx.moveTo(px + dotR, py);
          ctx.arc(px, py, dotR, 0, Math.PI * 2);
        }
      }
      ctx.fill();
    }

    // 2. Render all vector elements cleanly scaled into the safe PNG buffer
    const hasExportEraser = elementsRef.current.some((el) => el.type === 'eraser');
    if (hasExportEraser) {
      const layer = document.createElement('canvas');
      layer.width = pw;
      layer.height = ph;
      const lctx = layer.getContext('2d');
      if (lctx) {
        lctx.setTransform(exportScale, 0, 0, exportScale, -exX * exportScale, -exY * exportScale);
        for (const el of elementsRef.current) {
          drawElement(lctx, el, false);
        }
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(layer, 0, 0);
        ctx.restore();
      }
    } else {
      ctx.save();
      ctx.setTransform(exportScale, 0, 0, exportScale, -exX * exportScale, -exY * exportScale);
      for (const el of elementsRef.current) {
        drawElement(ctx, el, false);
      }
      ctx.restore();
    }
    return out;
  }, []);

  // ===== Overlay canvas render (hover dashed ring + floating MacBrush cursor preview pills) =====
  const renderOverlay = useCallback(() => {
    const ov = overlayRef.current;
    const stageEl = stageRef.current;
    if (!ov || !stageEl) return;
    const { sw, sh, scaleX, scaleY, originX, originY } = getStageTransform();
    const swPx = Math.max(1, Math.round(sw));
    const shPx = Math.max(1, Math.round(sh));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (ov.width !== Math.round(swPx * dpr) || ov.height !== Math.round(shPx * dpr)) {
      ov.width = Math.round(swPx * dpr);
      ov.height = Math.round(shPx * dpr);
    }
    const ctx = ov.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, sw, sh);

    // 1. Subtle hover ring on hovered annotation (crisp zoomed world-space transform)
    const hovId = hoveredIdRef.current;
    if (hovId && !selectedIdsRef.current.has(hovId) && !dragStateRef.current.isDown) {
      const target = elementsRef.current.find((el) => el.id === hovId);
      if (target) {
        ctx.save();
        ctx.setTransform(dpr * scaleX, 0, 0, dpr * scaleY, dpr * originX, dpr * originY);
        drawSelectionRing(ctx, target, true);
        ctx.restore();
      }
    }

    // 1b. Excalidraw-style bind target highlight (when drawing/dragging arrow endpoint near a box/text)
    if (bindPreviewRef.current) {
      ctx.save();
      ctx.setTransform(dpr * scaleX, 0, 0, dpr * scaleY, dpr * originX, dpr * originY);
      drawBindTargetHighlight(ctx, bindPreviewRef.current.target, bindPreviewRef.current.point);
      ctx.restore();
    }

    // 1c. Excalidraw-style 3-point control handles for selected arrow / line (always crisp screen size!)
    const selId = selectedIdRef.current;
    if (selId) {
      const selEl = elementsRef.current.find((el) => el.id === selId);
      if (selEl && (selEl.type === 'arrow' || selEl.type === 'line') && selEl.start && selEl.end) {
        const toScreen = (p: BrushPoint) => ({
          x: originX + p.x * scaleX,
          y: originY + p.y * scaleY,
        });
        const sp = toScreen(selEl.start);
        const ep = toScreen(selEl.end);
        const mp = toScreen(getMidpointOnLineOrArrow(selEl));

        ctx.save();
        // Start & end hollow circle handles (solid purple ring; slightly larger when bound)
        for (const [pt, isBound] of [
          [sp, Boolean(selEl.startBinding)],
          [ep, Boolean(selEl.endBinding)],
        ] as [BrushPoint, boolean][]) {
          ctx.fillStyle = '#ffffff';
          ctx.strokeStyle = isBound ? '#6347eb' : '#7c6df0';
          ctx.lineWidth = isBound ? 2.4 : 1.9;
          ctx.beginPath();
          ctx.arc(pt.x, pt.y, isBound ? 6 : 5.2, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
        // Midpoint solid purple dot handle (drag to bend arrow into a smooth curve!)
        ctx.fillStyle = '#7c6df0';
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.arc(mp.x, mp.y, 5.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      } else if (selEl && selEl.type === 'image' && selEl.rect) {
        const r = selEl.rect;
        const x1 = originX + r.x * scaleX;
        const y1 = originY + r.y * scaleY;
        const x2 = originX + (r.x + r.w) * scaleX;
        const y2 = originY + (r.y + r.h) * scaleY;
        const mx = (x1 + x2) / 2;
        const my = (y1 + y2) / 2;
        const isCropping = croppingIdRef.current === selEl.id;

        ctx.save();
        if (isCropping) {
          // Rule-of-thirds guides + bold border + 8 crop handles (4 corners + 4 edges)
          ctx.strokeStyle = 'rgba(255, 255, 255, 0.45)';
          ctx.lineWidth = 0.8;
          ctx.beginPath();
          ctx.moveTo(x1 + (x2 - x1) / 3, y1);
          ctx.lineTo(x1 + (x2 - x1) / 3, y2);
          ctx.moveTo(x1 + ((x2 - x1) * 2) / 3, y1);
          ctx.lineTo(x1 + ((x2 - x1) * 2) / 3, y2);
          ctx.moveTo(x1, y1 + (y2 - y1) / 3);
          ctx.lineTo(x2, y1 + (y2 - y1) / 3);
          ctx.moveTo(x1, y1 + ((y2 - y1) * 2) / 3);
          ctx.lineTo(x2, y1 + ((y2 - y1) * 2) / 3);
          ctx.stroke();

          ctx.strokeStyle = '#3b82f6';
          ctx.lineWidth = 2;
          ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);

          // 4 bold L-corner crop brackets
          const arm = Math.max(10, Math.min(20, Math.min(x2 - x1, y2 - y1) * 0.25));
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 3.5;
          ctx.lineCap = 'square';
          ctx.beginPath();
          ctx.moveTo(x1, y1 + arm); ctx.lineTo(x1, y1); ctx.lineTo(x1 + arm, y1);
          ctx.moveTo(x2 - arm, y1); ctx.lineTo(x2, y1); ctx.lineTo(x2, y1 + arm);
          ctx.moveTo(x1, y2 - arm); ctx.lineTo(x1, y2); ctx.lineTo(x1 + arm, y2);
          ctx.moveTo(x2 - arm, y2); ctx.lineTo(x2, y2); ctx.lineTo(x2, y2 - arm);
          ctx.stroke();
          ctx.strokeStyle = '#2563eb';
          ctx.lineWidth = 2;
          ctx.stroke();

          // 4 edge midpoint pill bars (top / bottom / left / right)
          ctx.fillStyle = '#2563eb';
          ctx.strokeStyle = '#ffffff';
          ctx.lineWidth = 1.5;
          for (const [bx, by, bw, bh] of [
            [mx - 11, y1 - 3, 22, 6],
            [mx - 11, y2 - 3, 22, 6],
            [x1 - 3, my - 11, 6, 22],
            [x2 - 3, my - 11, 6, 22],
          ]) {
            ctx.beginPath();
            ctx.roundRect(bx, by, bw, bh, 3);
            ctx.fill();
            ctx.stroke();
          }
        } else {
          // Normal select mode: crisp hairline border + 4 corner proportional resize handles
          ctx.strokeStyle = '#3b82f6';
          ctx.lineWidth = 1.4;
          ctx.strokeRect(x1, y1, x2 - x1, y2 - y1);
          ctx.fillStyle = '#ffffff';
          ctx.strokeStyle = '#2563eb';
          ctx.lineWidth = 1.8;
          for (const [hx, hy] of [
            [x1, y1],
            [x2, y1],
            [x1, y2],
            [x2, y2],
          ]) {
            ctx.beginPath();
            ctx.roundRect(hx - 4.5, hy - 4.5, 9, 9, 2);
            ctx.fill();
            ctx.stroke();
          }
        }
        ctx.restore();
      }
    }

    // 1d. Multi-selection group bounding box + individual outline for arrows/lines/images
    if (selectedIdsRef.current.size > 1) {
      let gMinX = Infinity;
      let gMinY = Infinity;
      let gMaxX = -Infinity;
      let gMaxY = -Infinity;
      ctx.save();
      for (const el of elementsRef.current) {
        if (!selectedIdsRef.current.has(el.id)) continue;
        const b = getBounds(el);
        if (!Number.isFinite(b.x) || b.w <= 0 || b.h <= 0) continue;
        gMinX = Math.min(gMinX, b.x);
        gMinY = Math.min(gMinY, b.y);
        gMaxX = Math.max(gMaxX, b.x + b.w);
        gMaxY = Math.max(gMaxY, b.y + b.h);
        if (el.type === 'arrow' || el.type === 'line' || el.type === 'image') {
          ctx.strokeStyle = 'rgba(59, 130, 246, 0.55)';
          ctx.lineWidth = 1;
          ctx.setLineDash([3, 3]);
          ctx.strokeRect(
            originX + b.x * scaleX,
            originY + b.y * scaleY,
            b.w * scaleX,
            b.h * scaleY
          );
        }
      }
      if (Number.isFinite(gMinX)) {
        const pad = 6;
        const sx = originX + gMinX * scaleX - pad;
        const sy = originY + gMinY * scaleY - pad;
        const swBox = (gMaxX - gMinX) * scaleX + pad * 2;
        const shBox = (gMaxY - gMinY) * scaleY + pad * 2;
        ctx.fillStyle = 'rgba(59, 130, 246, 0.045)';
        ctx.strokeStyle = '#3b82f6';
        ctx.lineWidth = 1.4;
        ctx.setLineDash([5, 4]);
        ctx.fillRect(sx, sy, swBox, shBox);
        ctx.strokeRect(sx, sy, swBox, shBox);
        ctx.setLineDash([]);
        ctx.fillStyle = '#ffffff';
        ctx.strokeStyle = '#3b82f6';
        ctx.lineWidth = 1.4;
        for (const [cx, cy] of [
          [sx, sy],
          [sx + swBox, sy],
          [sx, sy + shBox],
          [sx + swBox, sy + shBox],
        ]) {
          ctx.beginPath();
          ctx.rect(cx - 3.5, cy - 3.5, 7, 7);
          ctx.fill();
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    // 1e. Live freehand lasso selection loop
    if (lassoRef.current && lassoRef.current.points.length >= 2) {
      const pts = lassoRef.current.points;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(originX + pts[0].x * scaleX, originY + pts[0].y * scaleY);
      for (let i = 1; i < pts.length; i++) {
        ctx.lineTo(originX + pts[i].x * scaleX, originY + pts[i].y * scaleY);
      }
      ctx.closePath();
      ctx.fillStyle = 'rgba(59, 130, 246, 0.10)';
      ctx.fill();
      ctx.strokeStyle = '#3b82f6';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 4]);
      ctx.stroke();
      ctx.setLineDash([]);
      // Start point anchor dot
      ctx.fillStyle = '#3b82f6';
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(originX + pts[0].x * scaleX, originY + pts[0].y * scaleY, 3.8, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // 1f. Circular live eraser cursor ring (visible on both light and dark boards)
    if (toolRef.current === 'eraser' && cursorStageRef.current) {
      const { x: cx, y: cy } = cursorStageRef.current;
      const r = clampEraserSize(eraserSizeRef.current) * 0.5;
      ctx.save();
      ctx.fillStyle =
        boardModeRef.current === 'blackboard'
          ? 'rgba(255, 255, 255, 0.14)'
          : 'rgba(15, 23, 42, 0.08)';
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.strokeStyle = 'rgba(15, 23, 42, 0.72)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
    }

    // 2. Floating MacBrush live cursor size pill (dot + 4.5px or Aa 24pt)
    const p = previewRef.current;
    if (p) {
      const remain = p.until - nowSec();
      if (remain > 0) {
        const alpha = remain < 0.25 ? Math.max(0, remain / 0.25) : 1;
        if (p.kind === 'text') {
          drawTextSizePreview(ctx, p.stageX, p.stageY, p.value, p.color, p.isRainbow, alpha);
        } else {
          drawBrushSizePreview(ctx, p.stageX, p.stageY, p.value, p.color, p.isRainbow, alpha);
        }
      } else {
        previewRef.current = null;
      }
    }
  }, [getStageTransform]);

  const schedulePreviewTick = useCallback(() => {
    if (previewRafRef.current !== null) return;
    const tick = () => {
      previewRafRef.current = null;
      renderOverlay();
      if (previewRef.current && previewRef.current.until > nowSec()) {
        previewRafRef.current = window.requestAnimationFrame(tick);
      }
    };
    previewRafRef.current = window.requestAnimationFrame(tick);
  }, [renderOverlay]);

  useEffect(() => {
    return () => {
      if (previewRafRef.current !== null) {
        window.cancelAnimationFrame(previewRafRef.current);
      }
    };
  }, []);

  const showCursorPreview = useCallback(
    (
      kind: 'brush' | 'text',
      value: number,
      clientX: number,
      clientY: number,
      color?: string,
      isRainbow?: boolean
    ) => {
      const stageEl = stageRef.current;
      if (!stageEl) return;
      const sr = stageEl.getBoundingClientRect();
      const cfg = resolveColorCfg();
      previewRef.current = {
        kind,
        value,
        color: color ?? cfg.color,
        isRainbow: isRainbow ?? cfg.isRainbow,
        stageX: clientX - sr.left,
        stageY: clientY - sr.top,
        until: nowSec() + 0.9,
      };
      schedulePreviewTick();
    },
    [resolveColorCfg, schedulePreviewTick]
  );

  // ===== MacBrush Bottom-Right Minimap Renderer =====
  const renderMinimap = useCallback(() => {
    const mc = minimapCanvasRef.current;
    const stageEl = stageRef.current;
    if (!mc || !stageEl) return;
    const mapW = 168;
    const mapH = 88;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (mc.width !== Math.round(mapW * dpr) || mc.height !== Math.round(mapH * dpr)) {
      mc.width = Math.round(mapW * dpr);
      mc.height = Math.round(mapH * dpr);
    }
    const ctx = mc.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, mapW, mapH);

    const cw = canvasSizeRef.current.w;
    const ch = canvasSizeRef.current.h;
    const bw = baseSizeRef.current.w;
    const bh = baseSizeRef.current.h;
    const sr = stageEl.getBoundingClientRect();
    const s = viewScaleRef.current;
    const off = viewOffsetRef.current;
    const isDark = boardModeRef.current === 'blackboard';

    // Visible viewport mapped into canvas world coordinates
    const scaleX = (bw * s) / Math.max(1, cw);
    const scaleY = (bh * s) / Math.max(1, ch);
    const frameLeft = sr.width / 2 + off.x - (bw * s) / 2;
    const frameTop = sr.height / 2 + off.y - (bh * s) / 2;
    const vpX = -frameLeft / Math.max(0.0001, scaleX);
    const vpY = -frameTop / Math.max(0.0001, scaleY);
    const vpW = sr.width / Math.max(0.0001, scaleX);
    const vpH = sr.height / Math.max(0.0001, scaleY);

    let minX = Math.min(0, vpX);
    let minY = Math.min(0, vpY);
    let maxX = Math.max(cw, vpX + vpW);
    let maxY = Math.max(ch, vpY + vpH);

    for (const el of elementsRef.current) {
      if (el.type === 'eraser') continue;
      if (el.points?.length) {
        for (const p of el.points) {
          if (p.x < minX) minX = p.x;
          if (p.x > maxX) maxX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.y > maxY) maxY = p.y;
        }
      } else if (el.start && el.end) {
        minX = Math.min(minX, el.start.x, el.end.x);
        minY = Math.min(minY, el.start.y, el.end.y);
        maxX = Math.max(maxX, el.start.x, el.end.x);
        maxY = Math.max(maxY, el.start.y, el.end.y);
      } else if (el.rect) {
        minX = Math.min(minX, el.rect.x);
        minY = Math.min(minY, el.rect.y);
        maxX = Math.max(maxX, el.rect.x + el.rect.w);
        maxY = Math.max(maxY, el.rect.y + el.rect.h);
      } else if (el.center) {
        minX = Math.min(minX, el.center.x - 24);
        minY = Math.min(minY, el.center.y - 24);
        maxX = Math.max(maxX, el.center.x + 24);
        maxY = Math.max(maxY, el.center.y + 24);
      } else if (el.pos) {
        minX = Math.min(minX, el.pos.x - 16);
        minY = Math.min(minY, el.pos.y - 16);
        maxX = Math.max(maxX, el.pos.x + 80);
        maxY = Math.max(maxY, el.pos.y + 36);
      }
    }

    const spanW = Math.max(1, maxX - minX);
    const spanH = Math.max(1, maxY - minY);
    const pad = Math.max(40, Math.max(spanW, spanH) * 0.08);
    const wx = minX - pad;
    const wy = minY - pad;
    const ww = spanW + pad * 2;
    const wh = spanH + pad * 2;

    const mScale = Math.min(mapW / ww, mapH / wh);
    const originX = (mapW - ww * mScale) * 0.5;
    const originY = (mapH - wh * mScale) * 0.5;
    minimapMetaRef.current = {
      ...minimapMetaRef.current,
      worldX: wx,
      worldY: wy,
      scale: mScale,
      originX,
      originY,
    };

    const mx = (x: number) => originX + (x - wx) * mScale;
    const my = (y: number) => originY + (y - wy) * mScale;

    // Origin canvas frame
    ctx.fillStyle = isDark ? 'rgba(255,255,255,0.06)' : 'rgba(255,255,255,0.75)';
    ctx.fillRect(mx(0), my(0), cw * mScale, ch * mScale);
    ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.22)' : 'rgba(0,0,0,0.2)';
    ctx.lineWidth = 0.8;
    ctx.setLineDash([2.5, 2]);
    ctx.strokeRect(mx(0), my(0), cw * mScale, ch * mScale);
    ctx.setLineDash([]);

    // Mini element thumbnails
    for (const el of elementsRef.current) {
      if (el.type === 'eraser') continue;
      const col = el.isRainbow ? '#af52de' : el.color;
      if ((el.type === 'pen' || el.type === 'highlighter') && el.points?.length) {
        ctx.strokeStyle = col;
        ctx.lineWidth = Math.max(1, Math.min(2.2, el.width * mScale * 2));
        ctx.beginPath();
        ctx.moveTo(mx(el.points[0].x), my(el.points[0].y));
        const step = Math.max(1, Math.floor(el.points.length / 24));
        for (let i = step; i < el.points.length; i += step) {
          ctx.lineTo(mx(el.points[i].x), my(el.points[i].y));
        }
        const last = el.points[el.points.length - 1];
        ctx.lineTo(mx(last.x), my(last.y));
        ctx.stroke();
      } else if ((el.type === 'arrow' || el.type === 'line') && el.start && el.end) {
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(mx(el.start.x), my(el.start.y));
        ctx.lineTo(mx(el.end.x), my(el.end.y));
        ctx.stroke();
      } else if (el.rect) {
        ctx.fillStyle = el.type === 'mosaic' ? 'rgba(130,136,150,0.55)' : col;
        ctx.globalAlpha = 0.55;
        ctx.fillRect(mx(el.rect.x), my(el.rect.y), Math.max(2, el.rect.w * mScale), Math.max(2, el.rect.h * mScale));
        ctx.globalAlpha = 1;
      } else if (el.center) {
        ctx.fillStyle = col;
        ctx.beginPath();
        ctx.arc(mx(el.center.x), my(el.center.y), 2.5, 0, Math.PI * 2);
        ctx.fill();
      } else if (el.pos) {
        ctx.fillStyle = col;
        ctx.globalAlpha = 0.65;
        ctx.fillRect(mx(el.pos.x), my(el.pos.y), Math.max(6, 40 * mScale), Math.max(3, 14 * mScale));
        ctx.globalAlpha = 1;
      }
    }

    // Active blue viewport box
    ctx.fillStyle = 'rgba(0, 122, 255, 0.14)';
    ctx.fillRect(mx(vpX), my(vpY), Math.max(4, vpW * mScale), Math.max(4, vpH * mScale));
    ctx.strokeStyle = '#007aff';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(mx(vpX), my(vpY), Math.max(4, vpW * mScale), Math.max(4, vpH * mScale));
  }, []);

  const resetViewport = useCallback(() => {
    viewScaleRef.current = 1;
    viewOffsetRef.current = { x: 0, y: 0 };
    setViewScale(1);
    setViewOffset({ x: 0, y: 0 });
    window.requestAnimationFrame(() => {
      renderCanvas(true);
      renderOverlay();
      renderMinimap();
    });
  }, [renderCanvas, renderMinimap, renderOverlay]);

  const fitAllContent = useCallback(() => {
    const stageEl = stageRef.current;
    const els = elementsRef.current;
    if (!stageEl || !els.length) {
      resetViewport();
      return;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const el of els) {
      if (el.type === 'eraser') continue;
      if (el.points?.length) {
        for (const p of el.points) {
          minX = Math.min(minX, p.x); minY = Math.min(minY, p.y);
          maxX = Math.max(maxX, p.x); maxY = Math.max(maxY, p.y);
        }
      } else if (el.start && el.end) {
        minX = Math.min(minX, el.start.x, el.end.x); minY = Math.min(minY, el.start.y, el.end.y);
        maxX = Math.max(maxX, el.start.x, el.end.x); maxY = Math.max(maxY, el.start.y, el.end.y);
      } else if (el.rect) {
        minX = Math.min(minX, el.rect.x); minY = Math.min(minY, el.rect.y);
        maxX = Math.max(maxX, el.rect.x + el.rect.w); maxY = Math.max(maxY, el.rect.y + el.rect.h);
      } else if (el.center) {
        minX = Math.min(minX, el.center.x - 28); minY = Math.min(minY, el.center.y - 28);
        maxX = Math.max(maxX, el.center.x + 28); maxY = Math.max(maxY, el.center.y + 28);
      } else if (el.pos) {
        minX = Math.min(minX, el.pos.x - 16); minY = Math.min(minY, el.pos.y - 16);
        maxX = Math.max(maxX, el.pos.x + 120); maxY = Math.max(maxY, el.pos.y + 48);
      }
    }
    if (!Number.isFinite(minX)) {
      resetViewport();
      return;
    }
    const cw = canvasSizeRef.current.w;
    const ch = canvasSizeRef.current.h;
    const bw = baseSizeRef.current.w;
    const bh = baseSizeRef.current.h;
    const sr = stageEl.getBoundingClientRect();
    const boxW = Math.max(120, maxX - minX + 96);
    const boxH = Math.max(120, maxY - minY + 96);
    const fitW = ((sr.width - 80) / boxW) * (cw / Math.max(1, bw));
    const fitH = ((sr.height - 140) / boxH) * (ch / Math.max(1, bh));
    const nextS = Math.max(0.1, Math.min(32, +Math.min(fitW, fitH).toFixed(4)));
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const nextO = {
      x: -((cx - cw / 2) / Math.max(1, cw)) * bw * nextS,
      y: -((cy - ch / 2) / Math.max(1, ch)) * bh * nextS,
    };
    viewScaleRef.current = nextS;
    viewOffsetRef.current = nextO;
    setViewScale(nextS);
    setViewOffset(nextO);
    window.requestAnimationFrame(() => {
      renderCanvas(true);
      renderOverlay();
      renderMinimap();
    });
  }, [renderCanvas, renderMinimap, renderOverlay, resetViewport]);

  const jumpToMinimapPoint = useCallback((clientX: number, clientY: number) => {
    const mc = minimapCanvasRef.current;
    if (!mc) return;
    const mr = mc.getBoundingClientRect();
    const meta = minimapMetaRef.current;
    if (meta.scale <= 0.0001) return;
    const lx = clientX - mr.left;
    const ly = clientY - mr.top;
    const worldX = meta.worldX + (lx - meta.originX) / meta.scale;
    const worldY = meta.worldY + (ly - meta.originY) / meta.scale;
    const cw = canvasSizeRef.current.w;
    const ch = canvasSizeRef.current.h;
    const bw = baseSizeRef.current.w;
    const bh = baseSizeRef.current.h;
    const s = viewScaleRef.current;
    const nextO = {
      x: -((worldX - cw / 2) / Math.max(1, cw)) * bw * s,
      y: -((worldY - ch / 2) / Math.max(1, ch)) * bh * s,
    };
    viewOffsetRef.current = nextO;
    setViewOffset(nextO);
    window.requestAnimationFrame(() => {
      renderCanvas(true);
      renderOverlay();
      renderMinimap();
    });
  }, [renderCanvas, renderMinimap, renderOverlay]);

  const zoomByFactor = useCallback(
    (factor: number, clientX?: number, clientY?: number) => {
      const stageEl = stageRef.current;
      const prevS = viewScaleRef.current;
      const nextS = Math.max(0.1, Math.min(32, +(prevS * factor).toFixed(4)));
      const prevO = viewOffsetRef.current;
      let nextO = prevO;
      if (stageEl && typeof clientX === 'number' && typeof clientY === 'number') {
        const stageRect = stageEl.getBoundingClientRect();
        const mx = clientX - (stageRect.left + stageRect.width / 2);
        const my = clientY - (stageRect.top + stageRect.height / 2);
        const ratio = nextS / prevS;
        nextO = {
          x: mx - (mx - prevO.x) * ratio,
          y: my - (my - prevO.y) * ratio,
        };
      }
      viewScaleRef.current = nextS;
      viewOffsetRef.current = nextO;
      setViewScale(nextS);
      setViewOffset(nextO);
      window.requestAnimationFrame(() => {
        renderCanvas(true);
        renderOverlay();
        renderMinimap();
      });
    },
    [renderCanvas, renderMinimap, renderOverlay]
  );

  const syncHistory = useCallback(() => {
    setHistoryMeta({ undo: undoRef.current.length, redo: redoRef.current.length });
  }, []);

  const clearAutoSaveTimer = useCallback(() => {
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
  }, []);

  const scheduleAutoSave = useCallback(
    (delayMs = 1200) => {
      if (request.mode !== 'edit-drawing' || !drawingIdRef.current) return;
      if (savedSnapshotRef.current === null) return;
      clearAutoSaveTimer();
      autoSaveTimerRef.current = window.setTimeout(() => {
        autoSaveTimerRef.current = null;
        if (!dirtyRef.current) return;
        if (dragStateRef.current.isDown || inlineInputRef.current.visible || croppingIdRef.current) {
          scheduleAutoSave(800);
          return;
        }
        if (savingRef.current) {
          scheduleAutoSave(600);
          return;
        }
        void handleSaveRef.current(true, { closeAfter: false, silent: true });
      }, delayMs);
    },
    [clearAutoSaveTimer, request.mode]
  );

  useEffect(() => {
    return () => {
      clearAutoSaveTimer();
    };
  }, [clearAutoSaveTimer]);

  const markDirty = useCallback(
    (next: boolean) => {
      if (dirtyRef.current === next) return;
      dirtyRef.current = next;
      setIsDirty(next);
      onDirtyChange?.(next);
      if (!next) clearAutoSaveTimer();
    },
    [clearAutoSaveTimer, onDirtyChange]
  );

  const syncDirtyFromSnapshot = useCallback(
    (nextBoardMode?: BoardMode) => {
      if (savedSnapshotRef.current === null) return;
      const curBoard = nextBoardMode ?? boardModeRef.current;
      const snap = JSON.stringify({ boardMode: curBoard, elements: elementsRef.current });
      const dirty = snap !== savedSnapshotRef.current;
      markDirty(dirty);
      if (dirty) scheduleAutoSave();
    },
    [markDirty, scheduleAutoSave]
  );

  const pushUndo = useCallback(() => {
    undoRef.current.push(JSON.parse(JSON.stringify(elementsRef.current)));
    if (undoRef.current.length > 80) undoRef.current.shift();
    redoRef.current = [];
    syncHistory();
    markDirty(true);
    scheduleAutoSave();
  }, [syncHistory, markDirty, scheduleAutoSave]);

  const setSelection = useCallback((ids: Iterable<string>) => {
    const next = new Set(ids);
    selectedIdsRef.current = next;
    setSelectedCount(next.size);
    if (next.size === 1) {
      const lone = Array.from(next)[0];
      selectedIdRef.current = lone;
      const el = elementsRef.current.find((x) => x.id === lone);
      setSelectedImageId(el?.type === 'image' ? lone : null);
    } else {
      selectedIdRef.current = null;
      setSelectedImageId(null);
    }
  }, []);

  const getGroupBounds = useCallback((ids: Set<string>) => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const el of elementsRef.current) {
      if (!ids.has(el.id)) continue;
      const b = getBounds(el);
      if (!Number.isFinite(b.x) || b.w <= 0 || b.h <= 0) continue;
      minX = Math.min(minX, b.x);
      minY = Math.min(minY, b.y);
      maxX = Math.max(maxX, b.x + b.w);
      maxY = Math.max(maxY, b.y + b.h);
    }
    if (!Number.isFinite(minX)) return null;
    return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
  }, []);

  const cloneElementsWithBindings = useCallback((sourceIds: Iterable<string>): BrushElement[] => {
    const idSet = new Set(sourceIds);
    const originals = elementsRef.current.filter((el) => idSet.has(el.id));
    if (!originals.length) return [];
    const idMap = new Map<string, string>();
    for (const orig of originals) idMap.set(orig.id, uid());
    return originals.map((orig) => {
      const copy: BrushElement = JSON.parse(JSON.stringify(orig));
      copy.id = idMap.get(orig.id)!;
      copy.createdAt = nowSec();
      if (copy.startBinding) {
        const mapped = idMap.get(copy.startBinding.elementId);
        if (mapped) copy.startBinding = { ...copy.startBinding, elementId: mapped };
        else copy.startBinding = undefined;
      }
      if (copy.endBinding) {
        const mapped = idMap.get(copy.endBinding.elementId);
        if (mapped) copy.endBinding = { ...copy.endBinding, elementId: mapped };
        else copy.endBinding = undefined;
      }
      return copy;
    });
  }, []);

  const applyColorToActive = useCallback(
    (color: string, isRainbow: boolean) => {
      if (inlineInputRef.current.visible) {
        setInlineInput((cur) => ({ ...cur, color, isRainbow }));
        return;
      }
      const ids = selectedIdsRef.current;
      if (!ids.size) return;
      const targets = elementsRef.current.filter(
        (x) =>
          ids.has(x.id) &&
          x.type !== 'mosaic' &&
          x.type !== 'image' &&
          (x.color.toLowerCase() !== color.toLowerCase() || Boolean(x.isRainbow) !== isRainbow)
      );
      if (!targets.length) return;
      pushUndo();
      for (const el of targets) {
        el.color = color;
        el.isRainbow = isRainbow;
      }
      renderCanvas(true);
      renderOverlay();
      renderMinimap();
    },
    [pushUndo, renderCanvas, renderMinimap, renderOverlay]
  );

  const nextStepNumberForColor = (color: string, isRainbow: boolean): number => {
    const key = isRainbow ? 'rainbow' : color.toLowerCase();
    let maxN = 0;
    for (const el of elementsRef.current) {
      if (el.type !== 'stepBadge') continue;
      const ek = el.isRainbow ? 'rainbow' : el.color.toLowerCase();
      if (ek === key && (el.number || 0) > maxN) {
        maxN = el.number || 0;
      }
    }
    return maxN + 1;
  };

  const stepSize = useCallback((delta: number) => {
    const stageEl = stageRef.current;
    const sr = stageEl?.getBoundingClientRect();
    const cx = sr ? sr.left + sr.width / 2 : 400;
    const cy = sr ? sr.top + sr.height / 2 : 300;
    if (toolRef.current === 'text') {
      const nextFs = clampFontSize(textFontSizeRef.current + delta * 2);
      textFontSizeRef.current = nextFs;
      setTextFontSize(nextFs);
      showCursorPreview('text', nextFs, cx, cy);
    } else if (toolRef.current === 'eraser') {
      const nextEs = clampEraserSize(eraserSizeRef.current + delta * 4);
      eraserSizeRef.current = nextEs;
      setEraserSize(nextEs);
      const pos = cursorStageRef.current;
      showCursorPreview('brush', nextEs, pos ? (sr?.left || 0) + pos.x : cx, pos ? (sr?.top || 0) + pos.y : cy, '#64748b', false);
      renderOverlay();
    } else if (toolRef.current !== 'mosaic' && toolRef.current !== 'pan') {
      const nextW = clampLineWidth(lineWidthRef.current + delta * 0.5);
      lineWidthRef.current = nextW;
      setLineWidth(nextW);
      showCursorPreview('brush', nextW, cx, cy);
    }
  }, [renderOverlay, showCursorPreview]);

  const clientToCanvasPoint = useCallback(
    (clientX: number, clientY: number): BrushPoint | null => {
      const { left, top, scaleX, scaleY, originX, originY } = getStageTransform();
      if (scaleX < 0.0001 || scaleY < 0.0001) return null;
      return {
        x: (clientX - left - originX) / scaleX,
        y: (clientY - top - originY) / scaleY,
        t: nowSec(),
      };
    },
    [getStageTransform]
  );

  const findHitElementIndex = useCallback(
    (pt: BrushPoint, preferTextOnly = false): number => {
      const tol = Math.max(6, Math.round(12 / Math.max(0.75, viewScaleRef.current)));
      for (let i = elementsRef.current.length - 1; i >= 0; i--) {
        const el = elementsRef.current[i];
        if (el.type === 'eraser') continue;
        if (preferTextOnly && el.type !== 'text') continue;
        if (el.type === 'mosaic' && toolRef.current !== 'select' && toolRef.current !== 'eraser') continue;
        if (hitTest(el, pt, tol)) return i;
      }
      return -1;
    },
    []
  );

  // ===== Intuitive Wheel Rules =====
  // 1. Typing inline text => live-resize THAT text's fontSize (10–96pt)
  // 2. Hovering an existing element (or selected in Select mode V), excluding mosaic => resize THAT element!
  // 3. Otherwise (empty canvas OR mosaic / pan / eraser tool) => return false so wheel ZOOMS the canvas!
  const tryResizeHoveredOrInline = useCallback(
    (fontDelta: number, lineDelta: number, clientX: number, clientY: number): boolean => {
      if (inlineInputRef.current.visible) {
        const nextFs = clampFontSize(inlineInputRef.current.fontSize + fontDelta);
        if (nextFs !== inlineInputRef.current.fontSize) {
          setTextFontSize(nextFs);
          setInlineInput((cur) => ({ ...cur, fontSize: nextFs }));
          showCursorPreview(
            'text',
            nextFs,
            clientX,
            clientY,
            inlineInputRef.current.color,
            inlineInputRef.current.isRainbow
          );
        }
        return true;
      }

      const t = toolRef.current;
      // Only zoom the whole canvas for select (V) / mosaic / pan / eraser!
      // Element-level wheel resizing requires activating the matching tool (e.g. T for text).
      if (t === 'select' || t === 'mosaic' || t === 'pan' || t === 'eraser') return false;

      const pt = clientToCanvasPoint(clientX, clientY);
      let targetIdx = -1;
      if (pt) {
        if (t === 'text') {
          targetIdx = findHitElementIndex(pt, true);
        } else {
          targetIdx = findHitElementIndex(pt, false);
        }
      }

      if (targetIdx < 0) return false;
      const el = elementsRef.current[targetIdx];
      if (el.type === 'mosaic' || el.type === 'image') return false;
      // Only text mode (T) may resize text font size via wheel
      if (el.type === 'text' && t !== 'text') return false;

      const now = nowSec();
      if (lastResizeRef.current.id !== el.id || now - lastResizeRef.current.at > 0.65) {
        pushUndo();
        lastResizeRef.current = { id: el.id, at: now };
      } else {
        lastResizeRef.current.at = now;
      }

      const syncArrowsFor = (movedEl: BrushElement) => {
        for (const a of elementsRef.current) {
          if (a.type !== 'arrow' && a.type !== 'line') continue;
          if (a.startBinding?.elementId === movedEl.id) {
            const pt = resolveBoundPoint(movedEl, a.startBinding);
            if (pt) a.start = pt;
          }
          if (a.endBinding?.elementId === movedEl.id) {
            const pt = resolveBoundPoint(movedEl, a.endBinding);
            if (pt) a.end = pt;
          }
        }
      };

      if (el.type === 'text') {
        const nextFs = clampFontSize((el.fontSize || 20) + fontDelta);
        el.fontSize = nextFs;
        setTextFontSize(nextFs);
        syncArrowsFor(el);
        renderCanvas(true);
        renderMinimap();
        showCursorPreview('text', nextFs, clientX, clientY, el.color, el.isRainbow);
      } else {
        const nextW = clampLineWidth(el.width + lineDelta);
        el.width = nextW;
        setLineWidth(nextW);
        syncArrowsFor(el);
        renderCanvas(true);
        renderMinimap();
        showCursorPreview('brush', nextW, clientX, clientY, el.color, el.isRainbow);
      }
      return true;
    },
    [clientToCanvasPoint, findHitElementIndex, pushUndo, renderCanvas, renderMinimap, showCursorPreview]
  );

  // Non-passive wheel handler:
  // - ⌘/Ctrl + scroll or pinch => ALWAYS zoom canvas centered at cursor
  // - Typing inline text / hovering an arrow, shape, stroke, badge, or text => resize THAT element directly
  // - Empty canvas OR mosaic/pan/eraser => ZOOM canvas smoothly around cursor!
  useEffect(() => {
    const stageEl = stageRef.current;
    if (!stageEl) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (!e.metaKey && !e.ctrlKey) {
        const raw = -e.deltaY;
        if (Math.abs(raw) >= 0.01) {
          const isPrecise = e.deltaMode === 0 && Math.abs(raw) < 40;
          const fontDelta = isPrecise ? raw * 0.45 : raw > 0 ? 2.5 : -2.5;
          const lineDelta = isPrecise ? raw * 0.16 : raw > 0 ? 1.5 : -1.5;
          if (tryResizeHoveredOrInline(fontDelta, lineDelta, e.clientX, e.clientY)) {
            return;
          }
        }
      }
      // Default: smooth cursor-centered canvas zoom!
      const factor = e.ctrlKey
        ? Math.max(0.5, Math.min(2, Math.exp(-e.deltaY * 0.01)))
        : e.deltaMode === 0 && Math.abs(e.deltaY) < 40
          ? Math.max(0.85, Math.min(1.18, Math.exp(-e.deltaY * 0.004)))
          : e.deltaY < 0
            ? 1.12
            : 1 / 1.12;
      zoomByFactor(factor, e.clientX, e.clientY);
    };
    stageEl.addEventListener('wheel', onWheel, { passive: false });
    return () => stageEl.removeEventListener('wheel', onWheel);
  }, [tryResizeHoveredOrInline, zoomByFactor]);

  const loadImageEl = (url: string): Promise<HTMLImageElement> =>
    new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('加载底图失败'));
      img.src = url;
    });

  const isBlankCreate =
    request.mode !== 'edit-drawing' &&
    request.mode !== 'annotate-image' &&
    !request.baseImageUrl &&
    !baseImgFileName;

  // Pre-paint viewport sync: match Lightbox visualRect on Frame 1
  useLayoutEffect(() => {
    const stageEl = stageRef.current;
    if (!stageEl) return;
    const stageRect = stageEl.getBoundingClientRect();
    if (request.initialViewport) {
      const vr = request.initialViewport.visualRect;
      const bSize = computeBaseSize(stageRect.width, stageRect.height, vr.width, vr.height, false);
      baseSizeRef.current = bSize;
      setBaseSize(bSize);
      const matched = matchVisualRect(stageEl, vr, bSize);
      viewScaleRef.current = matched.scale;
      viewOffsetRef.current = matched.offset;
      setViewScale(matched.scale);
      setViewOffset(matched.offset);
    } else if (isBlankCreate && stageRect.width >= 100 && stageRect.height >= 100) {
      const w = Math.round(stageRect.width);
      const h = Math.round(stageRect.height);
      canvasSizeRef.current = { w, h };
      setCanvasSize({ w, h });
      const bSize = { w: stageRect.width, h: stageRect.height };
      baseSizeRef.current = bSize;
      setBaseSize(bSize);
      viewScaleRef.current = 1;
      viewOffsetRef.current = { x: 0, y: 0 };
      setViewScale(1);
      setViewOffset({ x: 0, y: 0 });
    } else {
      const bSize = computeBaseSize(
        stageRect.width,
        stageRect.height,
        canvasSizeRef.current.w,
        canvasSizeRef.current.h,
        isBlankCreate
      );
      baseSizeRef.current = bSize;
      setBaseSize(bSize);
      viewScaleRef.current = 1;
      viewOffsetRef.current = { x: 0, y: 0 };
      setViewScale(1);
      setViewOffset({ x: 0, y: 0 });
    }
  }, [request.initialViewport, isBlankCreate]);

  // Keep baseSize and overlay updated on resize
  useEffect(() => {
    const stageEl = stageRef.current;
    const recalc = () => {
      const el = stageRef.current;
      if (!el) return;
      const stageRect = el.getBoundingClientRect();
      if (stageRect.width < 10 || stageRect.height < 10) return;
      if (isBlankCreate && elementsRef.current.length === 0) {
        const w = Math.round(stageRect.width);
        const h = Math.round(stageRect.height);
        canvasSizeRef.current = { w, h };
        setCanvasSize({ w, h });
        const bSize = { w: stageRect.width, h: stageRect.height };
        baseSizeRef.current = bSize;
        setBaseSize(bSize);
        window.requestAnimationFrame(() => {
          renderCanvas(true);
          renderOverlay();
        });
        return;
      }
      const bSize = computeBaseSize(
        stageRect.width,
        stageRect.height,
        canvasSizeRef.current.w,
        canvasSizeRef.current.h,
        false
      );
      baseSizeRef.current = bSize;
      setBaseSize(bSize);
      window.requestAnimationFrame(renderOverlay);
    };
    window.addEventListener('resize', recalc);
    let ro: ResizeObserver | null = null;
    if (stageEl && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => recalc());
      ro.observe(stageEl);
    }
    return () => {
      window.removeEventListener('resize', recalc);
      ro?.disconnect();
    };
  }, [renderOverlay, renderCanvas, isBlankCreate]);

  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;
  const onToastRef = useRef(onToast);
  onToastRef.current = onToast;
  const renderCanvasRef = useRef(renderCanvas);
  renderCanvasRef.current = renderCanvas;
  const renderOverlayRef = useRef(renderOverlay);
  renderOverlayRef.current = renderOverlay;
  const isBlankCreateRef = useRef(isBlankCreate);
  isBlankCreateRef.current = isBlankCreate;

  // Load existing drawing or base screenshot ONCE per request (never re-fetch on parent re-render!)
  useEffect(() => {
    let cancelled = false;
    const init = async () => {
      let loadedBoardMode: BoardMode = boardModeRef.current;
      try {
        if (request.mode === 'edit-drawing' && request.drawingId) {
          const rec = await api.getDrawing(request.drawingId);
          if (cancelled) return;
          setDrawingId(rec.drawing_id);
          loadedBoardMode = rec.board_mode || 'whiteboard';
          setBoardMode(loadedBoardMode);
          boardModeRef.current = loadedBoardMode;
          setBaseImgFileName(rec.base_image_file_name || '');
          const size = { w: rec.canvas_width || 1200, h: rec.canvas_height || 720 };
          setCanvasSize(size);
          canvasSizeRef.current = size;
          elementsRef.current = Array.isArray(rec.elements) ? rec.elements : [];
          // Auto-realign bound arrows to their target's current bounds on load (heals any previously drifted arrows)
          const elById = new Map(elementsRef.current.map((item) => [item.id, item]));
          for (const a of elementsRef.current) {
            if (a.type !== 'arrow' && a.type !== 'line') continue;
            if (a.startBinding) {
              const tgt = elById.get(a.startBinding.elementId);
              const pt = tgt ? resolveBoundPoint(tgt, a.startBinding) : null;
              if (pt) a.start = pt;
            }
            if (a.endBinding) {
              const tgt = elById.get(a.endBinding.elementId);
              const pt = tgt ? resolveBoundPoint(tgt, a.endBinding) : null;
              if (pt) a.end = pt;
            }
          }
          setElementCount(elementsRef.current.length);
          const maxNum = elementsRef.current
            .filter((e) => e.type === 'stepBadge')
            .reduce((m, e) => Math.max(m, e.number || 0), 0);
          nextStepRef.current = maxNum + 1;

          if (rec.base_image_file_name) {
            const img = await loadImageEl(`/note-img/${rec.base_image_file_name}`);
            if (cancelled) return;
            bgImgRef.current = img;
          }
        } else if (request.mode === 'annotate-image' && request.baseImageUrl) {
          const img = await loadImageEl(request.baseImageUrl);
          if (cancelled) return;
          bgImgRef.current = img;
          const maxDim = 1500;
          let w = img.naturalWidth || 1200;
          let h = img.naturalHeight || 720;
          if (w > maxDim || h > maxDim) {
            const ratio = Math.min(maxDim / w, maxDim / h);
            w = Math.round(w * ratio);
            h = Math.round(h * ratio);
          }
          setCanvasSize({ w, h });
          canvasSizeRef.current = { w, h };
          loadedBoardMode = 'transparent';
          setBoardMode('transparent');
          boardModeRef.current = 'transparent';
        }
      } catch (err: any) {
        onToastRef.current(err?.message || '初始化画板失败');
      } finally {
        if (!cancelled) {
          const stageEl = stageRef.current;
          if (stageEl) {
            const stageRect = stageEl.getBoundingClientRect();
            const bSize = computeBaseSize(
              stageRect.width,
              stageRect.height,
              canvasSizeRef.current.w,
              canvasSizeRef.current.h,
              isBlankCreateRef.current
            );
            baseSizeRef.current = bSize;
            setBaseSize(bSize);
            if (request.initialViewport && !appliedInitialViewportRef.current) {
              const matched = matchVisualRect(
                stageEl,
                request.initialViewport.visualRect,
                bSize
              );
              viewScaleRef.current = matched.scale;
              viewOffsetRef.current = matched.offset;
              setViewScale(matched.scale);
              setViewOffset(matched.offset);
              appliedInitialViewportRef.current = true;
            }
          }
          savedSnapshotRef.current = JSON.stringify({
            boardMode: loadedBoardMode,
            elements: elementsRef.current,
          });
          dirtyRef.current = false;
          setIsDirty(false);
          setLoading(false);
          setCanvasReady(true);
          window.requestAnimationFrame(() => {
            if (cancelled) return;
            renderCanvasRef.current(true);
            renderOverlayRef.current();
            if (!readySignaledRef.current) {
              readySignaledRef.current = true;
              onReadyRef.current?.();
            }
          });
        }
      }
    };
    void init();
    return () => {
      cancelled = true;
    };
  }, [request]);

  useEffect(() => {
    renderCanvas(true);
  }, [boardMode, canvasSize, renderCanvas]);

  // Clear selection when switching away from Select tool so picking a new tool's color won't mutate the old shape
  useEffect(() => {
    if (tool !== 'select' && (selectedIdsRef.current.size > 0 || croppingIdRef.current || lassoRef.current)) {
      setSelection([]);
      lassoRef.current = null;
      setCroppingId(null);
      croppingIdRef.current = null;
      renderCanvas(true);
      renderOverlay();
    } else if (tool !== 'eraser') {
      renderOverlay();
    }
  }, [tool, renderCanvas, renderOverlay, setSelection]);

  const openInlineTextEditor = useCallback(
    (
      pos: BrushPoint,
      color: string,
      isRainbow: boolean,
      fontSize: number,
      value = '',
      editingId: string | null = null
    ) => {
      const { scaleX, scaleY, originX, originY } = getStageTransform();
      setInlineInput({
        visible: true,
        editingId,
        x: pos.x,
        y: pos.y,
        screenX: originX + pos.x * scaleX - 8 * scaleX,
        screenY: originY + pos.y * scaleY - 4 * scaleY,
        color,
        isRainbow,
        fontSize,
        value,
      });
      setTimeout(() => {
        const el = textInputRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        }
        renderCanvas(true);
      }, 0);
    },
    [getStageTransform, renderCanvas]
  );

  const commitInlineText = useCallback(() => {
    const cur = inlineInputRef.current;
    if (!cur.visible) return;
    const text = cur.value.trim();
    const editingId = cur.editingId;
    setInlineInput((prev) => ({ ...prev, visible: false, editingId: null, value: '' }));

    let committedId: string | null = null;
    if (editingId) {
      const existing = elementsRef.current.find((el) => el.id === editingId);
      if (existing) {
        if (!text) {
          pushUndo();
          elementsRef.current = elementsRef.current.filter((el) => el.id !== editingId);
          detachBindingsTo(editingId);
          if (selectedIdsRef.current.has(editingId)) {
            const next = new Set(selectedIdsRef.current);
            next.delete(editingId);
            setSelection(next);
          }
        } else {
          if (existing.text !== text || existing.fontSize !== cur.fontSize) {
            pushUndo();
            existing.text = text;
            existing.fontSize = cur.fontSize;
            existing.color = cur.color;
            existing.isRainbow = cur.isRainbow;
            syncBoundArrows(editingId);
          }
          committedId = editingId;
        }
      }
    } else if (text) {
      const newId = uid();
      pushUndo();
      elementsRef.current.push({
        id: newId,
        type: 'text',
        color: cur.color,
        isRainbow: cur.isRainbow,
        width: lineWidthRef.current,
        pos: { x: cur.x, y: cur.y },
        text,
        fontSize: cur.fontSize,
        createdAt: nowSec(),
      });
      committedId = newId;
    }

    // Match Obsidian/Excalidraw flow: after finishing text, auto-switch to Select/Move tool
    if (committedId) {
      setSelection([committedId]);
      toolRef.current = 'select';
      setTool('select');
    }

    window.requestAnimationFrame(() => {
      setElementCount(elementsRef.current.length);
      renderCanvas(true);
      renderOverlay();
      renderMinimap();
    });
  }, [pushUndo, renderCanvas, renderOverlay, renderMinimap, setSelection]);

  const syncBoundArrows = useCallback((movedId: string, skipIds?: Set<string>) => {
    const target = elementsRef.current.find((e) => e.id === movedId);
    if (!target) return;
    for (const el of elementsRef.current) {
      if (el.type !== 'arrow' && el.type !== 'line') continue;
      if (skipIds?.has(el.id)) continue;
      if (el.startBinding?.elementId === movedId) {
        const pt = resolveBoundPoint(target, el.startBinding);
        if (pt) el.start = pt;
      }
      if (el.endBinding?.elementId === movedId) {
        const pt = resolveBoundPoint(target, el.endBinding);
        if (pt) el.end = pt;
      }
    }
  }, []);

  const detachBindingsTo = useCallback((removedId: string) => {
    for (const el of elementsRef.current) {
      if (el.startBinding?.elementId === removedId) el.startBinding = undefined;
      if (el.endBinding?.elementId === removedId) el.endBinding = undefined;
    }
  }, []);

  const hitTestArrowHandle = useCallback(
    (el: BrushElement, clientX: number, clientY: number): 'start' | 'mid' | 'end' | null => {
      if ((el.type !== 'arrow' && el.type !== 'line') || !el.start || !el.end) return null;
      const { left, top, scaleX, scaleY, originX, originY } = getStageTransform();
      const sx = clientX - left;
      const sy = clientY - top;
      const toScreen = (p: BrushPoint) => ({ x: originX + p.x * scaleX, y: originY + p.y * scaleY });
      const sp = toScreen(el.start);
      const ep = toScreen(el.end);
      const mp = toScreen(getMidpointOnLineOrArrow(el));
      const thresh = 12;
      if (Math.hypot(sx - mp.x, sy - mp.y) <= thresh) return 'mid';
      if (Math.hypot(sx - ep.x, sy - ep.y) <= thresh) return 'end';
      if (Math.hypot(sx - sp.x, sy - sp.y) <= thresh) return 'start';
      return null;
    },
    [getStageTransform]
  );

  const applyStrokeStyleToActive = useCallback(
    (nextStyle: BrushStrokeStyle) => {
      setStrokeStyle(nextStyle);
      strokeStyleRef.current = nextStyle;
      const ids = selectedIdsRef.current;
      if (!ids.size) return;
      const targets = elementsRef.current.filter(
        (el) =>
          ids.has(el.id) &&
          (el.type === 'arrow' ||
            el.type === 'line' ||
            el.type === 'rectangle' ||
            el.type === 'ellipse') &&
          el.strokeStyle !== nextStyle
      );
      if (!targets.length) return;
      pushUndo();
      for (const target of targets) target.strokeStyle = nextStyle;
      renderCanvas(true);
      renderOverlay();
    },
    [pushUndo, renderCanvas, renderOverlay]
  );

  const hitTestImageHandle = useCallback(
    (
      el: BrushElement,
      clientX: number,
      clientY: number,
      isCropping: boolean
    ): 'nw' | 'ne' | 'sw' | 'se' | 'n' | 's' | 'w' | 'e' | null => {
      if (el.type !== 'image' || !el.rect) return null;
      const { left, top, scaleX, scaleY, originX, originY } = getStageTransform();
      const sx = clientX - left;
      const sy = clientY - top;
      const r = el.rect;
      const x1 = originX + r.x * scaleX;
      const y1 = originY + r.y * scaleY;
      const x2 = originX + (r.x + r.w) * scaleX;
      const y2 = originY + (r.y + r.h) * scaleY;
      const mx = (x1 + x2) / 2;
      const my = (y1 + y2) / 2;
      const t = 12;
      if (Math.hypot(sx - x1, sy - y1) <= t) return 'nw';
      if (Math.hypot(sx - x2, sy - y1) <= t) return 'ne';
      if (Math.hypot(sx - x1, sy - y2) <= t) return 'sw';
      if (Math.hypot(sx - x2, sy - y2) <= t) return 'se';
      if (isCropping) {
        if (Math.hypot(sx - mx, sy - y1) <= t) return 'n';
        if (Math.hypot(sx - mx, sy - y2) <= t) return 's';
        if (Math.hypot(sx - x1, sy - my) <= t) return 'w';
        if (Math.hypot(sx - x2, sy - my) <= t) return 'e';
      }
      return null;
    },
    [getStageTransform]
  );

  const insertImageFile = useCallback(
    async (file: File) => {
      if (!file || !file.type.startsWith('image/')) return;
      try {
        const uploaded = await api.uploadImageFile(file, drawingId || request.noteId || '');
        const img = await ensureCanvasImageLoaded(uploaded.file_name);
        const nw = img?.naturalWidth || 800;
        const nh = img?.naturalHeight || 600;
        const { sw, sh, scaleX, scaleY, originX, originY } = getStageTransform();
        const maxWorldW = (sw * 0.56) / Math.max(0.1, scaleX);
        const maxWorldH = (sh * 0.56) / Math.max(0.1, scaleY);
        const fit = Math.min(maxWorldW / nw, maxWorldH / nh, 1);
        const w = Math.max(48, Math.round(nw * fit));
        const h = Math.max(48, Math.round(nh * fit));
        const centerWorldX = (sw / 2 - originX) / Math.max(0.1, scaleX);
        const centerWorldY = (sh / 2 - originY) / Math.max(0.1, scaleY);
        const offsetCount = elementsRef.current.filter((e) => e.type === 'image').length % 5;
        const newId = uid();
        pushUndo();
        elementsRef.current.push({
          id: newId,
          type: 'image',
          color: '#3b82f6',
          width: 2,
          rect: {
            x: Math.round(centerWorldX - w / 2 + offsetCount * 16),
            y: Math.round(centerWorldY - h / 2 + offsetCount * 16),
            w,
            h,
          },
          imageFileName: uploaded.file_name,
          naturalWidth: nw,
          naturalHeight: nh,
          crop: { x: 0, y: 0, w: 1, h: 1 },
          createdAt: nowSec(),
        });
        setSelection([newId]);
        setCroppingId(null);
        croppingIdRef.current = null;
        toolRef.current = 'select';
        setTool('select');
        setElementCount(elementsRef.current.length);
        renderCanvas(true);
        renderOverlay();
        renderMinimap();
        onToastRef.current('已粘贴图片（双击可裁剪）');
      } catch (err: any) {
        onToastRef.current(`粘贴图片失败：${err?.message || '未知错误'}`);
      }
    },
    [drawingId, request.noteId, getStageTransform, pushUndo, renderCanvas, renderOverlay, renderMinimap]
  );

  // Support Ctrl+V / ⌘V pasting screenshots directly into the MacBrush canvas!
  useEffect(() => {
    if (!isActive) return;
    const onPaste = (e: ClipboardEvent) => {
      if (document.querySelector('.modal-backdrop, .lightbox-overlay')) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      const items = e.clipboardData?.items;
      if (!items) return;
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const f = item.getAsFile();
          if (f) {
            e.preventDefault();
            void insertImageFile(f);
            return;
          }
        }
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [isActive, insertImageFile]);

  const handleStagePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement)?.closest?.('.brush-inline-input')) return;
    const shouldPan =
      e.button === 1 ||
      e.button === 2 ||
      (e.button === 0 && (spacePanningRef.current || toolRef.current === 'pan'));
    if (!shouldPan) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    panDragRef.current = {
      active: true,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      originX: viewOffsetRef.current.x,
      originY: viewOffsetRef.current.y,
    };
    setIsPanning(true);
  };

  const handleStagePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (panDragRef.current.active) {
      const nextO = {
        x: panDragRef.current.originX + (e.clientX - panDragRef.current.startX),
        y: panDragRef.current.originY + (e.clientY - panDragRef.current.startY),
      };
      viewOffsetRef.current = nextO;
      setViewOffset(nextO);
      window.requestAnimationFrame(() => {
        renderCanvas(true);
        renderOverlay();
      });
      return;
    }

    const stageEl = stageRef.current;
    if (stageEl) {
      const sr = stageEl.getBoundingClientRect();
      cursorStageRef.current = { x: e.clientX - sr.left, y: e.clientY - sr.top };
      if (toolRef.current === 'eraser') {
        renderOverlay();
      }
    }

    // Track hover element on overlay so user knows wheel will resize THAT arrow/text/shape!
    if (!dragStateRef.current.isDown && !inlineInputRef.current.visible) {
      const pt = clientToCanvasPoint(e.clientX, e.clientY);
      const t = toolRef.current;
      let nextHover: string | null = null;
      if (pt && t !== 'pan' && t !== 'eraser') {
        const idx = findHitElementIndex(pt, t === 'text');
        if (idx >= 0) nextHover = elementsRef.current[idx].id;
      }
      if (nextHover !== hoveredIdRef.current) {
        hoveredIdRef.current = nextHover;
        renderOverlay();
      }
    }
  };

  const handleStagePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!panDragRef.current.active) return;
    if (e.currentTarget.hasPointerCapture?.(panDragRef.current.pointerId)) {
      try {
        e.currentTarget.releasePointerCapture(panDragRef.current.pointerId);
      } catch {
        // ignore
      }
    }
    panDragRef.current.active = false;
    setIsPanning(false);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (e.button !== 0 || spacePanningRef.current || toolRef.current === 'pan') return;
    if (inlineInputRef.current.visible) {
      commitInlineText();
      return;
    }
    const pt = clientToCanvasPoint(e.clientX, e.clientY);
    if (!pt) return;
    const t = toolRef.current;
    const { color: col, isRainbow } = resolveColorCfg();

    e.stopPropagation();
    if (t !== 'text' && t !== 'stepBadge') {
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // ignore synthetic/released pointer capture errors
      }
    }
    dragStateRef.current = { isDown: true, start: pt, last: pt, undoPushed: false };
    hoveredIdRef.current = null;

    if (t === 'pen' || t === 'highlighter') {
      activeElRef.current = {
        id: uid(),
        type: t,
        color: col,
        isRainbow,
        width: lineWidthRef.current,
        points: [pt],
        createdAt: pt.t,
      };
    } else if (t === 'arrow' || t === 'line') {
      const bindSnap = !e.metaKey
        ? findNearestBindable(elementsRef.current, pt, null, e.altKey)
        : null;
      const startPt = bindSnap ? bindSnap.point : { ...pt };
      bindPreviewRef.current = bindSnap ? { target: bindSnap.target, point: bindSnap.point } : null;
      setShowBindHint(true);
      activeElRef.current = {
        id: uid(),
        type: t,
        color: col,
        isRainbow,
        width: lineWidthRef.current,
        strokeStyle: strokeStyleRef.current,
        start: startPt,
        end: { ...startPt },
        startBinding: bindSnap?.binding,
        createdAt: pt.t,
      };
    } else if (t === 'rectangle' || t === 'ellipse') {
      activeElRef.current = {
        id: uid(),
        type: t,
        color: col,
        isRainbow,
        width: lineWidthRef.current,
        strokeStyle: strokeStyleRef.current,
        rect: { x: pt.x, y: pt.y, w: 0, h: 0 },
        filled: e.altKey,
        createdAt: pt.t,
      };
    } else if (t === 'mosaic') {
      activeElRef.current = {
        id: uid(),
        type: 'mosaic',
        color: col,
        width: lineWidthRef.current,
        rect: { x: pt.x, y: pt.y, w: 0, h: 0 },
        seed: Math.floor(Math.random() * 1e9) + 1,
        createdAt: pt.t,
      };
    } else if (t === 'stepBadge') {
      pushUndo();
      elementsRef.current.push({
        id: uid(),
        type: 'stepBadge',
        color: col,
        isRainbow,
        width: lineWidthRef.current,
        center: { x: pt.x, y: pt.y },
        number: nextStepNumberForColor(col, isRainbow),
        createdAt: pt.t,
      });
    } else if (t === 'text') {
      dragStateRef.current.isDown = false;
      const hitIdx = findHitElementIndex(pt, true);
      if (hitIdx >= 0) {
        const el = elementsRef.current[hitIdx];
        if (el.pos) {
          setTextFontSize(el.fontSize || 22);
          openInlineTextEditor(
            el.pos,
            el.color,
            Boolean(el.isRainbow),
            el.fontSize || 22,
            el.text || '',
            el.id
          );
          return;
        }
      }
      openInlineTextEditor(pt, col, isRainbow, textFontSizeRef.current, '', null);
      return;
    } else if (t === 'select') {
      // First check if clicking one of the 3 arrow handles OR 4/8 image resize/crop handles (single selection)
      if (selectedIdsRef.current.size === 1 && selectedIdRef.current) {
        const curSel = elementsRef.current.find((el) => el.id === selectedIdRef.current);
        if (curSel) {
          const hitH = hitTestArrowHandle(curSel, e.clientX, e.clientY);
          if (hitH) {
            handleDragRef.current = { elementId: curSel.id, handle: hitH };
            if (hitH === 'start' || hitH === 'end') setShowBindHint(true);
            renderCanvas(true);
            renderOverlay();
            return;
          }
          if (curSel.type === 'image' && curSel.rect) {
            const isCropping = croppingIdRef.current === curSel.id;
            const imgH = hitTestImageHandle(curSel, e.clientX, e.clientY, isCropping);
            if (imgH) {
              const sc = curSel.crop || { x: 0, y: 0, w: 1, h: 1 };
              const fullW = curSel.rect.w / Math.max(0.01, sc.w);
              const fullH = curSel.rect.h / Math.max(0.01, sc.h);
              const fullRect = {
                x: curSel.rect.x - sc.x * fullW,
                y: curSel.rect.y - sc.y * fullH,
                w: fullW,
                h: fullH,
              };
              imageHandleDragRef.current = {
                elementId: curSel.id,
                mode: isCropping ? 'crop' : 'resize',
                handle: imgH,
                startRect: { ...curSel.rect },
                startCrop: { ...sc },
                fullRect,
              };
              renderCanvas(true);
              renderOverlay();
              return;
            }
          }
        }
      }

      const idx = findHitElementIndex(pt, false);
      const picked = idx >= 0 ? elementsRef.current[idx] : null;
      const isDupKey = e.metaKey || e.ctrlKey;
      const grpBox =
        selectedIdsRef.current.size > 1 ? getGroupBounds(selectedIdsRef.current) : null;
      const insideGroupBox = Boolean(
        grpBox &&
          pt.x >= grpBox.x - 6 &&
          pt.x <= grpBox.x + grpBox.w + 6 &&
          pt.y >= grpBox.y - 6 &&
          pt.y <= grpBox.y + grpBox.h + 6
      );

      if (e.shiftKey && picked && !isDupKey) {
        const next = new Set(selectedIdsRef.current);
        if (next.has(picked.id)) next.delete(picked.id);
        else next.add(picked.id);
        setSelection(next);
        if (croppingIdRef.current) {
          setCroppingId(null);
          croppingIdRef.current = null;
        }
      } else if (picked || insideGroupBox) {
        const movingIds =
          picked && selectedIdsRef.current.has(picked.id)
            ? new Set(selectedIdsRef.current)
            : insideGroupBox && !picked
              ? new Set(selectedIdsRef.current)
              : picked
                ? new Set([picked.id])
                : new Set<string>();

        if (isDupKey && movingIds.size > 0) {
          // ⌘+Drag quick duplicate: clone element(s) with fresh IDs & drag the clones immediately!
          const clones = cloneElementsWithBindings(movingIds);
          if (clones.length) {
            pushUndo();
            elementsRef.current.push(...clones);
            setElementCount(elementsRef.current.length);
            setSelection(clones.map((c) => c.id));
            dragStateRef.current.undoPushed = true;
            if (croppingIdRef.current) {
              setCroppingId(null);
              croppingIdRef.current = null;
            }
          }
        } else {
          setSelection(movingIds);
          if (croppingIdRef.current && (!picked || croppingIdRef.current !== picked.id || movingIds.size !== 1)) {
            setCroppingId(null);
            croppingIdRef.current = null;
          }
        }

        if (
          selectedIdsRef.current.size === 1 &&
          picked &&
          (picked.type === 'arrow' ||
            picked.type === 'line' ||
            picked.type === 'rectangle' ||
            picked.type === 'ellipse')
        ) {
          setStrokeStyle(picked.strokeStyle || 'solid');
        }
      } else {
        // Empty canvas drag in Select mode starts a freehand lasso selection loop!
        const baseIds = e.shiftKey ? Array.from(selectedIdsRef.current) : [];
        if (!e.shiftKey) setSelection([]);
        if (croppingIdRef.current) {
          setCroppingId(null);
          croppingIdRef.current = null;
        }
        lassoRef.current = { points: [pt], baseIds };
      }
    } else if (t === 'eraser') {
      const { scaleX, scaleY } = getStageTransform();
      const effScale = Math.max(0.15, Math.min(16, Math.min(scaleX, scaleY)));
      activeElRef.current = {
        id: uid(),
        type: 'eraser',
        color: '#000000',
        width: clampEraserSize(eraserSizeRef.current) / effScale,
        points: [pt],
        createdAt: pt.t,
      };
    }
    renderCanvas(true);
    renderOverlay();
  };

  const handleCanvasDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const pt = clientToCanvasPoint(e.clientX, e.clientY);
    if (!pt) return;
    // Double-clicking the midpoint handle of an arrow/line snaps it cleanly back to a straight line
    if (selectedIdRef.current) {
      const curSel = elementsRef.current.find((el) => el.id === selectedIdRef.current);
      if (curSel && (curSel.type === 'arrow' || curSel.type === 'line')) {
        const h = hitTestArrowHandle(curSel, e.clientX, e.clientY);
        if (h === 'mid' && curSel.control) {
          e.stopPropagation();
          pushUndo();
          curSel.control = undefined;
          renderCanvas(true);
          renderOverlay();
          renderMinimap();
          return;
        }
      }
    }
    // Double-clicking a pasted image toggles non-destructive 8-handle crop mode!
    const imgIdx = findHitElementIndex(pt, false);
    if (imgIdx >= 0 && elementsRef.current[imgIdx].type === 'image') {
      const targetImg = elementsRef.current[imgIdx];
      e.stopPropagation();
      selectedIdRef.current = targetImg.id;
      setSelectedImageId(targetImg.id);
      toolRef.current = 'select';
      setTool('select');
      const nextCrop = croppingIdRef.current === targetImg.id ? null : targetImg.id;
      croppingIdRef.current = nextCrop;
      setCroppingId(nextCrop);
      renderCanvas(true);
      renderOverlay();
      return;
    }
    const hitIdx = findHitElementIndex(pt, true);
    if (hitIdx >= 0) {
      const el = elementsRef.current[hitIdx];
      if (el.pos) {
        e.stopPropagation();
        setTextFontSize(el.fontSize || 22);
        openInlineTextEditor(
          el.pos,
          el.color,
          Boolean(el.isRainbow),
          el.fontSize || 22,
          el.text || '',
          el.id
        );
      }
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragStateRef.current.isDown) return;
    const pt = clientToCanvasPoint(e.clientX, e.clientY);
    if (!pt) return;
    const t = toolRef.current;
    const start = dragStateRef.current.start!;
    const last = dragStateRef.current.last!;
    const active = activeElRef.current;

    if (imageHandleDragRef.current) {
      const drag = imageHandleDragRef.current;
      const target = elementsRef.current.find((el) => el.id === drag.elementId);
      if (target && target.rect) {
        if (!dragStateRef.current.undoPushed) {
          pushUndo();
          dragStateRef.current.undoPushed = true;
        }
        const h = drag.handle;
        if (drag.mode === 'crop') {
          const { fullRect, startRect } = drag;
          const minWorld = 24;
          let x1 = startRect.x;
          let y1 = startRect.y;
          let x2 = startRect.x + startRect.w;
          let y2 = startRect.y + startRect.h;
          if (h.includes('w')) x1 = Math.max(fullRect.x, Math.min(x2 - minWorld, pt.x));
          if (h.includes('e')) x2 = Math.min(fullRect.x + fullRect.w, Math.max(x1 + minWorld, pt.x));
          if (h.includes('n')) y1 = Math.max(fullRect.y, Math.min(y2 - minWorld, pt.y));
          if (h.includes('s')) y2 = Math.min(fullRect.y + fullRect.h, Math.max(y1 + minWorld, pt.y));
          target.rect = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
          target.crop = {
            x: (x1 - fullRect.x) / fullRect.w,
            y: (y1 - fullRect.y) / fullRect.h,
            w: (x2 - x1) / fullRect.w,
            h: (y2 - y1) / fullRect.h,
          };
          syncBoundArrows(target.id);
        } else {
          // Proportional 4-corner resize anchored on opposite corner
          const sr = drag.startRect;
          const aspect = sr.w / Math.max(1, sr.h);
          const anchorX = h.includes('w') ? sr.x + sr.w : sr.x;
          const anchorY = h.includes('n') ? sr.y + sr.h : sr.y;
          const rawW = Math.max(40, Math.abs(pt.x - anchorX));
          const rawH = Math.max(40, Math.abs(pt.y - anchorY));
          let nextW = rawW;
          let nextH = rawW / aspect;
          if (rawH * aspect > rawW) {
            nextH = rawH;
            nextW = rawH * aspect;
          }
          target.rect = {
            x: h.includes('w') ? anchorX - nextW : anchorX,
            y: h.includes('n') ? anchorY - nextH : anchorY,
            w: nextW,
            h: nextH,
          };
          syncBoundArrows(target.id);
        }
      }
      dragStateRef.current.last = pt;
      renderCanvas(true);
      renderOverlay();
      return;
    }

    if (handleDragRef.current) {
      const { elementId, handle } = handleDragRef.current;
      const target = elementsRef.current.find((el) => el.id === elementId);
      if (target && target.start && target.end) {
        if (!dragStateRef.current.undoPushed) {
          pushUndo();
          dragStateRef.current.undoPushed = true;
        }
        if (handle === 'mid') {
          const straightMid = {
            x: (target.start.x + target.end.x) * 0.5,
            y: (target.start.y + target.end.y) * 0.5,
          };
          const screenDist =
            Math.hypot(pt.x - straightMid.x, pt.y - straightMid.y) *
            Math.max(0.1, getStageTransform().scaleX);
          if (screenDist < 8) {
            target.control = undefined;
          } else {
            target.control = controlPointForMidpoint(target.start, target.end, pt);
          }
          bindPreviewRef.current = null;
        } else {
          const snap = !e.metaKey
            ? findNearestBindable(elementsRef.current, pt, target.id, e.altKey)
            : null;
          const nextPt = snap ? snap.point : e.shiftKey ? snapLine(handle === 'end' ? target.start : target.end, pt) : pt;
          if (handle === 'start') {
            target.start = nextPt;
            target.startBinding = snap?.binding;
          } else {
            target.end = nextPt;
            target.endBinding = snap?.binding;
          }
          bindPreviewRef.current = snap ? { target: snap.target, point: snap.point } : null;
        }
      }
      dragStateRef.current.last = pt;
      renderCanvas(true);
      renderOverlay();
      return;
    }

    if (active) {
      if (t === 'pen' || t === 'highlighter') {
        active.points!.push(pt);
      } else if (t === 'eraser') {
        const sr = stageRef.current?.getBoundingClientRect();
        if (sr) cursorStageRef.current = { x: e.clientX - sr.left, y: e.clientY - sr.top };
        const pts = active.points!;
        const prev = pts[pts.length - 1];
        if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) >= Math.max(0.6, active.width * 0.08)) {
          pts.push(pt);
        }
      } else if (t === 'arrow' || t === 'line') {
        const snap = !e.metaKey
          ? findNearestBindable(elementsRef.current, pt, null, e.altKey)
          : null;
        active.end = snap ? snap.point : e.shiftKey ? snapLine(start, pt) : pt;
        active.endBinding = snap?.binding;
        bindPreviewRef.current = snap ? { target: snap.target, point: snap.point } : null;
      } else if (t === 'rectangle' || t === 'ellipse') {
        active.rect = makeRect(start, pt, e.shiftKey);
        active.filled = e.altKey;
      } else if (t === 'mosaic') {
        active.rect = makeRect(start, pt, false);
      }
    } else if (t === 'select' && lassoRef.current) {
      const lasso = lassoRef.current;
      const prev = lasso.points[lasso.points.length - 1];
      const { scaleX, scaleY } = getStageTransform();
      const minWorldStep = 3 / Math.max(0.15, Math.min(scaleX, scaleY));
      if (!prev || Math.hypot(pt.x - prev.x, pt.y - prev.y) >= minWorldStep) {
        lasso.points.push(pt);
      }
      const hitIds = new Set<string>(lasso.baseIds);
      if (lasso.points.length >= 3) {
        for (const el of elementsRef.current) {
          if (elementInsideLasso(el, lasso.points)) {
            hitIds.add(el.id);
          }
        }
      }
      setSelection(hitIds);
    } else if (t === 'select' && selectedIdsRef.current.size > 0) {
      const dx = pt.x - last.x;
      const dy = pt.y - last.y;
      if (Math.abs(dx) > 0 || Math.abs(dy) > 0) {
        const ids = selectedIdsRef.current;
        if (!dragStateRef.current.undoPushed) {
          pushUndo();
          dragStateRef.current.undoPushed = true;
        }
        for (const el of elementsRef.current) {
          if (!ids.has(el.id)) continue;
          // Detach only bindings pointing OUTSIDE the moved group; preserve internal bindings
          if (el.type === 'arrow' || el.type === 'line') {
            if (el.startBinding && !ids.has(el.startBinding.elementId)) {
              el.startBinding = undefined;
            }
            if (el.endBinding && !ids.has(el.endBinding.elementId)) {
              el.endBinding = undefined;
            }
          }
          translateEl(el, dx, dy);
        }
        for (const movedId of ids) {
          syncBoundArrows(movedId, ids);
        }
      }
    }
    dragStateRef.current.last = pt;
    renderCanvas(true);
    renderOverlay();
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!dragStateRef.current.isDown) return;
    dragStateRef.current.isDown = false;
    handleDragRef.current = null;
    imageHandleDragRef.current = null;
    bindPreviewRef.current = null;
    lassoRef.current = null;
    setShowBindHint(false);
    const active = activeElRef.current;
    if (active) {
      const keep =
        (active.type === 'arrow' || active.type === 'line') && active.start && active.end
          ? Math.hypot(active.end.x - active.start.x, active.end.y - active.start.y) >= 4
          : active.rect
            ? active.rect.w >= 4 || active.rect.h >= 4
            : true;
      if (keep) {
        pushUndo();
        elementsRef.current.push(active);
        setElementCount(elementsRef.current.filter((x) => x.type !== 'eraser').length);
        // Immediately hover the just-drawn element so plain scroll wheel resizes it right away!
        const pt = clientToCanvasPoint(e.clientX, e.clientY);
        if (pt && active.type !== 'mosaic' && active.type !== 'eraser') {
          hoveredIdRef.current = active.id;
        }
      }
      activeElRef.current = null;
    }
    renderCanvas(true);
    renderOverlay();
    renderMinimap();
    if (dirtyRef.current) scheduleAutoSave();
  };

  const syncNextStep = () => {
    const maxNum = elementsRef.current
      .filter((e) => e.type === 'stepBadge')
      .reduce((m, e) => Math.max(m, e.number || 0), 0);
    nextStepRef.current = maxNum + 1;
  };

  const doUndo = useCallback(() => {
    if (!undoRef.current.length) return;
    redoRef.current.push(JSON.parse(JSON.stringify(elementsRef.current)));
    elementsRef.current = undoRef.current.pop()!;
    setSelection([]);
    lassoRef.current = null;
    hoveredIdRef.current = null;
    lastResizeRef.current = { id: null, at: 0 };
    setElementCount(elementsRef.current.length);
    syncNextStep();
    syncHistory();
    syncDirtyFromSnapshot();
    renderCanvas(true);
    renderOverlay();
    renderMinimap();
  }, [renderCanvas, renderMinimap, renderOverlay, setSelection, syncDirtyFromSnapshot, syncHistory]);

  const doRedo = useCallback(() => {
    if (!redoRef.current.length) return;
    undoRef.current.push(JSON.parse(JSON.stringify(elementsRef.current)));
    elementsRef.current = redoRef.current.pop()!;
    setSelection([]);
    lassoRef.current = null;
    hoveredIdRef.current = null;
    lastResizeRef.current = { id: null, at: 0 };
    setElementCount(elementsRef.current.length);
    syncNextStep();
    syncHistory();
    syncDirtyFromSnapshot();
    renderCanvas(true);
    renderOverlay();
    renderMinimap();
  }, [renderCanvas, renderMinimap, renderOverlay, setSelection, syncDirtyFromSnapshot, syncHistory]);

  const deleteSelected = useCallback(() => {
    if (selectedIdsRef.current.size === 0) return;
    const delIds = new Set(selectedIdsRef.current);
    pushUndo();
    elementsRef.current = elementsRef.current.filter((el) => !delIds.has(el.id));
    for (const id of delIds) detachBindingsTo(id);
    setSelection([]);
    setElementCount(elementsRef.current.length);
    syncNextStep();
    renderCanvas(true);
    renderOverlay();
    renderMinimap();
  }, [detachBindingsTo, pushUndo, renderCanvas, renderMinimap, renderOverlay, setSelection]);

  const handleSave = async (
    replaceExisting: boolean,
    opts?: { closeAfter?: boolean; silent?: boolean }
  ) => {
    const closeAfter = opts?.closeAfter ?? true;
    const silent = opts?.silent ?? false;
    if (savingRef.current) {
      if (closeAfter) pendingCloseAfterSaveRef.current = true;
      return;
    }
    if (!silent) {
      if (inlineInputRef.current.visible) commitInlineText();
      if (croppingIdRef.current) {
        croppingIdRef.current = null;
        setCroppingId(null);
      }
    }
    clearAutoSaveTimer();
    const snapshotAtStart = JSON.stringify({
      boardMode: boardModeRef.current,
      elements: elementsRef.current,
    });
    const elementsAtStart = JSON.parse(JSON.stringify(elementsRef.current));
    const boardAtStart = boardModeRef.current;
    savingRef.current = true;
    let retriggerFinalCloseSave = false;
    if (silent) setAutoSaving(true);
    else setSaving(true);
    try {
      await Promise.all(
        elementsAtStart
          .filter((el: BrushElement) => el.type === 'image' && el.imageFileName)
          .map((el: BrushElement) => ensureCanvasImageLoaded(el.imageFileName!))
      );
      const exportCanvas = renderExportCanvas();
      const dataUrl = exportCanvas.toDataURL('image/png');
      if (!dataUrl || !dataUrl.startsWith('data:image/png;base64,') || dataUrl.length < 100) {
        throw new Error('画布导出失败（图片数据为空），请检查绘制范围后重试');
      }
      const useDrawingId =
        replaceExisting && request.mode === 'edit-drawing' ? drawingIdRef.current : undefined;
      const saved = await api.saveDrawing({
        drawing_id: useDrawingId,
        note_id: request.noteId || '',
        png_base64: dataUrl,
        base_image_file_name: baseImgFileName,
        board_mode: boardAtStart,
        canvas_width: canvasSize.w,
        canvas_height: canvasSize.h,
        elements: elementsAtStart,
      });

      savedSnapshotRef.current = snapshotAtStart;
      const now = new Date();
      const hh = String(now.getHours()).padStart(2, '0');
      const mm = String(now.getMinutes()).padStart(2, '0');
      const ss = String(now.getSeconds()).padStart(2, '0');
      setLastSavedAt(`${hh}:${mm}:${ss}`);

      const currentSnapshot = JSON.stringify({
        boardMode: boardModeRef.current,
        elements: elementsRef.current,
      });
      const changedDuringSave = currentSnapshot !== snapshotAtStart;
      if (!changedDuringSave) {
        markDirty(false);
      } else {
        markDirty(true);
      }

      request.onSaved({
        drawingId: saved.drawing_id,
        pngFileName: saved.png_file_name,
        url: saved.url,
        replaceExisting,
      });

      const shouldClose = closeAfter || pendingCloseAfterSaveRef.current;
      if (shouldClose && changedDuringSave) {
        // User drew additional strokes while an auto-save was in flight; flush one final save after finally resets savingRef
        pendingCloseAfterSaveRef.current = false;
        retriggerFinalCloseSave = true;
        return;
      }

      if (changedDuringSave) {
        scheduleAutoSave(900);
      }

      if (!silent) {
        if (request.mode === 'edit-drawing') {
          onToast(closeAfter ? '已保存并关闭' : '绘图已保存');
        } else {
          onToast('已插入笔记（双击可继续编辑）');
        }
      }

      pendingCloseAfterSaveRef.current = false;
      if (shouldClose) {
        onClose();
      }
    } catch (err: any) {
      pendingCloseAfterSaveRef.current = false;
      onToast(`保存绘图失败：${err?.message || '未知错误'}`);
    } finally {
      savingRef.current = false;
      setAutoSaving(false);
      setSaving(false);
    }
    if (retriggerFinalCloseSave) {
      void handleSaveRef.current(replaceExisting, { closeAfter: true, silent: false });
    }
  };
  handleSaveRef.current = handleSave;

  const handleExportLocalPng = async () => {
    await Promise.all(
      elementsRef.current
        .filter((el) => el.type === 'image' && el.imageFileName)
        .map((el) => ensureCanvasImageLoaded(el.imageFileName!))
    );
    const exportCanvas = renderExportCanvas();
    const url = exportCanvas.toDataURL('image/png');
    if (!url || !url.startsWith('data:image/png;base64,') || url.length < 100) {
      onToast('导出 PNG 失败（图片数据为空），请检查绘制范围后重试');
      return;
    }
    const a = document.createElement('a');
    a.download = `Sapphire-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.png`;
    a.href = url;
    a.click();
  };

  // Keyboard shortcuts matching MacBrush (Esc NEVER closes or discards drawing tab!)
  useEffect(() => {
    if (!isActive) return;
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('.modal-backdrop')) return;
      if (inlineInputRef.current.visible) return;
      const mod = e.ctrlKey || e.metaKey;
      const k = e.key.toLowerCase();

      if (e.code === 'Space') {
        e.preventDefault();
        if (!spacePanningRef.current) {
          spacePanningRef.current = true;
          setSpacePanning(true);
        }
        return;
      }
      if (mod && k === 'z') {
        if (window.desktopBridge?.platform === 'darwin' && window.desktopBridge?.onMenuAction) {
          return;
        }
        e.preventDefault();
        if (e.shiftKey) doRedo();
        else doUndo();
        return;
      }
      if (e.key === 'Enter' && croppingIdRef.current) {
        e.preventDefault();
        croppingIdRef.current = null;
        setCroppingId(null);
        renderCanvas(true);
        renderOverlay();
        return;
      }
      if (e.key === 'Escape') {
        if (croppingIdRef.current) {
          croppingIdRef.current = null;
          setCroppingId(null);
          renderCanvas(true);
          renderOverlay();
          return;
        }
        if (brushColorOpen) setBrushColorOpen(false);
        else if (showHud) setShowHud(false);
        else if (selectedIdsRef.current.size > 0) {
          setSelection([]);
          lassoRef.current = null;
          renderCanvas(true);
          renderOverlay();
        }
        return;
      }
      if (e.key === 'Backspace' || e.key === 'Delete') {
        if (selectedIdsRef.current.size > 0) {
          e.preventDefault();
          deleteSelected();
        }
        return;
      }
      if (!mod && (e.key === '+' || e.key === '=')) {
        e.preventDefault();
        zoomByFactor(1.2);
        return;
      }
      if (!mod && e.key === '-') {
        e.preventDefault();
        zoomByFactor(1 / 1.2);
        return;
      }
      if (!mod && e.key === '0') {
        e.preventDefault();
        resetViewport();
        return;
      }
      const map: Record<string, BrushToolId> = {
        f: 'pen', p: 'pen', h: 'highlighter', a: 'arrow', i: 'line',
        r: 'rectangle', c: 'ellipse', o: 'ellipse', t: 'text',
        n: 'stepBadge', m: 'mosaic', v: 'select', g: 'pan', e: 'eraser',
      };
      if (!mod && map[k]) {
        setTool(map[k]);
        return;
      }
      if (!mod && ['1', '2', '3', '4', '5', '6', '7', '8', '9'].includes(e.key)) {
        const idNum = Number(e.key);
        const preset = MACBRUSH_COLORS.find((x) => x.id === idNum);
        setUseCustomColor(false);
        setColorIdx(idNum);
        setBrushColorOpen(false);
        if (preset) applyColorToActive(preset.hex, preset.rainbow);
        return;
      }
      if (e.key === '[') { stepSize(-1); return; }
      if (e.key === ']') { stepSize(1); return; }
      if (!mod && !baseImgFileName && k === 'w') {
        if (boardModeRef.current !== 'whiteboard') {
          setBoardMode('whiteboard');
          boardModeRef.current = 'whiteboard';
          syncDirtyFromSnapshot('whiteboard');
        }
        return;
      }
      if (!mod && !baseImgFileName && k === 'b') {
        if (boardModeRef.current !== 'blackboard') {
          setBoardMode('blackboard');
          boardModeRef.current = 'blackboard';
          syncDirtyFromSnapshot('blackboard');
        }
        return;
      }
      if (mod && !e.shiftKey && k === 's') {
        if (request.mode === 'edit-drawing') {
          e.preventDefault();
          void handleSaveRef.current(true, { closeAfter: false, silent: false });
        }
        return;
      }
      if (e.key === '?' || e.key === '/') { setShowHud((v) => !v); }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        spacePanningRef.current = false;
        setSpacePanning(false);
      }
    };
    const onBlur = () => {
      spacePanningRef.current = false;
      setSpacePanning(false);
      panDragRef.current.active = false;
      setIsPanning(false);
    };
    const onMenuHistory = (e: Event) => {
      if (document.querySelector('.modal-backdrop, .lightbox-overlay')) return;
      if (inlineInputRef.current.visible) return;
      const detail = (e as CustomEvent<'undo' | 'redo'>).detail;
      if (detail === 'undo') doUndo();
      else if (detail === 'redo') doRedo();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    window.addEventListener('sapphire:brush-history', onMenuHistory);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('sapphire:brush-history', onMenuHistory);
    };
  }, [
    isActive,
    brushColorOpen,
    showHud,
    doUndo,
    doRedo,
    deleteSelected,
    pushUndo,
    renderCanvas,
    renderOverlay,
    baseImgFileName,
    zoomByFactor,
    resetViewport,
    stepSize,
    markDirty,
    syncDirtyFromSnapshot,
    applyColorToActive,
    setSelection,
  ]);

  useEffect(() => {
    if (!brushColorOpen) return;
    const onDocDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        brushPickerRef.current &&
        !brushPickerRef.current.contains(target) &&
        brushColorBtnRef.current &&
        !brushColorBtnRef.current.contains(target)
      ) {
        setBrushColorOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocDown);
    return () => document.removeEventListener('mousedown', onDocDown);
  }, [brushColorOpen]);

  const cycleBoard = () => {
    if (baseImgFileName) return;
    const next: BoardMode = boardModeRef.current === 'blackboard' ? 'whiteboard' : 'blackboard';
    setBoardMode(next);
    boardModeRef.current = next;
    syncDirtyFromSnapshot(next);
  };

  const showMinimap =
    Math.abs(viewScale - 1) > 0.01 ||
    Math.hypot(viewOffset.x, viewOffset.y) > 4 ||
    elementCount > 0;

  useEffect(() => {
    if (showMinimap) {
      window.requestAnimationFrame(renderMinimap);
    }
  }, [showMinimap, viewScale, viewOffset, elementCount, boardMode, baseSize, renderMinimap]);

  const activeColorPreset =
    MACBRUSH_COLORS.find((x) => x.id === colorIdx) || MACBRUSH_COLORS[0];
  const activeDotColor = useCustomColor ? customHex : activeColorPreset.hex;
  const displayRatio = (baseSize.w * viewScale) / Math.max(1, canvasSize.w);
  const inlineDisplayFs = Math.max(11, Math.round(inlineInput.fontSize * displayRatio));
  const inlineNeedsDark = !inlineInput.isRainbow && colorNeedsDarkBg(inlineInput.color);
  const inlineLines = (inlineInput.value || '').split(/\r?\n/);
  const inlineMaxUnits = Math.max(
    2,
    ...inlineLines.map((l) =>
      Array.from(l).reduce((acc, ch) => acc + (ch.charCodeAt(0) > 255 ? 2 : 1), 0)
    )
  );
  const inlineWidthPx = Math.max(
    Math.round(inlineDisplayFs * 2.4),
    Math.round(inlineMaxUnits * inlineDisplayFs * 0.56 + 26)
  );
  const inlineHeightPx = Math.max(
    Math.round(inlineDisplayFs * 1.24 + 12),
    Math.round(inlineLines.length * inlineDisplayFs * 1.24 + 12)
  );

  return (
    <div
      className={`brush-tab-shell is-${boardMode}`}
      data-role="brush-tab-page"
    >
      {/* Slim Modern Top Bar */}
      <div className="brush-topbar">
        <div className="brush-title-group">
          <span className="brush-title">
            {request.mode === 'edit-drawing'
              ? '编辑绘图'
              : request.mode === 'annotate-image'
                ? '标注图片'
                : '新建画板'}
          </span>
          <span className="brush-dim">
            {canvasSize.w} × {canvasSize.h}
          </span>
          {autoSaving || saving ? (
            <span className="brush-status-pill is-saving" data-role="brush-saving-pill">
              保存中…
            </span>
          ) : isDirty ? (
            <span className="brush-dirty-pill" data-role="brush-dirty-pill">
              <span className="brush-dirty-dot" aria-hidden="true" />
              未保存
            </span>
          ) : request.mode === 'edit-drawing' && lastSavedAt ? (
            <span className="brush-status-pill is-saved" data-role="brush-saved-pill">
              已自动保存 {lastSavedAt}
            </span>
          ) : null}
        </div>

        {/* Unified Single-Row Top Toolbar Dock (zero wasted black strip) */}
        <div className="brush-dock-inline">
          <div className="brush-dock">
            <div className="dock-group">
              {TOOLS.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className={`dock-tool${tool === t.id ? ' active' : ''}`}
                  title={`${t.name} (${t.key})`}
                  onClick={() => setTool(t.id)}
                >
                  <svg viewBox="0 0 24 24" dangerouslySetInnerHTML={{ __html: t.svg }} />
                </button>
              ))}
            </div>

            <span className="dock-sep" />

            <div className="dock-group">
              {MACBRUSH_COLORS.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  className={`dock-color${c.rainbow ? ' rainbow' : ''}${c.hex === '#fbfbfd' ? ' is-light' : ''}${!useCustomColor && colorIdx === c.id ? ' active' : ''}`}
                  style={!c.rainbow ? { background: c.hex } : undefined}
                  title={`${c.name} (${c.key})`}
                  onClick={() => {
                    setUseCustomColor(false);
                    setColorIdx(c.id);
                    setBrushColorOpen(false);
                    applyColorToActive(c.hex, c.rainbow);
                  }}
                />
              ))}
              <button
                ref={brushColorBtnRef}
                type="button"
                className={`dock-palette-btn${useCustomColor || brushColorOpen ? ' active' : ''}`}
                data-role="brush-color-matrix-btn"
                title="更多画笔颜色（色板矩阵）"
                onClick={() => {
                  if (!brushColorOpen && brushColorBtnRef.current) {
                    const r = brushColorBtnRef.current.getBoundingClientRect();
                    const left = Math.max(
                      12,
                      Math.min(window.innerWidth - 292, Math.round(r.left + r.width / 2 - 140))
                    );
                    const top = Math.round(r.bottom + 8);
                    setBrushPickerPos({ left, top });
                  }
                  setBrushColorOpen((v) => !v);
                }}
              >
                <Palette size={14} />
                <span
                  className="dock-palette-swatch"
                  style={{ background: useCustomColor ? customHex : activeDotColor }}
                />
              </button>
            </div>

            <span className="dock-sep" />

            <div className="dock-group dock-stroke-styles" role="group" aria-label="线条样式">
              {(
                [
                  { id: 'solid', name: '实线', svg: '<line x1="3" y1="12" x2="21" y2="12" stroke-width="2.2"/>' },
                  { id: 'dashed', name: '虚线', svg: '<line x1="3" y1="12" x2="21" y2="12" stroke-width="2.2" stroke-dasharray="4.5 3"/>' },
                  { id: 'dotted', name: '点线', svg: '<line x1="4" y1="12" x2="20" y2="12" stroke-width="2.6" stroke-linecap="round" stroke-dasharray="0.5 4.8"/>' },
                ] as { id: BrushStrokeStyle; name: string; svg: string }[]
              ).map((st) => (
                <button
                  key={st.id}
                  type="button"
                  className={`dock-tool is-stroke-style${strokeStyle === st.id ? ' active' : ''}`}
                  data-stroke-style={st.id}
                  title={`线条样式：${st.name}`}
                  onClick={() => applyStrokeStyleToActive(st.id)}
                >
                  <svg viewBox="0 0 24 24" dangerouslySetInnerHTML={{ __html: st.svg }} />
                </button>
              ))}
            </div>

            <span className="dock-sep" />

            <div className="dock-group">
              {!baseImgFileName && (
                <button
                  type="button"
                  className="dock-tool"
                  data-role="brush-board-toggle"
                  title={
                    boardMode === 'blackboard'
                      ? '当前黑板点阵 · 点击切换白板 (W)'
                      : '当前白板点阵 · 点击切换黑板 (B)'
                  }
                  onClick={cycleBoard}
                >
                  {boardMode === 'blackboard' ? <Sun size={15} /> : <Moon size={15} />}
                </button>
              )}
              <button
                type="button"
                className="dock-tool"
                title={`撤销 (${modCombo('Z')})`}
                disabled={historyMeta.undo === 0}
                onClick={doUndo}
              >
                <Undo2 size={15} />
              </button>
              <button
                type="button"
                className="dock-tool"
                title={`重做 (${modShiftCombo('Z')})`}
                disabled={historyMeta.redo === 0}
                onClick={doRedo}
              >
                <Redo2 size={15} />
              </button>
              <button
                type="button"
                className="dock-tool is-danger"
                data-role="brush-delete-btn"
                title={
                  selectedCount > 0
                    ? `删除选中元素（共 ${selectedCount} 项 · Delete / Backspace）`
                    : '请先用选择工具 (V) 选中要删除的元素'
                }
                disabled={selectedCount === 0}
                onClick={deleteSelected}
              >
                <Trash2 size={15} />
              </button>
            </div>
          </div>
        </div>

        <div className="brush-top-actions">
          <button
            type="button"
            className={`brush-zoom-pill${Math.abs(viewScale - 1) > 0.01 ? ' is-zoomed' : ''}`}
            aria-label="画布缩放百分比"
            title={`点击复位 100% (0) · ${modCombo('滚轮')} 直接缩放画布`}
            onClick={resetViewport}
          >
            {Math.round(viewScale * 100)}%
          </button>

          <span className="brush-top-sep" aria-hidden="true" />

          <button
            type="button"
            className="brush-top-btn is-icon"
            disabled={loading}
            title="导出本地 PNG"
            onClick={handleExportLocalPng}
          >
            <Download size={14} />
          </button>
          <button
            type="button"
            className="brush-top-btn is-icon"
            title="快捷键指南 (?)"
            onClick={() => setShowHud((v) => !v)}
          >
            <HelpCircle size={14} />
          </button>

          <span className="brush-top-sep" aria-hidden="true" />

          {request.mode === 'annotate-image' ? (
            <>
              <button
                type="button"
                className="brush-top-btn"
                data-role="brush-save-copy-btn"
                disabled={saving || loading}
                title="另存为新图片到原图右侧"
                onClick={() => void handleSave(false)}
              >
                <CopyPlus size={13} />
                <span>另存</span>
              </button>
              <button
                type="button"
                className="brush-top-btn is-save"
                data-role="brush-confirm-btn"
                disabled={saving || loading}
                onClick={() => void handleSave(true)}
              >
                <Check size={13} />
                <span>{saving ? '保存中…' : '覆盖原图'}</span>
              </button>
            </>
          ) : request.mode === 'edit-drawing' ? (
            <button
              type="button"
              className={`brush-top-btn ${isDirty ? 'is-save' : 'is-clean'}`}
              data-role="brush-confirm-btn"
              disabled={saving || loading}
              title={
                isDirty
                  ? '立即保存当前改动并关闭画板'
                  : '改动已自动保存，点击关闭画板'
              }
              onClick={() => {
                if (isDirty) {
                  void handleSave(true, { closeAfter: true, silent: false });
                } else {
                  onClose();
                }
              }}
            >
              <Check size={13} />
              <span>{saving ? '保存中…' : isDirty ? '保存并关闭' : '完成'}</span>
            </button>
          ) : (
            <button
              type="button"
              className="brush-top-btn is-save"
              data-role="brush-confirm-btn"
              disabled={saving || loading}
              onClick={() => void handleSave(true)}
            >
              <Check size={13} />
              <span>{saving ? '保存中…' : '保存插入'}</span>
            </button>
          )}

          <button
            type="button"
            className="brush-close-btn"
            data-role="brush-close-btn"
            onClick={() => onRequestClose(dirtyRef.current)}
            title="关闭画板"
          >
            <X size={15} />
          </button>
        </div>
      </div>

      {/* Main Canvas Stage (MacBrush scroll-to-resize + ⌘/pinch zoom + Space/Right drag pan) */}
      <div
        ref={stageRef}
        className={`brush-stage${spacePanning || tool === 'pan' ? ' is-hand' : ''}${isPanning ? ' is-panning' : ''}`}
        onContextMenu={(e) => e.preventDefault()}
        onDragOver={(e) => {
          if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
        }}
        onDrop={(e) => {
          const files = Array.from(e.dataTransfer?.files || []).filter((f) =>
            f.type.startsWith('image/')
          );
          if (files.length) {
            e.preventDefault();
            e.stopPropagation();
            void insertImageFile(files[0]);
          }
        }}
        onPointerDown={handleStagePointerDown}
        onPointerMove={handleStagePointerMove}
        onPointerUp={handleStagePointerUp}
        onPointerCancel={handleStagePointerUp}
        onPointerLeave={() => {
          cursorStageRef.current = null;
          if (hoveredIdRef.current || toolRef.current === 'eraser') {
            hoveredIdRef.current = null;
            renderOverlay();
          }
        }}
      >
        {loading && !request.initialViewport ? (
          <div className="brush-loading">正在加载画板...</div>
        ) : (
          <div
            className="brush-canvas-frame is-viewport-canvas"
            style={{
              width: '100%',
              height: '100%',
            }}
          >
            {!canvasReady && request.initialViewport && (
              <img
                src={request.initialViewport.previewSrc}
                alt=""
                className="brush-preview-underlay"
                draggable={false}
              />
            )}
            <canvas
              ref={canvasRef}
              className={`brush-canvas tool-${tool}${spacePanning ? ' is-hand' : ''}${isPanning ? ' is-panning' : ''}`}
              style={{
                width: '100%',
                height: '100%',
                opacity: canvasReady ? 1 : 0,
              }}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerUp={handlePointerUp}
              onPointerCancel={handlePointerUp}
              onDoubleClick={handleCanvasDoubleClick}
            />
            {inlineInput.visible && (() => {
              const t = getStageTransform();
              const lx = t.originX + inlineInput.x * t.scaleX - 8 * t.scaleX;
              const ly = t.originY + inlineInput.y * t.scaleY - 4 * t.scaleY;
              return (
                <textarea
                  ref={textInputRef}
                  className="brush-inline-input"
                  rows={inlineLines.length}
                  placeholder=""
                  value={inlineInput.value}
                  style={{
                    left: `${lx}px`,
                    top: `${ly}px`,
                    width: `${inlineWidthPx}px`,
                    height: `${inlineHeightPx}px`,
                    color: inlineInput.isRainbow ? '#af52de' : inlineInput.color,
                    background: inlineNeedsDark ? 'rgba(26,26,33,0.9)' : 'rgba(255,255,255,0.94)',
                    fontFamily: TEXT_FONT_FAMILY,
                    fontSize: `${inlineDisplayFs}px`,
                    lineHeight: 1.24,
                  }}
                  onChange={(e) => setInlineInput((cur) => ({ ...cur, value: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing) {
                      e.stopPropagation();
                      return;
                    }
                    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                      e.preventDefault();
                      commitInlineText();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      setInlineInput((cur) => ({ ...cur, visible: false, editingId: null, value: '' }));
                      window.requestAnimationFrame(() => renderCanvas(true));
                    }
                    e.stopPropagation();
                  }}
                  onBlur={commitInlineText}
                />
              );
            })()}
          </div>
        )}
        <canvas ref={overlayRef} className="brush-overlay-canvas" aria-hidden="true" />

        {showBindHint && (
          <div className="brush-bind-hint" data-role="brush-bind-hint">
            按住 <kbd>⌘</kbd> 停用绑定 · 按住 <kbd>⌥</kbd> 吸附固定边中点 · 选中后可拖三点拉弧线
          </div>
        )}

        {selectedImageId && (() => {
          const selImg = elementsRef.current.find((el) => el.id === selectedImageId && el.type === 'image');
          if (!selImg || !selImg.rect) return null;
          const isCropping = croppingId === selImg.id;
          const crop = selImg.crop || { x: 0, y: 0, w: 1, h: 1 };
          const hasCrop = crop.x > 0.005 || crop.y > 0.005 || crop.w < 0.995 || crop.h < 0.995;
          const t = getStageTransform();
          const cx = t.originX + (selImg.rect.x + selImg.rect.w / 2) * t.scaleX;
          const topY = Math.max(10, t.originY + selImg.rect.y * t.scaleY - 38);
          return (
            <div
              className="brush-img-float-bar"
              data-role="brush-img-float-bar"
              style={{ left: `${cx}px`, top: `${topY}px` }}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <button
                type="button"
                className={`brush-float-btn${isCropping ? ' is-active' : ''}`}
                data-role="brush-crop-toggle-btn"
                onClick={() => {
                  const next = isCropping ? null : selImg.id;
                  croppingIdRef.current = next;
                  setCroppingId(next);
                  renderCanvas(true);
                  renderOverlay();
                }}
              >
                <Crop size={12} />
                <span>{isCropping ? '完成裁剪' : '裁剪'}</span>
              </button>
              {hasCrop && (
                <button
                  type="button"
                  className="brush-float-btn"
                  data-role="brush-crop-reset-btn"
                  onClick={() => {
                    pushUndo();
                    const c = selImg.crop || { x: 0, y: 0, w: 1, h: 1 };
                    const fw = selImg.rect!.w / Math.max(0.01, c.w);
                    const fh = selImg.rect!.h / Math.max(0.01, c.h);
                    selImg.rect = {
                      x: selImg.rect!.x - c.x * fw,
                      y: selImg.rect!.y - c.y * fh,
                      w: fw,
                      h: fh,
                    };
                    selImg.crop = { x: 0, y: 0, w: 1, h: 1 };
                    syncBoundArrows(selImg.id);
                    renderCanvas(true);
                    renderOverlay();
                    renderMinimap();
                  }}
                >
                  <RotateCcw size={12} />
                  <span>重置</span>
                </button>
              )}
            </div>
          );
        })()}

        {/* MacBrush Signature Bottom-Right Minimap & Zoom Locator */}
        {showMinimap && (
          <div
            className={`brush-minimap${boardMode === 'blackboard' ? ' is-dark' : ''}`}
            data-role="brush-minimap"
            onPointerDown={(e) => e.stopPropagation()}
            onWheel={(e) => e.stopPropagation()}
          >
            <canvas
              ref={minimapCanvasRef}
              className="brush-minimap-canvas"
              width={168}
              height={88}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.stopPropagation();
                minimapMetaRef.current.dragging = true;
                try {
                  e.currentTarget.setPointerCapture(e.pointerId);
                } catch {
                  // ignore
                }
                jumpToMinimapPoint(e.clientX, e.clientY);
              }}
              onPointerMove={(e) => {
                if (!minimapMetaRef.current.dragging) return;
                e.stopPropagation();
                jumpToMinimapPoint(e.clientX, e.clientY);
              }}
              onPointerUp={(e) => {
                minimapMetaRef.current.dragging = false;
                try {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                } catch {
                  // ignore
                }
              }}
              onPointerCancel={() => {
                minimapMetaRef.current.dragging = false;
              }}
            />
            <div className="brush-minimap-bar">
              <button
                type="button"
                className="brush-mini-btn"
                title="缩小画布 (-)"
                onClick={() => zoomByFactor(1 / 1.25)}
              >
                −
              </button>
              <button
                type="button"
                className="brush-mini-btn is-pct"
                title="点击回到 100% 居中 (0)"
                onClick={resetViewport}
              >
                {Math.round(viewScale * 100)}%
              </button>
              <button
                type="button"
                className="brush-mini-btn"
                title="放大画布 (+)"
                onClick={() => zoomByFactor(1.25)}
              >
                +
              </button>
              <button
                type="button"
                className="brush-mini-btn is-fit"
                title={elementCount > 0 ? '适应全部内容' : '回到原点'}
                onClick={() => (elementCount > 0 ? fitAllContent() : resetViewport())}
              >
                {elementCount > 0 ? '适应' : '归位'}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Brush Color Matrix Popover */}
      {brushColorOpen && (
        <ColorMatrixPopover
          ref={brushPickerRef}
          className="color-matrix-popover brush-color-matrix-popover"
          style={{ left: `${brushPickerPos.left}px`, top: `${brushPickerPos.top}px` }}
          selectedColor={useCustomColor ? customHex : activeDotColor}
          customColors={customBrushColors}
          customLabel="自定义画笔颜色"
          onSelectColor={(hex) => {
            setCustomHex(hex);
            setUseCustomColor(true);
            setBrushColorOpen(false);
            applyColorToActive(hex, false);
          }}
          onPreviewCustomColor={(hex) => {
            setCustomHex(hex);
            setUseCustomColor(true);
            applyColorToActive(hex, false);
          }}
          onCommitCustomColor={(hex) => {
            setCustomHex(hex);
            setUseCustomColor(true);
            applyColorToActive(hex, false);
            setCustomBrushColors(
              pushCustomColor('sapphire_custom_brush_colors', hex, DEFAULT_CUSTOM_BRUSH_COLORS)
            );
          }}
        />
      )}

      {/* Shortcuts HUD */}
      {showHud && (
        <div className="brush-hud" onClick={() => setShowHud(false)}>
          <div className="brush-hud-card" onClick={(e) => e.stopPropagation()}>
            <div className="hud-head">
              <h3>MacBrush 引擎快捷键速查</h3>
              <button type="button" className="icon-btn" onClick={() => setShowHud(false)}>
                <X size={16} />
              </button>
            </div>
            <div className="hud-grid">
              <div><kbd>滚轮（空白处）</kbd> 指针位置放大 / 缩小画布</div>
              <div><kbd>滚轮（悬停图形/文字）</kbd> 直接调整该箭头粗细或字号</div>
              <div><kbd>{modCombo('滚轮')} / 捏合</kbd> 始终缩放画布</div>
              <div><kbd>右下角小地图</kbd> 实时定位 · 点击跳转 · 适应全部</div>
              <div><kbd>Space+左键</kbd> 临时抓手拖动画布</div>
              <div><kbd>右键 / 中键</kbd> 随时拖拽平移画布</div>
              <div><kbd>G</kbd> 抓手工具</div>
              <div><kbd>+ / - / 0</kbd> 放大 / 缩小 / 复位</div>
              <div><kbd>F / P</kbd> 毛笔（起笔入锋 / 收笔出锋）</div>
              <div><kbd>H</kbd> 半透明荧光笔</div>
              <div><kbd>A / I</kbd> 燕尾箭头 / 直线</div>
              <div><kbd>R / C</kbd> 圆角矩形 / 圆形</div>
              <div><kbd>T / N</kbd> 胶囊文字（双击可改）/ 序号徽章</div>
              <div><kbd>M</kbd> 隐私马赛克</div>
              <div><kbd>V / E</kbd> 选择移动 / 局部橡皮擦（[ / ] 调大小）</div>
              <div><kbd>V 空白处拖拽</kbd> 自由套索圈选多个对象整体移动/删改</div>
              <div><kbd>{modCombo('拖拽')}</kbd> 快速复制选中对象或文本框</div>
              <div><kbd>Shift+点击</kbd> 增减多选对象</div>
              <div><kbd>文字 Enter / {modCombo('Enter')}</kbd> 换行 / 确认完成</div>
              <div><kbd>1 – 9</kbd> 8 预设色 + 彩虹渐变</div>
              <div><kbd>[ / ]</kbd> 减小 / 增大线宽或字号</div>
              <div><kbd>Shift</kbd> 15°吸附 / 正圆正方</div>
              <div><kbd>Alt</kbd> 矩形圆形半透明填充</div>
              <div><kbd>W / B</kbd> 白板 / 黑板切换</div>
              <div><kbd>{modCombo('Z')}</kbd> 撤销（Shift 重做）</div>
              <div><kbd>Del</kbd> 删除选中图形</div>
              <div><kbd>Esc</kbd> 仅取消选中/弹窗（不会误退画板）</div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
