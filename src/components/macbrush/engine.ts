import type { BrushBinding, BrushElement, BrushPoint, BrushRect, BrushStrokeStyle } from '../../types';

/**
 * Faithful TypeScript / Canvas2D port of MacBrush's native Swift engine:
 * - StrokeSmoother.swift (quadratic Bézier tapered ribbon with entry/exit calligraphic nibs)
 * - AnnotationRenderer.swift (rainbow source-in masking, notched arrows, smart text pills, LCG mosaic, preview pills)
 * - AnnotationItem.swift (accurate hit-testing, bounding boxes, stepBadge radius)
 */

export interface MacBrushColorPreset {
  id: number;
  key: string;
  name: string;
  hex: string;
  rainbow: boolean;
}

export const MACBRUSH_COLORS: MacBrushColorPreset[] = [
  { id: 1, key: '1', name: '红色', hex: '#ff3b30', rainbow: false },
  { id: 2, key: '2', name: '橙色', hex: '#ff9500', rainbow: false },
  { id: 3, key: '3', name: '黄色', hex: '#ffcc00', rainbow: false },
  { id: 4, key: '4', name: '绿色', hex: '#34c759', rainbow: false },
  { id: 5, key: '5', name: '蓝色', hex: '#007aff', rainbow: false },
  { id: 7, key: '7', name: '紫色', hex: '#af52de', rainbow: false },
  { id: 8, key: '8', name: '黑色', hex: '#191a1e', rainbow: false },
  { id: 9, key: '9', name: '白色', hex: '#fbfbfd', rainbow: false },
  { id: 6, key: '6', name: '彩虹', hex: '#af52de', rainbow: true },
];

export const MIN_LINE_WIDTH = 1.5;
export const MAX_LINE_WIDTH = 24;
export const MIN_FONT_SIZE = 10;
export const MAX_FONT_SIZE = 96;
export const MIN_ERASER_SIZE = 6;
export const MAX_ERASER_SIZE = 96;

export const clampEraserSize = (s: number): number =>
  Math.min(MAX_ERASER_SIZE, Math.max(MIN_ERASER_SIZE, Math.round(s)));

export const TEXT_PAD_X = 9;
export const TEXT_PAD_Y = 5;
export const TEXT_CORNER_RADIUS = 7;
export const TEXT_FONT_FAMILY =
  '"Hannotate SC", "HannotateSC-W5", -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';

export const clampLineWidth = (w: number): number =>
  Math.min(MAX_LINE_WIDTH, Math.max(MIN_LINE_WIDTH, Math.round(w * 2) / 2));

export const clampFontSize = (fs: number): number =>
  Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(fs)));

export const formatLineWidth = (w: number): string => {
  const rounded = Math.round(w * 2) / 2;
  return Number.isInteger(rounded) ? `${rounded}px` : `${rounded.toFixed(1)}px`;
};

export const stepBadgeRadius = (lineWidth: number): number =>
  Math.min(32, Math.max(7, lineWidth * 1.45 + 6));

export function colorNeedsDarkBg(color: string): boolean {
  if (!color || color.startsWith('hsl')) return false;
  const clean = color.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  if (full.length < 6) return false;
  const r = parseInt(full.slice(0, 2), 16) / 255;
  const g = parseInt(full.slice(2, 4), 16) / 255;
  const b = parseInt(full.slice(4, 6), 16) / 255;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.68;
}

export function hexToRgba(color: string, alpha: number): string {
  if (color.startsWith('hsl')) {
    return color.replace('hsl(', 'hsla(').replace(')', `, ${alpha})`);
  }
  const clean = color.replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const r = parseInt(full.slice(0, 2), 16) || 0;
  const g = parseInt(full.slice(2, 4), 16) || 0;
  const b = parseInt(full.slice(4, 6), 16) || 0;
  return `rgba(${r},${g},${b},${alpha})`;
}

export function snapLine(a: BrushPoint, b: BrushPoint): BrushPoint {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.5) return b;
  const inc = Math.PI / 12; // 15°
  const ang = Math.round(Math.atan2(dy, dx) / inc) * inc;
  return { x: a.x + Math.cos(ang) * len, y: a.y + Math.sin(ang) * len };
}

export function makeRect(a: BrushPoint, b: BrushPoint, square: boolean): BrushRect {
  if (!square) {
    return {
      x: Math.min(a.x, b.x),
      y: Math.min(a.y, b.y),
      w: Math.abs(b.x - a.x),
      h: Math.abs(b.y - a.y),
    };
  }
  const side = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y));
  const sx = b.x >= a.x ? side : -side;
  const sy = b.y >= a.y ? side : -side;
  return {
    x: Math.min(a.x, a.x + sx),
    y: Math.min(a.y, a.y + sy),
    w: side,
    h: side,
  };
}

