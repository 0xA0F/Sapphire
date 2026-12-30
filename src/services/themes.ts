import type { ThemeId, ThemeMode, ThemePolarity } from '../types';

export const DEFAULT_LIGHT_THEME: ThemeId = 'sapphire-light';
export const DEFAULT_DARK_THEME: ThemeId = 'obsidian-dark';

export interface ThemeDefinition {
  id: ThemeId;
  name: string;
  subtitle: string;
  polarity: ThemePolarity;
  surfaceBg: string;
  preview: {
    surface: string;
    sidebar: string;
    canvas: string;
    border: string;
    text: string;
    muted: string;
    accent: string;
  };
}

export const BUILTIN_THEMES: ThemeDefinition[] = [
  {
    id: 'sapphire-light',
    name: '蓝宝石 · 晨雾',
    subtitle: 'M3 清爽 · 默认白昼',
    polarity: 'light',
    surfaceBg: '#f7f9fc',
    preview: {
      surface: '#f7f9fc',
      sidebar: '#f2f5fa',
      canvas: '#ffffff',
      border: '#d4dce8',
      text: '#191c22',
      muted: '#4c5667',
      accent: '#1e56b5',
    },
  },
  {
    id: 'notion-paper',
    name: '暖纸 · 素笺',
    subtitle: 'Notion 暖白 · 护眼长文',
    polarity: 'light',
    surfaceBg: '#f5f1e9',
    preview: {
      surface: '#f5f1e9',
      sidebar: '#efeae0',
      canvas: '#fbf9f5',
      border: '#ddd5c5',
      text: '#2c2620',
      muted: '#665c50',
      accent: '#9a5b25',
    },
  },
  {
    id: 'sage-mist',
    name: '青岚 · 护眼绿',
    subtitle: '低饱和松绿 · 久看不累',
    polarity: 'light',
    surfaceBg: '#ebf2ec',
    preview: {
      surface: '#ebf2ec',
      sidebar: '#e4ede5',
      canvas: '#f5f9f5',
      border: '#c9d8cb',
      text: '#1d2b24',
      muted: '#4a6055',
      accent: '#256d52',
    },
  },
  {
    id: 'rose-dawn',
    name: '晨樱 · 柔纸',
    subtitle: 'Rosé Pine · 温润手账',
    polarity: 'light',
    surfaceBg: '#f4ede5',
    preview: {
      surface: '#f4ede5',
      sidebar: '#efe6dc',
      canvas: '#faf4ed',
      border: '#dfd2c5',
      text: '#3d3852',
      muted: '#5e5975',
      accent: '#9e4762',
    },
  },
  {
    id: 'obsidian-dark',
    name: '蓝宝石 · 曜石',
    subtitle: 'Obsidian 柔灰 · 默认深色',
    polarity: 'dark',
    surfaceBg: '#111318',
    preview: {
      surface: '#111318',
      sidebar: '#191d25',
      canvas: '#161920',
      border: '#323947',
      text: '#c2c6cf',
      muted: '#8d95a5',
      accent: '#8fb6f5',
    },
  },
  {
    id: 'nord-night',
    name: '北欧 · 极夜',
    subtitle: 'Nord 冰蓝 · 冷静低眩光',
    polarity: 'dark',
    surfaceBg: '#262b36',
    preview: {
      surface: '#262b36',
      sidebar: '#292f3b',
      canvas: '#2e3440',
      border: '#434c5e',
      text: '#cdd4e0',
      muted: '#9ca8bd',
      accent: '#88c0d0',
    },
  },
  {
    id: 'catppuccin-mocha',
    name: '摩卡 · 暖夜',
    subtitle: '暖灰去蓝光 · 深夜写作',
    polarity: 'dark',
    surfaceBg: '#161513',
    preview: {
      surface: '#161513',
      sidebar: '#1f1e1b',
      canvas: '#1c1b19',
      border: '#3b3732',
      text: '#cbc5bc',
      muted: '#968f84',
      accent: '#d9a066',
    },
  },
  {
    id: 'tokyo-night',
    name: '东京 · 暮蓝',
    subtitle: 'Tokyo Night · 静谧深邃',
    polarity: 'dark',
    surfaceBg: '#141724',
    preview: {
      surface: '#141724',
      sidebar: '#171a28',
      canvas: '#1a1d2b',
      border: '#363d59',
      text: '#bfc8e0',
      muted: '#8691b5',
      accent: '#7aa2f7',
    },
  },
];

export const LIGHT_THEMES: ThemeDefinition[] = BUILTIN_THEMES.filter((t) => t.polarity === 'light');
export const DARK_THEMES: ThemeDefinition[] = BUILTIN_THEMES.filter((t) => t.polarity === 'dark');

const THEME_MAP = new Map<ThemeId, ThemeDefinition>(BUILTIN_THEMES.map((t) => [t.id, t]));

export function isThemeId(val: unknown): val is ThemeId {
  return typeof val === 'string' && THEME_MAP.has(val as ThemeId);
}

export function getThemeDef(id: ThemeId): ThemeDefinition {
  return THEME_MAP.get(id) || THEME_MAP.get(DEFAULT_LIGHT_THEME)!;
}

export function resolveThemeId(
  raw: ThemeMode | string | null | undefined,
  systemPolarity: ThemePolarity
): ThemeId {
  if (isThemeId(raw)) return raw;
  if (raw === 'light') return DEFAULT_LIGHT_THEME;
  if (raw === 'dark') return DEFAULT_DARK_THEME;
  return systemPolarity === 'dark' ? DEFAULT_DARK_THEME : DEFAULT_LIGHT_THEME;
}
