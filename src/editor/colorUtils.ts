// Exact preset palettes from 独立图文笔记本_现有功能与规格说明.md
export const HIGHLIGHT_PRESETS = [
  { name: '暖黄', hex: '#fef08a' },
  { name: '薄荷绿', hex: '#bbf7d0' },
  { name: '天蓝', hex: '#bae6fd' },
  { name: '樱花粉', hex: '#fbcfe8' },
  { name: '杏橘', hex: '#fed7aa' },
  { name: '熏衣紫', hex: '#ddd6fe' },
  { name: '云雾灰', hex: '#e2e8f0' },
];

export const TEXT_COLOR_PRESETS = [
  { name: '正红', hex: '#dc2626' },
  { name: '橙红', hex: '#ea580c' },
  { name: '琥珀', hex: '#d97706' },
  { name: '翠绿', hex: '#16a34a' },
  { name: '钴蓝', hex: '#2563eb' },
  { name: '紫罗兰', hex: '#7c3aed' },
  { name: '洋红', hex: '#db2777' },
  { name: '石板灰', hex: '#64748b' },
];

export function parseColorToRgb(color: string): { r: number; g: number; b: number } | null {
  if (!color || typeof color !== 'string') return null;
  const trimmed = color.trim();

  // #rgb or #rrggbb
  const hexMatch = trimmed.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (hexMatch) {
    let h = hexMatch[1];
    if (h.length === 3) {
      h = h[0] + h[0] + h[1] + h[1] + h[2] + h[2];
    }
    return {
      r: parseInt(h.slice(0, 2), 16),
      g: parseInt(h.slice(2, 4), 16),
      b: parseInt(h.slice(4, 6), 16),
    };
  }

  // rgb(r, g, b) / rgba(r, g, b, a)
  const rgbMatch = trimmed.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
  if (rgbMatch) {
    return {
      r: Number(rgbMatch[1]),
      g: Number(rgbMatch[2]),
      b: Number(rgbMatch[3]),
    };
  }

  return null;
}

/**
 * Exact luminance formula from user's specification:
 * 0.299R + 0.587G + 0.114B > 145 => dark text (#1f2328), else white text (#ffffff)
 */
export function getContrastTextColor(bgColor: string): string {
  const rgb = parseColorToRgb(bgColor);
  if (!rgb) return '#1f2328';
  const luminance = 0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b;
  return luminance > 145 ? '#1f2328' : '#ffffff';
}

export function normalizeHex(color: string, fallback = '#fef08a'): string {
  const rgb = parseColorToRgb(color);
  if (!rgb) return fallback;
  const toHex = (v: number) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
  return `#${toHex(rgb.r)}${toHex(rgb.g)}${toHex(rgb.b)}`;
}

// ===== Office / Obsidian-style 10-column Color Matrix =====
export const THEME_BASE_COLORS: { name: string; hex: string }[] = [
  { name: '纯白', hex: '#ffffff' },
  { name: '纯黑', hex: '#000000' },
  { name: '米灰', hex: '#eeece1' },
  { name: '藏青', hex: '#1f497d' },
  { name: '经典蓝', hex: '#4f81bd' },
  { name: '砖红', hex: '#c0504d' },
  { name: '橄榄绿', hex: '#9bbb59' },
  { name: '紫藤', hex: '#8064a2' },
  { name: '湖青', hex: '#4bacc6' },
  { name: '暖橙', hex: '#f79646' },
];

export const THEME_SHADE_ROWS: string[][] = [
  ['#f2f2f2', '#7f7f7f', '#ddd9c3', '#c6d9f0', '#dbe5f1', '#f2dcdb', '#ebf1dd', '#e5e0ec', '#dbeef3', '#fdeada'],
  ['#d8d8d8', '#595959', '#c4bd97', '#8db3e2', '#b8cce4', '#e5b9b7', '#d7e3bc', '#ccc1d9', '#b7dde8', '#fbd5b5'],
  ['#bfbfbf', '#3f3f3f', '#938953', '#548dd4', '#95b3d7', '#d99694', '#c3d69b', '#b2a2c7', '#92cddc', '#fac08f'],
  ['#a5a5a5', '#262626', '#494429', '#17365d', '#366092', '#953734', '#76923c', '#5f497a', '#31859b', '#e36c09'],
  ['#7f7f7f', '#0c0c0c', '#1d1b10', '#0f243e', '#244061', '#632423', '#4f6128', '#3f3151', '#205867', '#974806'],
];

export const STANDARD_COLORS: { name: string; hex: string }[] = [
  { name: '深红', hex: '#c00000' },
  { name: '正红', hex: '#ff0000' },
  { name: '金黄', hex: '#ffc000' },
  { name: '明黄', hex: '#ffff00' },
  { name: '嫩绿', hex: '#92d050' },
  { name: '翠绿', hex: '#00b050' },
  { name: '天蓝', hex: '#00b0f0' },
  { name: '蔚蓝', hex: '#0070c0' },
  { name: '深蓝', hex: '#002060' },
  { name: '深紫', hex: '#7030a0' },
];

export const DEFAULT_CUSTOM_TEXT_COLORS = ['#e03e2d', '#d97706', '#2563eb', '#7c3aed', '#64748b'];
export const DEFAULT_CUSTOM_HIGHLIGHT_COLORS = ['#fef08a', '#bbf7d0', '#bae6fd', '#fbcfe8', '#ddd6fe'];
export const DEFAULT_CUSTOM_BRUSH_COLORS = ['#e03e2d', '#d97706', '#16a34a', '#2563eb', '#7c3aed'];

export function loadCustomColors(storageKey: string, defaults: string[]): string[] {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return [...defaults];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [...defaults];
    const clean = parsed
      .filter((x): x is string => typeof x === 'string' && /^#[0-9a-f]{6}$/i.test(x))
      .map((x) => x.toLowerCase());
    return clean.length > 0 ? clean.slice(0, 10) : [...defaults];
  } catch {
    return [...defaults];
  }
}

export function pushCustomColor(
  storageKey: string,
  hex: string,
  defaults: string[],
  max = 10
): string[] {
  const norm = normalizeHex(hex, '').toLowerCase();
  if (!norm) return loadCustomColors(storageKey, defaults);
  const current = loadCustomColors(storageKey, defaults);
  const next = [norm, ...current.filter((c) => c.toLowerCase() !== norm)].slice(0, max);
  try {
    localStorage.setItem(storageKey, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
  return next;
}