function distToSeg(p: BrushPoint, a: BrushPoint, b: BrushPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  if (l2 < 0.0001) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

// ===== Text measurement (cached reusable canvas) =====
let measureCanvas: HTMLCanvasElement | null = null;
function getMeasureCtx(): CanvasRenderingContext2D | null {
  if (typeof document === 'undefined') return null;
  if (!measureCanvas) measureCanvas = document.createElement('canvas');
  return measureCanvas.getContext('2d');
}

export function measureTextBlock(content: string, fontSize: number): {
  w: number;
  h: number;
  lineHeight: number;
  lines: string[];
} {
  const text = content && content.length > 0 ? content : '字';
  const lines = text.split(/\r?\n/);
  const lineHeight = fontSize * 1.24;
  const ctx = getMeasureCtx();
  let maxW = 0;
  if (ctx) {
    ctx.font = `500 ${fontSize}px ${TEXT_FONT_FAMILY}`;
    for (const line of lines) {
      maxW = Math.max(maxW, ctx.measureText(line.length ? line : ' ').width);
    }
  } else {
    for (const line of lines) {
      let est = 0;
      for (const ch of line) est += ch.charCodeAt(0) > 255 ? fontSize : fontSize * 0.58;
      maxW = Math.max(maxW, est);
    }
  }
  const h =
    lines.length <= 1
      ? Math.ceil(fontSize * 1.06)
      : Math.ceil((lines.length - 1) * lineHeight + fontSize * 1.06);
  return {
    w: Math.ceil(Math.max(maxW, fontSize * 0.6)),
    h,
    lineHeight,
    lines,
  };
}

export function getTextPillRect(pos: BrushPoint, content: string, fontSize: number): BrushRect {
  const m = measureTextBlock(content, fontSize);
  return {
    x: pos.x - TEXT_PAD_X,
    y: pos.y - TEXT_PAD_Y,
    w: m.w + TEXT_PAD_X * 2,
    h: m.h + TEXT_PAD_Y * 2,
  };
}

export function getBounds(el: BrushElement): BrushRect {
  if ((el.type === 'pen' || el.type === 'highlighter' || el.type === 'eraser') && el.points?.length) {
    let minX = el.points[0].x;
    let maxX = el.points[0].x;
    let minY = el.points[0].y;
    let maxY = el.points[0].y;
    for (let i = 1; i < el.points.length; i++) {
      const p = el.points[i];
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const pad = Math.max(8, el.width * 1.4);
    return { x: minX - pad, y: minY - pad, w: maxX - minX + pad * 2, h: maxY - minY + pad * 2 };
  }
  if ((el.type === 'arrow' || el.type === 'line') && el.start && el.end) {
    const pad = Math.max(10, el.width * 2.2);
    let minX = Math.min(el.start.x, el.end.x);
    let maxX = Math.max(el.start.x, el.end.x);
    let minY = Math.min(el.start.y, el.end.y);
    let maxY = Math.max(el.start.y, el.end.y);
    if (el.control) {
      const mid = getMidpointOnLineOrArrow(el);
      minX = Math.min(minX, mid.x);
      maxX = Math.max(maxX, mid.x);
      minY = Math.min(minY, mid.y);
      maxY = Math.max(maxY, mid.y);
    }
    return {
      x: minX - pad,
      y: minY - pad,
      w: maxX - minX + pad * 2,
      h: maxY - minY + pad * 2,
    };
  }
  if ((el.type === 'rectangle' || el.type === 'ellipse' || el.type === 'mosaic') && el.rect) {
    const pad = Math.max(6, el.width);
    return { x: el.rect.x - pad, y: el.rect.y - pad, w: el.rect.w + pad * 2, h: el.rect.h + pad * 2 };
  }
  if (el.type === 'image' && el.rect) {
    return { x: el.rect.x, y: el.rect.y, w: el.rect.w, h: el.rect.h };
  }
  if (el.type === 'stepBadge' && el.center) {
    const r = stepBadgeRadius(el.width);
    return { x: el.center.x - r, y: el.center.y - r, w: r * 2, h: r * 2 };
  }
  if (el.type === 'text' && el.pos) {
    return getTextPillRect(el.pos, el.text || '', el.fontSize || 20);
  }
  return { x: 0, y: 0, w: 0, h: 0 };
}

export function hitTest(el: BrushElement, p: BrushPoint, tol = 12): boolean {
  if ((el.type === 'pen' || el.type === 'highlighter') && el.points?.length) {
    const effectiveTol =
      el.type === 'highlighter' ? tol + el.width * 1.25 : tol + el.width * 0.7;
    if (el.points.length === 1) {
      return Math.hypot(p.x - el.points[0].x, p.y - el.points[0].y) <= effectiveTol;
    }
    for (let i = 1; i < el.points.length; i++) {
      if (distToSeg(p, el.points[i - 1], el.points[i]) <= effectiveTol) return true;
    }
    return false;
  }
  if ((el.type === 'arrow' || el.type === 'line') && el.start && el.end) {
    const effTol = tol + el.width * 0.8;
    if (!el.control) {
      return distToSeg(p, el.start, el.end) <= effTol;
    }
    let prev = el.start;
    for (let i = 1; i <= 20; i++) {
      const t = i / 20;
      const omt = 1 - t;
      const cur = {
        x: omt * omt * el.start.x + 2 * omt * t * el.control.x + t * t * el.end.x,
        y: omt * omt * el.start.y + 2 * omt * t * el.control.y + t * t * el.end.y,
      };
      if (distToSeg(p, prev, cur) <= effTol) return true;
      prev = cur;
    }
    return false;
  }
  if (el.type === 'rectangle' && el.rect) {
    const r = el.rect;
    const inOuter =
      p.x >= r.x - tol && p.x <= r.x + r.w + tol && p.y >= r.y - tol && p.y <= r.y + r.h + tol;
    if (el.filled) return inOuter;
    const inInner =
      p.x > r.x + tol && p.x < r.x + r.w - tol && p.y > r.y + tol && p.y < r.y + r.h - tol;
    return inOuter && !inInner;
  }
  if (el.type === 'ellipse' && el.rect) {
    const r = el.rect;
    if (r.w <= 1 || r.h <= 1) {
      return Math.hypot(p.x - (r.x + r.w / 2), p.y - (r.y + r.h / 2)) <= tol;
    }
    const rx = r.w / 2;
    const ry = r.h / 2;
    const nx = (p.x - (r.x + rx)) / rx;
    const ny = (p.y - (r.y + ry)) / ry;
    const d = Math.hypot(nx, ny);
    const band = tol / Math.max(1, Math.min(rx, ry));
    return el.filled ? d <= 1 + band : Math.abs(d - 1) <= band;
  }
  if ((el.type === 'mosaic' || el.type === 'image') && el.rect) {
    const r = el.rect;
    return p.x >= r.x - 4 && p.x <= r.x + r.w + 4 && p.y >= r.y - 4 && p.y <= r.y + r.h + 4;
  }
  if (el.type === 'stepBadge' && el.center) {
    const r = stepBadgeRadius(el.width) + tol * 0.4;
    return Math.hypot(p.x - el.center.x, p.y - el.center.y) <= r;
  }
  if (el.type === 'text' && el.pos) {
    const b = getBounds(el);
    return p.x >= b.x - 4 && p.x <= b.x + b.w + 4 && p.y >= b.y - 4 && p.y <= b.y + b.h + 4;
  }
  return false;
}

export function translateEl(el: BrushElement, dx: number, dy: number): void {
  if (el.points) {
    for (const p of el.points) {
      p.x += dx;
      p.y += dy;
    }
  }
  if (el.start && el.end) {
    el.start.x += dx;
    el.start.y += dy;
    el.end.x += dx;
    el.end.y += dy;
    if (el.control) {
      el.control.x += dx;
      el.control.y += dy;
    }
  }
  if (el.rect) {
    el.rect.x += dx;
    el.rect.y += dy;
  }
  if (el.center) {
    el.center.x += dx;
    el.center.y += dy;
  }
  if (el.pos) {
    el.pos.x += dx;
    el.pos.y += dy;
  }
}

// ===== StrokeSmoother.swift port: Calligraphic Tapered Ribbon =====
interface RibbonSample {
  x: number;
  y: number;
  width: number;
  distance: number;
}

function buildTaperedSamples(points: BrushPoint[], baseWidth: number): RibbonSample[] {
  if (points.length < 2) {
    if (!points.length) return [];
    return [{ x: points[0].x, y: points[0].y, width: baseWidth, distance: 0 }];
  }

  // 1. Velocity-modulated width with EMA smoothing (MacBrush exact tuning)
  const rawWidths = new Array<number>(points.length).fill(baseWidth);
  let running = baseWidth;
  for (let i = 1; i < points.length; i++) {
    const prev = points[i - 1];
    const curr = points[i];
    const dt = Math.max(0.004, (curr.t ?? 0) - (prev.t ?? 0));
    const dist = Math.hypot(curr.x - prev.x, curr.y - prev.y);
    const velocity = dist / dt;
    const normalized = Math.min(1, Math.max(0, velocity / 1600));
    const factor = 1.18 - normalized * 0.58; // slow = 1.18x fuller, fast = 0.60x sharper
    const target = baseWidth * factor;
    running = running * 0.65 + target * 0.35;
    rawWidths[i] = running;
  }

  // 2. Subdivide smoothed quadratic Bézier segments into dense ribbon samples
  const samples: RibbonSample[] = [];
  let totalDist = 0;
  const appendSample = (x: number, y: number, width: number) => {
    const last = samples[samples.length - 1];
    if (last) {
      const d = Math.hypot(x - last.x, y - last.y);
      if (d < 0.45) return;
      totalDist += d;
    }
    samples.push({ x, y, width, distance: totalDist });
  };

  appendSample(points[0].x, points[0].y, rawWidths[0]);

  if (points.length === 2) {
    const p0 = points[0];
    const p1 = points[1];
    for (let s = 1; s <= 4; s++) {
      const t = s / 4;
      appendSample(
        p0.x + (p1.x - p0.x) * t,
        p0.y + (p1.y - p0.y) * t,
        rawWidths[0] + (rawWidths[1] - rawWidths[0]) * t
      );
    }
  } else {
    let prevAnchorX = points[0].x;
    let prevAnchorY = points[0].y;
    let prevWidth = rawWidths[0];

    for (let i = 1; i < points.length - 1; i++) {
      const ctrl = points[i];
      const next = points[i + 1];
      const nextAnchorX = (ctrl.x + next.x) * 0.5;
      const nextAnchorY = (ctrl.y + next.y) * 0.5;
      const segLen =
        Math.hypot(ctrl.x - prevAnchorX, ctrl.y - prevAnchorY) +
        Math.hypot(nextAnchorX - ctrl.x, nextAnchorY - ctrl.y);
      const steps = Math.max(2, Math.min(10, Math.ceil(segLen / 4.5)));
      const endW = (rawWidths[i] + rawWidths[i + 1]) * 0.5;

      for (let s = 1; s <= steps; s++) {
        const t = s / steps;
        const inv = 1 - t;
        const x = inv * inv * prevAnchorX + 2 * inv * t * ctrl.x + t * t * nextAnchorX;
        const y = inv * inv * prevAnchorY + 2 * inv * t * ctrl.y + t * t * nextAnchorY;
        const w = prevWidth + (endW - prevWidth) * t;
        appendSample(x, y, w);
      }
      prevAnchorX = nextAnchorX;
      prevAnchorY = nextAnchorY;
      prevWidth = endW;
    }

    const last = points[points.length - 1];
    const lastW = rawWidths[rawWidths.length - 1];
    for (let s = 1; s <= 3; s++) {
      const t = s / 3;
      appendSample(
        prevAnchorX + (last.x - prevAnchorX) * t,
        prevAnchorY + (last.y - prevAnchorY) * t,
        prevWidth + (lastW - prevWidth) * t
      );
    }
  }

  // 3. Sharp calligraphic entry (起笔入锋) & exit (收笔出锋) taper
  if (samples.length >= 2 && totalDist > baseWidth * 2.2) {
    const startTaperLen = Math.min(totalDist * 0.28, Math.max(14, baseWidth * 5.2));
    const endTaperLen = Math.min(totalDist * 0.30, Math.max(16, baseWidth * 5.6));
    for (let i = 0; i < samples.length; i++) {
      const d = samples[i].distance;
      let scale = 1;
      if (d < startTaperLen) {
        const u = Math.max(0, Math.min(1, d / Math.max(0.001, startTaperLen)));
        const eased = 1 - Math.pow(1 - u, 2.2);
        scale = Math.min(scale, 0.14 + 0.86 * eased);
      }
      const distFromEnd = totalDist - d;
      if (distFromEnd < endTaperLen) {
        const u = Math.max(0, Math.min(1, distFromEnd / Math.max(0.001, endTaperLen)));
        const eased = 1 - Math.pow(1 - u, 2.0);
        scale = Math.min(scale, 0.16 + 0.84 * eased);
      }
      samples[i].width = Math.max(0.55, samples[i].width * scale);
    }
  }

  return samples;
}

function traceTaperedRibbon(
  ctx: CanvasRenderingContext2D,
  points: BrushPoint[],
  baseWidth: number
): boolean {
  const samples = buildTaperedSamples(points, baseWidth);
  if (samples.length < 2) return false;
  const leftX: number[] = [];
  const leftY: number[] = [];
  const rightX: number[] = [];
  const rightY: number[] = [];

  for (let i = 0; i < samples.length; i++) {
    const curr = samples[i];
    const prev = i > 0 ? samples[i - 1] : curr;
    const next = i < samples.length - 1 ? samples[i + 1] : curr;
    let tx = next.x - prev.x;
    let ty = next.y - prev.y;
    const len = Math.hypot(tx, ty);
    if (len > 0.0001) {
      tx /= len;
      ty /= len;
    } else {
      tx = 1;
      ty = 0;
    }
    const nx = -ty;
    const ny = tx;
    const halfW = curr.width * 0.5;
    leftX.push(curr.x + nx * halfW);
    leftY.push(curr.y + ny * halfW);
    rightX.push(curr.x - nx * halfW);
    rightY.push(curr.y - ny * halfW);
  }

  ctx.beginPath();
  ctx.moveTo(samples[0].x, samples[0].y);
  for (let i = 0; i < leftX.length; i++) ctx.lineTo(leftX[i], leftY[i]);
  ctx.lineTo(samples[samples.length - 1].x, samples[samples.length - 1].y);
  for (let i = rightX.length - 1; i >= 0; i--) ctx.lineTo(rightX[i], rightY[i]);
  ctx.closePath();
  return true;
}

function traceSmoothPath(ctx: CanvasRenderingContext2D, pts: BrushPoint[]) {
  ctx.beginPath();
  if (!pts.length) return;
  ctx.moveTo(pts[0].x, pts[0].y);
  if (pts.length === 1) {
    ctx.lineTo(pts[0].x + 0.25, pts[0].y + 0.25);
    return;
  }
  if (pts.length === 2) {
    ctx.lineTo(pts[1].x, pts[1].y);
    return;
  }
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i].x + pts[i + 1].x) * 0.5;
    const my = (pts[i].y + pts[i + 1].y) * 0.5;
    ctx.quadraticCurveTo(pts[i].x, pts[i].y, mx, my);
  }
  const last = pts[pts.length - 1];
  ctx.lineTo(last.x, last.y);
}

// ===== Rainbow gradient helpers (offscreen source-in mask) =====
function rainbowSeedFromId(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) {
    h = (h * 31 + id.charCodeAt(i)) % 360;
  }
  return h / 360;
}

function makeRainbowGradient(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  seed: number
): CanvasGradient {
  const grad = ctx.createLinearGradient(x, y, x + Math.max(1, w), y + Math.max(1, h));
  const stopCount = 7;
  for (let i = 0; i < stopCount; i++) {
    const t = i / (stopCount - 1);
    const hue = ((seed + t * 0.92) % 1) * 360;
    grad.addColorStop(t, `hsl(${hue.toFixed(1)}, 90%, 56%)`);
  }
  return grad;
}

let rainbowMaskCanvas: HTMLCanvasElement | null = null;
function drawWithRainbow(
  targetCtx: CanvasRenderingContext2D,
  el: BrushElement,
  alpha: number,
  drawShape: (ctx: CanvasRenderingContext2D) => void
) {
  const box = getBounds(el);
  const pad = 10;
  const rx = Math.floor(box.x - pad);
  const ry = Math.floor(box.y - pad);
  const rw = Math.max(4, Math.ceil(box.w + pad * 2));
  const rh = Math.max(4, Math.ceil(box.h + pad * 2));

  if (!rainbowMaskCanvas) rainbowMaskCanvas = document.createElement('canvas');
  const maxDim = 2048;
  const scale = Math.min(2, maxDim / Math.max(rw, rh, 1));
  const cw = Math.max(2, Math.ceil(rw * scale));
  const ch = Math.max(2, Math.ceil(rh * scale));
  if (rainbowMaskCanvas.width !== cw || rainbowMaskCanvas.height !== ch) {
    rainbowMaskCanvas.width = cw;
    rainbowMaskCanvas.height = ch;
  }
  const mctx = rainbowMaskCanvas.getContext('2d');
  if (!mctx) return;
  mctx.setTransform(1, 0, 0, 1, 0, 0);
  mctx.clearRect(0, 0, cw, ch);
  mctx.setTransform(scale, 0, 0, scale, -rx * scale, -ry * scale);
  drawShape(mctx);

  mctx.save();
  mctx.globalCompositeOperation = 'source-in';
  mctx.fillStyle = makeRainbowGradient(mctx, rx, ry, rw, rh, rainbowSeedFromId(el.id));
  mctx.fillRect(rx, ry, rw, rh);
  mctx.restore();

  targetCtx.save();
  targetCtx.globalAlpha *= alpha;
  targetCtx.drawImage(rainbowMaskCanvas, 0, 0, cw, ch, rx, ry, rw, rh);
  targetCtx.restore();
}

// ===== Individual shape renderers =====
function drawPenBody(ctx: CanvasRenderingContext2D, el: BrushElement, fill: string) {
  const pts = el.points;
  if (!pts || !pts.length) return;
  ctx.fillStyle = fill;
  ctx.strokeStyle = fill;
  if (pts.length === 1) {
    const r = el.width * 0.48;
    ctx.beginPath();
    ctx.arc(pts[0].x, pts[0].y, r, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  if (traceTaperedRibbon(ctx, pts, el.width)) {
    ctx.fill();
    return;
  }
  const r = el.width * 0.48;
  ctx.beginPath();
  ctx.arc(pts[0].x, pts[0].y, r, 0, Math.PI * 2);
  ctx.fill();
}

function drawHighlighterBody(
  ctx: CanvasRenderingContext2D,
  el: BrushElement,
  stroke: string,
  opaqueMask: boolean
) {
  const pts = el.points;
  if (!pts || !pts.length) return;
  ctx.save();
  if (!opaqueMask) ctx.globalAlpha *= 0.35;
  ctx.strokeStyle = opaqueMask ? '#ffffff' : stroke;
  ctx.lineWidth = Math.max(3, el.width * 2.5);
  ctx.lineCap = 'square';
  ctx.lineJoin = 'round';
  traceSmoothPath(ctx, pts);
  ctx.stroke();
  ctx.restore();
}

// ===== Stroke dash, curve midpoint, and Excalidraw-style arrow binding helpers =====
export function getLineDash(style: BrushStrokeStyle | undefined, width: number): number[] {
  if (style === 'dashed') return [Math.max(8, width * 3.1), Math.max(5, width * 1.9)];
  if (style === 'dotted') return [0.5, Math.max(6, width * 2.3)];
  return [];
}

export function getMidpointOnLineOrArrow(el: BrushElement): BrushPoint {
  if (!el.start || !el.end) return { x: 0, y: 0 };
  if (!el.control) {
    return { x: (el.start.x + el.end.x) * 0.5, y: (el.start.y + el.end.y) * 0.5 };
  }
  return {
    x: 0.25 * el.start.x + 0.5 * el.control.x + 0.25 * el.end.x,
    y: 0.25 * el.start.y + 0.5 * el.control.y + 0.25 * el.end.y,
  };
}

export function controlPointForMidpoint(start: BrushPoint, end: BrushPoint, mid: BrushPoint): BrushPoint {
  return {
    x: 2 * mid.x - 0.5 * (start.x + end.x),
    y: 2 * mid.y - 0.5 * (start.y + end.y),
  };
}

export function isBindableTarget(el: BrushElement): boolean {
  return (
    el.type === 'rectangle' ||
    el.type === 'ellipse' ||
    el.type === 'text' ||
    el.type === 'stepBadge' ||
    el.type === 'image'
  );
}

export function getTargetCoreRect(el: BrushElement): BrushRect | null {
  if ((el.type === 'rectangle' || el.type === 'ellipse' || el.type === 'image') && el.rect) {
    return el.rect;
  }
  if (el.type === 'text' && el.pos) {
    return getTextPillRect(el.pos, el.text || '', el.fontSize || 20);
  }
  if (el.type === 'stepBadge' && el.center) {
    const r = stepBadgeRadius(el.width);
    return { x: el.center.x - r, y: el.center.y - r, w: r * 2, h: r * 2 };
  }
  return null;
}

export function resolveBoundPoint(target: BrushElement, binding: BrushBinding): BrushPoint | null {
  const r = getTargetCoreRect(target);
  if (!r) return null;
  const cx = r.x + r.w * binding.anchorX;
  const cy = r.y + r.h * binding.anchorY;
  // Slightly push cardinal edge points outward so the arrowhead sits crisply beside the box
  const gap = 3;
  if (target.type === 'ellipse' || target.type === 'stepBadge') {
    const rx = r.w / 2;
    const ry = r.h / 2;
    const dx = cx - (r.x + rx);
    const dy = cy - (r.y + ry);
    const norm = Math.hypot(dx / Math.max(1, rx), dy / Math.max(1, ry));
    if (norm > 0.01) {
      const ang = Math.atan2(dy / Math.max(1, ry), dx / Math.max(1, rx));
      return { x: r.x + rx + Math.cos(ang) * (rx + gap), y: r.y + ry + Math.sin(ang) * (ry + gap) };
    }
  }
  let ox = cx;
  let oy = cy;
  if (Math.abs(binding.anchorX) < 0.02) ox -= gap;
  else if (Math.abs(binding.anchorX - 1) < 0.02) ox += gap;
  if (Math.abs(binding.anchorY) < 0.02) oy -= gap;
  else if (Math.abs(binding.anchorY - 1) < 0.02) oy += gap;
  return { x: ox, y: oy };
}

export function findNearestBindable(
  elements: BrushElement[],
  pt: BrushPoint,
  excludeId: string | null,
  fixedCardinal: boolean,
  threshold = 28
): { target: BrushElement; binding: BrushBinding; point: BrushPoint } | null {
  let best: { target: BrushElement; binding: BrushBinding; point: BrushPoint; dist: number } | null = null;
  const cardinals: [number, number][] = [
    [0.5, 0],
    [1, 0.5],
    [0.5, 1],
    [0, 0.5],
  ];

  for (let i = elements.length - 1; i >= 0; i--) {
    const el = elements[i];
    if (!isBindableTarget(el) || el.id === excludeId) continue;
    const r = getTargetCoreRect(el);
    if (!r || r.w < 4 || r.h < 4) continue;

    // Must be inside or within threshold of target box
    const inExpanded =
      pt.x >= r.x - threshold &&
      pt.x <= r.x + r.w + threshold &&
      pt.y >= r.y - threshold &&
      pt.y <= r.y + r.h + threshold;
    if (!inExpanded) continue;

    let anchorX = 0.5;
    let anchorY = 0;
    if (fixedCardinal) {
      let minD = Infinity;
      for (const [ax, ay] of cardinals) {
        const px = r.x + r.w * ax;
        const py = r.y + r.h * ay;
        const d = Math.hypot(pt.x - px, pt.y - py);
        if (d < minD) {
          minD = d;
          anchorX = ax;
          anchorY = ay;
        }
      }
    } else {
      // Snap to nearest point on the perimeter (clamped to box edges)
      const cx = Math.max(r.x, Math.min(r.x + r.w, pt.x));
      const cy = Math.max(r.y, Math.min(r.y + r.h, pt.y));
      const dL = Math.abs(cx - r.x);
      const dR = Math.abs(r.x + r.w - cx);
      const dT = Math.abs(cy - r.y);
      const dB = Math.abs(r.y + r.h - cy);
      const m = Math.min(dL, dR, dT, dB);
      let sx = cx;
      let sy = cy;
      if (m === dL) sx = r.x;
      else if (m === dR) sx = r.x + r.w;
      else if (m === dT) sy = r.y;
      else sy = r.y + r.h;
      anchorX = (sx - r.x) / Math.max(1, r.w);
      anchorY = (sy - r.y) / Math.max(1, r.h);
    }

    const binding: BrushBinding = { elementId: el.id, anchorX, anchorY, fixed: fixedCardinal || undefined };
    const snapPt = resolveBoundPoint(el, binding);
    if (!snapPt) continue;
    const dist = Math.hypot(pt.x - snapPt.x, pt.y - snapPt.y);
    if (!best || dist < best.dist) {
      best = { target: el, binding, point: snapPt, dist };
    }
  }
  return best ? { target: best.target, binding: best.binding, point: best.point } : null;
}

function drawLineBody(ctx: CanvasRenderingContext2D, el: BrushElement, stroke: string) {
  if (!el.start || !el.end) return;
  ctx.save();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = el.width;
  ctx.lineCap = 'round';
  ctx.setLineDash(getLineDash(el.strokeStyle, el.width));
  ctx.beginPath();
  ctx.moveTo(el.start.x, el.start.y);
  if (el.control) {
    ctx.quadraticCurveTo(el.control.x, el.control.y, el.end.x, el.end.y);
  } else {
    ctx.lineTo(el.end.x, el.end.y);
  }
  ctx.stroke();
  ctx.restore();
}

function drawArrowBody(ctx: CanvasRenderingContext2D, el: BrushElement, color: string) {
  if (!el.start || !el.end) return;
  const ctrl = el.control;
  const refPt = ctrl || el.start;
  const dx = el.end.x - refPt.x;
  const dy = el.end.y - refPt.y;
  const totalLen = Math.hypot(el.end.x - el.start.x, el.end.y - el.start.y);
  const tailLen = Math.hypot(dx, dy);
  if (Math.max(totalLen, tailLen) <= 1) return;
  const ang = tailLen > 0.5 ? Math.atan2(dy, dx) : Math.atan2(el.end.y - el.start.y, el.end.x - el.start.x);
  const hLen = Math.min(Math.max(totalLen, tailLen) * 0.45, Math.max(16, el.width * 4.2));
  const hWid = hLen * 0.62;
  const sx = el.end.x - Math.cos(ang) * hLen * 0.68;
  const sy = el.end.y - Math.sin(ang) * hLen * 0.68;

  ctx.save();
  ctx.strokeStyle = color;
  ctx.fillStyle = color;
  ctx.lineWidth = el.width;
  ctx.lineCap = 'round';
  ctx.setLineDash(getLineDash(el.strokeStyle, el.width));
  ctx.beginPath();
  ctx.moveTo(el.start.x, el.start.y);
  if (ctrl) {
    ctx.quadraticCurveTo(ctrl.x, ctrl.y, sx, sy);
  } else {
    ctx.lineTo(sx, sy);
  }
  ctx.stroke();

  // Crisp solid swallowtail arrowhead (never dashed)
  ctx.setLineDash([]);
  ctx.beginPath();
  ctx.moveTo(el.end.x, el.end.y);
  ctx.lineTo(
    el.end.x - Math.cos(ang) * hLen + Math.sin(ang) * hWid * 0.5,
    el.end.y - Math.sin(ang) * hLen - Math.cos(ang) * hWid * 0.5
  );
  ctx.lineTo(
    el.end.x - Math.cos(ang) * hLen * 0.78,
    el.end.y - Math.sin(ang) * hLen * 0.78
  );
  ctx.lineTo(
    el.end.x - Math.cos(ang) * hLen - Math.sin(ang) * hWid * 0.5,
    el.end.y - Math.sin(ang) * hLen + Math.cos(ang) * hWid * 0.5
  );
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawRectBody(ctx: CanvasRenderingContext2D, el: BrushElement, color: string) {
  if (!el.rect) return;
  const r = el.rect;
  const rad = Math.min(10, Math.min(r.w, r.h) * 0.16);
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(r.x, r.y, r.w, r.h, rad);
  if (el.filled) {
    ctx.fillStyle = hexToRgba(color, 0.22);
    ctx.fill();
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = el.width;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.setLineDash(getLineDash(el.strokeStyle, el.width));
  ctx.stroke();
  ctx.restore();
}

function drawEllipseBody(ctx: CanvasRenderingContext2D, el: BrushElement, color: string) {
  if (!el.rect) return;
  const r = el.rect;
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(r.x + r.w / 2, r.y + r.h / 2, Math.max(0.5, r.w / 2), Math.max(0.5, r.h / 2), 0, 0, Math.PI * 2);
  if (el.filled) {
    ctx.fillStyle = hexToRgba(color, 0.22);
    ctx.fill();
  }
  ctx.strokeStyle = color;
  ctx.lineWidth = el.width;
  ctx.lineCap = 'round';
  ctx.setLineDash(getLineDash(el.strokeStyle, el.width));
  ctx.stroke();
  ctx.restore();
}

function drawTextElement(ctx: CanvasRenderingContext2D, el: BrushElement) {
  if (!el.pos || !el.text) return;
  const fs = el.fontSize || 20;
  const m = measureTextBlock(el.text, fs);
  const pillRect = {
    x: el.pos.x - TEXT_PAD_X,
    y: el.pos.y - TEXT_PAD_Y,
    w: m.w + TEXT_PAD_X * 2,
    h: m.h + TEXT_PAD_Y * 2,
  };
  const needsDark = !el.isRainbow && colorNeedsDarkBg(el.color);
  const pillBg = needsDark ? 'rgba(26, 26, 33, 0.88)' : 'rgba(255, 255, 255, 0.92)';

  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.14)';
  ctx.shadowBlur = 6;
  ctx.shadowOffsetY = 1.5;
  ctx.fillStyle = pillBg;
  ctx.beginPath();
  ctx.roundRect(pillRect.x, pillRect.y, pillRect.w, pillRect.h, TEXT_CORNER_RADIUS);
  ctx.fill();
  ctx.restore();

  ctx.strokeStyle = el.isRainbow ? 'rgba(175, 82, 222, 0.34)' : hexToRgba(el.color, 0.28);
  ctx.lineWidth = 0.85;
  ctx.beginPath();
  ctx.roundRect(pillRect.x, pillRect.y, pillRect.w, pillRect.h, TEXT_CORNER_RADIUS);
  ctx.stroke();

  ctx.font = `500 ${fs}px ${TEXT_FONT_FAMILY}`;
  ctx.textBaseline = 'middle';
  if (el.isRainbow) {
    ctx.fillStyle = makeRainbowGradient(
      ctx,
      el.pos.x,
      el.pos.y,
      m.w,
      m.h,
      rainbowSeedFromId(el.id)
    );
  } else {
    ctx.fillStyle = el.color;
  }
  for (let i = 0; i < m.lines.length; i++) {
    ctx.fillText(m.lines[i], el.pos.x, el.pos.y + i * m.lineHeight + fs * 0.54);
  }
}

function drawStepBadgeElement(ctx: CanvasRenderingContext2D, el: BrushElement) {
  if (!el.center) return;
  const r = stepBadgeRadius(el.width);
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.26)';
  ctx.shadowBlur = Math.min(8, r * 0.45);
  ctx.shadowOffsetY = Math.min(3, r * 0.16);
  if (el.isRainbow) {
    ctx.fillStyle = makeRainbowGradient(
      ctx,
      el.center.x - r,
      el.center.y - r,
      r * 2,
      r * 2,
      rainbowSeedFromId(el.id)
    );
  } else {
    ctx.fillStyle = el.color;
  }
  ctx.beginPath();
  ctx.arc(el.center.x, el.center.y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = Math.max(1.2, Math.min(2.6, r * 0.16));
  ctx.beginPath();
  ctx.arc(el.center.x, el.center.y, r, 0, Math.PI * 2);
  ctx.stroke();

  const label = String(el.number ?? 1);
  const fs = r * (label.length >= 2 ? 0.92 : 1.12);
  ctx.fillStyle = '#ffffff';
  ctx.font = `700 ${fs.toFixed(1)}px -apple-system, BlinkMacSystemFont, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, el.center.x, el.center.y + 0.5);
}

function drawMosaicElement(ctx: CanvasRenderingContext2D, el: BrushElement) {
  if (!el.rect) return;
  const r = el.rect;
  if (r.w < 4 || r.h < 4) return;
  const rad = Math.min(8, Math.min(r.w, r.h) * 0.2);
  ctx.save();
  ctx.beginPath();
  ctx.roundRect(r.x, r.y, r.w, r.h, rad);
  ctx.clip();
  let s = (el.seed || 0x9e3779b9) >>> 0;
  const tile = 12;
  for (let y = r.y; y < r.y + r.h; y += tile) {
    for (let x = r.x; x < r.x + r.w; x += tile) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      const v = ((s >>> 24) & 255) / 255;
      const tint = ((s >>> 16) & 255) / 255;
      const shade = 0.22 + v * 0.54;
      const red = Math.round(Math.min(1, Math.max(0, shade + (tint - 0.5) * 0.08)) * 255);
      const green = Math.round(Math.min(1, Math.max(0, shade + (tint - 0.5) * 0.06)) * 255);
      const blue = Math.round(Math.min(1, Math.max(0, shade + 0.05)) * 255);
      ctx.fillStyle = `rgba(${red},${green},${blue},0.96)`;
      ctx.fillRect(x, y, tile + 0.6, tile + 0.6);
    }
  }
  ctx.restore();
  ctx.strokeStyle = 'rgba(255,255,255,0.38)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(r.x, r.y, r.w, r.h, rad);
  ctx.stroke();
}

// ===== Pasted image element cache (stores URL ref, never base64 in drawing JSON) =====
const canvasImageCache = new Map<string, HTMLImageElement>();
const canvasImageCallbacks = new Map<string, Set<() => void>>();

export function getCachedCanvasImage(fileName: string): HTMLImageElement | null {
  const img = canvasImageCache.get(fileName);
  return img && img.complete && img.naturalWidth > 0 ? img : null;
}

export function requestCanvasImage(fileName: string, onLoad?: () => void): HTMLImageElement | null {
  const cached = canvasImageCache.get(fileName);
  if (cached) {
    if (cached.complete && cached.naturalWidth > 0) return cached;
    if (onLoad) {
      let set = canvasImageCallbacks.get(fileName);
      if (!set) {
        set = new Set();
        canvasImageCallbacks.set(fileName, set);
      }
      set.add(onLoad);
    }
    return null;
  }
  if (typeof Image === 'undefined') return null;
  const img = new Image();
  img.crossOrigin = 'anonymous';
  canvasImageCache.set(fileName, img);
  if (onLoad) {
    const set = new Set<() => void>();
    set.add(onLoad);
    canvasImageCallbacks.set(fileName, set);
  }
  img.onload = () => {
    const set = canvasImageCallbacks.get(fileName);
    canvasImageCallbacks.delete(fileName);
    if (set) {
      for (const cb of set) cb();
    }
  };
  img.onerror = () => {
    canvasImageCache.delete(fileName);
    canvasImageCallbacks.delete(fileName);
  };
  img.src = `/note-img/${encodeURIComponent(fileName)}`;
  return null;
}

export function ensureCanvasImageLoaded(fileName: string): Promise<HTMLImageElement | null> {
  const cached = getCachedCanvasImage(fileName);
  if (cached) return Promise.resolve(cached);
  return new Promise((resolve) => {
    const img = requestCanvasImage(fileName, () => {
      resolve(getCachedCanvasImage(fileName));
    });
    if (img) resolve(img);
    setTimeout(() => resolve(getCachedCanvasImage(fileName)), 4000);
  });
}

function drawImageElement(ctx: CanvasRenderingContext2D, el: BrushElement) {
  if (!el.rect || !el.imageFileName) return;
  const r = el.rect;
  const img = getCachedCanvasImage(el.imageFileName);
  if (!img) {
    ctx.save();
    ctx.fillStyle = 'rgba(148, 163, 184, 0.16)';
    ctx.strokeStyle = 'rgba(148, 163, 184, 0.4)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(r.x, r.y, r.w, r.h, 4);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
    return;
  }
  const nw = img.naturalWidth;
  const nh = img.naturalHeight;
  const crop = el.crop || { x: 0, y: 0, w: 1, h: 1 };
  const sx = Math.max(0, Math.min(nw - 1, crop.x * nw));
  const sy = Math.max(0, Math.min(nh - 1, crop.y * nh));
  const sw = Math.max(1, Math.min(nw - sx, crop.w * nw));
  const sh = Math.max(1, Math.min(nh - sy, crop.h * nh));
  ctx.drawImage(img, sx, sy, sw, sh, r.x, r.y, r.w, r.h);
}

function drawEraserBody(ctx: CanvasRenderingContext2D, el: BrushElement) {
  const pts = el.points;
  if (!pts || !pts.length) return;
  const diameter = Math.max(2, el.width);
  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.fillStyle = '#000000';
  ctx.strokeStyle = '#000000';
  if (pts.length === 1) {
    ctx.beginPath();
    ctx.arc(pts[0].x, pts[0].y, diameter * 0.5, 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.lineWidth = diameter;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    traceSmoothPath(ctx, pts);
    ctx.stroke();
  }
  ctx.restore();
}

export function drawElement(
  ctx: CanvasRenderingContext2D,
  el: BrushElement,
  selected: boolean
): void {
  ctx.save();
  switch (el.type) {
    case 'pen':
      if (el.isRainbow) drawWithRainbow(ctx, el, 1, (c) => drawPenBody(c, el, '#ffffff'));
      else drawPenBody(ctx, el, el.color);
      break;
    case 'highlighter':
      if (el.isRainbow) drawWithRainbow(ctx, el, 0.4, (c) => drawHighlighterBody(c, el, '#ffffff', true));
      else drawHighlighterBody(ctx, el, el.color, false);
      break;
    case 'eraser':
      drawEraserBody(ctx, el);
      break;
    case 'line':
      if (el.isRainbow) drawWithRainbow(ctx, el, 1, (c) => drawLineBody(c, el, '#ffffff'));
      else drawLineBody(ctx, el, el.color);
      break;
    case 'arrow':
      if (el.isRainbow) drawWithRainbow(ctx, el, 1, (c) => drawArrowBody(c, el, '#ffffff'));
      else drawArrowBody(ctx, el, el.color);
      break;
    case 'rectangle':
      if (el.isRainbow) drawWithRainbow(ctx, el, 1, (c) => drawRectBody(c, el, '#ffffff'));
      else drawRectBody(ctx, el, el.color);
      break;
    case 'ellipse':
      if (el.isRainbow) drawWithRainbow(ctx, el, 1, (c) => drawEllipseBody(c, el, '#ffffff'));
      else drawEllipseBody(ctx, el, el.color);
      break;
    case 'text':
      drawTextElement(ctx, el);
      break;
    case 'stepBadge':
      drawStepBadgeElement(ctx, el);
      break;
    case 'mosaic':
      drawMosaicElement(ctx, el);
      break;
    case 'image':
      drawImageElement(ctx, el);
      break;
  }
  ctx.restore();

  if (selected && el.type !== 'arrow' && el.type !== 'line' && el.type !== 'image' && el.type !== 'eraser') {
    drawSelectionRing(ctx, el, false);
  }
}

export function drawBindTargetHighlight(
  ctx: CanvasRenderingContext2D,
  target: BrushElement,
  snapPoint: BrushPoint
): void {
  const r = getTargetCoreRect(target);
  if (!r) return;
  ctx.save();
  ctx.strokeStyle = 'rgba(124, 109, 240, 0.85)';
  ctx.lineWidth = 1.6;
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  if (target.type === 'ellipse' || target.type === 'stepBadge') {
    ctx.ellipse(r.x + r.w / 2, r.y + r.h / 2, r.w / 2 + 4, r.h / 2 + 4, 0, 0, Math.PI * 2);
  } else {
    ctx.roundRect(r.x - 4, r.y - 4, r.w + 8, r.h + 8, TEXT_CORNER_RADIUS + 3);
  }
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = '#7c6df0';
  ctx.beginPath();
  ctx.arc(snapPoint.x, snapPoint.y, 4.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

export function drawSelectionRing(
  ctx: CanvasRenderingContext2D,
  el: BrushElement,
  isHoverOnly: boolean
): void {
  const b = getBounds(el);
  if (b.w <= 0 || b.h <= 0) return;
  ctx.save();
  ctx.strokeStyle = isHoverOnly ? 'rgba(0, 122, 255, 0.48)' : '#007aff';
  ctx.lineWidth = isHoverOnly ? 1.1 : 1.5;
  ctx.setLineDash([4, 3]);
  ctx.beginPath();
  ctx.roundRect(b.x - 2, b.y - 2, b.w + 4, b.h + 4, TEXT_CORNER_RADIUS + 2);
  ctx.stroke();
  ctx.restore();
}

// ===== MacBrush live cursor size preview pills (overlay only, never exported) =====
export function drawBrushSizePreview(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  lineWidth: number,
  color: string,
  isRainbow: boolean,
  alpha: number
): void {
  if (alpha <= 0.01) return;
  const r = Math.max(3, lineWidth * 0.5);
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.fillStyle = isRainbow ? 'rgba(175, 82, 222, 0.5)' : hexToRgba(color, 0.45);
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.92)';
  ctx.lineWidth = 1.5;
  ctx.stroke();

  const label = formatLineWidth(lineWidth);
  ctx.font = '600 11px ui-monospace, SFMono-Regular, Menlo, monospace';
  const tw = ctx.measureText(label).width;
  const pw = tw + 12;
  const ph = 20;
  const px = x + r + 10;
  const py = y - ph / 2;
  ctx.fillStyle = 'rgba(20, 22, 27, 0.86)';
  ctx.beginPath();
  ctx.roundRect(px, py, pw, ph, ph / 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.lineWidth = 0.75;
  ctx.stroke();

  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, px + 6, py + ph / 2 + 0.5);
  ctx.restore();
}

export function drawTextSizePreview(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  fontSize: number,
  color: string,
  isRainbow: boolean,
  alpha: number
): void {
  if (alpha <= 0.01) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  const label = `Aa  ${Math.round(fontSize)}pt`;
  ctx.font = '600 12px ui-monospace, SFMono-Regular, Menlo, monospace';
  const tw = ctx.measureText(label).width;
  const dot = 8;
  const pw = tw + dot + 20;
  const ph = 24;
  const px = x + 14;
  const py = y - ph / 2;

  ctx.fillStyle = 'rgba(20, 22, 27, 0.88)';
  ctx.beginPath();
  ctx.roundRect(px, py, pw, ph, ph / 2);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.22)';
  ctx.lineWidth = 0.75;
  ctx.stroke();

  ctx.fillStyle = isRainbow ? '#af52de' : color;
  ctx.beginPath();
  ctx.arc(px + 8 + dot / 2, py + ph / 2, dot / 2, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = '#ffffff';
  ctx.textBaseline = 'middle';
  ctx.fillText(label, px + 8 + dot + 6, py + ph / 2 + 0.5);
  ctx.restore();
}
