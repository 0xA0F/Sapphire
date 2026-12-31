export interface Folder {
  folder_id: string;
  name: string;
  parent_id: string;
  sort_order: number;
  created_at: string;
}

export interface NoteSummary {
  note_id: string;
  folder: string;
  folder_id: string;
  title: string;
  important: boolean;
  pinned?: boolean;
  remark: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
  snippet: string;
  image_count: number;
}

export interface Note {
  note_id: string;
  folder: string;
  folder_id: string;
  title: string;
  html: string;
  markdown?: string;
  body_format?: 'html' | 'markdown';
  plain_text: string;
  images_json: string;
  important: boolean;
  pinned?: boolean;
  remark: string;
  sort_order: number;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export type ImageSizePreset = 'small' | 'medium' | 'large';
export type ThemeId =
  | 'sapphire-light'
  | 'notion-paper'
  | 'sage-mist'
  | 'rose-dawn'
  | 'obsidian-dark'
  | 'nord-night'
  | 'catppuccin-mocha'
  | 'tokyo-night';
export type ThemePolarity = 'light' | 'dark';
export type ThemeMode = ThemeId | 'light' | 'dark' | 'system';

export type AiProviderId =
  | 'deepseek'
  | 'openai'
  | 'moonshot'
  | 'qwen'
  | 'zhipu'
  | 'siliconflow'
  | 'ollama'
  | 'custom';

export interface AiConfig {
  provider: AiProviderId;
  apiKey: string;
  baseUrl: string;
  model: string;
  customSystemPrompt?: string;
}

export type AiActionId =
  | 'polish'
  | 'rewrite'
  | 'concise'
  | 'expand'
  | 'fix'
  | 'bullets'
  | 'translate'
  | 'summarize'
  | 'continue'
  | 'todos'
  | 'custom';

export interface AppSettings {
  theme: ThemeMode;
  lastLightTheme?: ThemeId;
  lastDarkTheme?: ThemeId;
  zoom: number;
  imageSize: ImageSizePreset;
  sidebarWidth: number;
  sidebarCollapsed: boolean;
  collapsedFolders: string[];
  lastHighlightColor: string;
  lastTextColor: string;
  ai?: AiConfig;
}

export interface ImageUploadResult {
  file_name: string;
  mime: string;
  byte_size: number;
  url: string;
}

export type BrushToolId =
  | 'pen'
  | 'highlighter'
  | 'arrow'
  | 'line'
  | 'rectangle'
  | 'ellipse'
  | 'text'
  | 'stepBadge'
  | 'mosaic'
  | 'select'
  | 'pan'
  | 'eraser';

export interface MediaViewportState {
  visualRect: { left: number; top: number; width: number; height: number };
  scale: number;
  offset: { x: number; y: number };
  previewSrc: string;
}

export type BoardMode = 'whiteboard' | 'blackboard' | 'transparent';

export interface BrushPoint {
  x: number;
  y: number;
  t?: number;
}

export interface BrushRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export type BrushStrokeStyle = 'solid' | 'dashed' | 'dotted';

export interface BrushBinding {
  elementId: string;
  anchorX: number;
  anchorY: number;
  fixed?: boolean;
}

export interface BrushCrop {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface BrushElement {
  id: string;
  type: Exclude<BrushToolId, 'select' | 'pan'> | 'image';
  color: string;
  isRainbow?: boolean;
  width: number;
  points?: BrushPoint[];
  start?: BrushPoint;
  end?: BrushPoint;
  control?: BrushPoint;
  strokeStyle?: BrushStrokeStyle;
  startBinding?: BrushBinding;
  endBinding?: BrushBinding;
  rect?: BrushRect;
  filled?: boolean;
  center?: BrushPoint;
  number?: number;
  pos?: BrushPoint;
  text?: string;
  fontSize?: number;
  imageFileName?: string;
  naturalWidth?: number;
  naturalHeight?: number;
  crop?: BrushCrop;
  seed?: number;
  createdAt?: number;
}

export interface DrawingRecord {
  drawing_id: string;
  note_id: string;
  png_file_name: string;
  base_image_file_name: string;
  board_mode: BoardMode;
  canvas_width: number;
  canvas_height: number;
  elements: BrushElement[];
  url: string;
  created_at: string;
  updated_at: string;
}

export interface OpenMdResult {
  filePath: string;
  fileName: string;
  baseDir: string;
  content: string;
}

export type TabItem =
  | {
      kind: 'note';
      id: string; // note:<note_id>
      noteId: string;
      title: string;
      dirty?: boolean;
    }
  | {
      kind: 'md';
      id: string; // md:<filePath>
      filePath: string;
      fileName: string;
      baseDir: string;
      initialMarkdown: string;
      title: string;
      dirty?: boolean;
    }
  | {
      kind: 'brush';
      id: string; // brush:<id>
      title: string;
      sourceTabId: string;
      request: BrushModalRequest;
      dirty?: boolean;
    };

export interface BrushModalRequest {
  targetKind: 'note' | 'md';
  sourceTabId?: string;
  title?: string;
  noteId?: string;
  mode: 'new' | 'edit-drawing' | 'annotate-image';
  drawingId?: string;
  baseImageFileName?: string;
  baseImageUrl?: string;
  targetPos?: number; // TipTap node position to replace when updating
  existingPngFileName?: string;
  initialViewport?: MediaViewportState;
  onSaved: (result: {
    drawingId: string;
    pngFileName: string;
    url: string;
    replaceExisting: boolean;
  }) => void;
}

export interface ScratchpadNote {
  id: string;
  content: string;
  updatedAt: string;
}

export interface ScratchpadState {
  activeId: string;
  pinned: boolean;
  notes: ScratchpadNote[];
  updatedAt: string;
}

export interface SyncConfig {
  enabled: boolean;
  serverUrl: string;
  token: string;
  autoSyncIntervalS: number;
  vaultPath?: string;
}

export interface BlogConfig {
  configured: boolean;
  siteUrl: string;
  siteName: string;
  username: string;
  hasPassword: boolean;
}

export interface BlogCategory {
  id: number;
  name: string;
  count: number;
}

export interface BlogPost {
  id: number;
  postType?: 'post' | 'shuoshuo';
  title: string;
  preview?: string;
  status: 'publish' | 'draft' | 'pending' | 'private' | 'future' | string;
  date: string;
  modified: string;
  link: string;
  slug: string;
  excerpt: string;
  content: string;
  categories: number[];
}

export interface SyncStatus {
  enabled: boolean;
  serverUrl: string;
  hasToken: boolean;
  autoSyncIntervalS: number;
  syncing: boolean;
  pendingPush?: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
  lastSummary: {
    uploaded: number;
    downloaded: number;
    deletedRemote: number;
    deletedLocal: number;
    conflicts: number;
  } | null;
  fileCount: number;
  conflicts: number;
  latencyMs?: number | null;
}

export interface StorageRecentItem {
  path: string;
  exists: boolean;
  hasDb: boolean;
  isDefault: boolean;
  isCurrent: boolean;
}

export interface StorageSizeStats {
  totalBytes: number;
  dbBytes: number;
  imagesBytes: number;
  backupsBytes: number;
}

export interface StorageInfo {
  dataDir: string;
  defaultDataDir: string;
  isDefault: boolean;
  stats?: StorageSizeStats;
  recentDirs: StorageRecentItem[];
}

export interface StorageChangeResult {
  ok: boolean;
  mode: 'migrate' | 'open' | 'create';
  previousDir: string;
  dataDir: string;
  storage: StorageInfo;
}

export interface DesktopBridge {
  isElectron: boolean;
  platform: string;
  getServerInfo: () => Promise<{ port: number; origin: string; dataDir: string }>;
  openMdDialog: () => Promise<OpenMdResult | null>;
  selectImagesDialog: () => Promise<ImageUploadResult[]>;
  saveMarkdownExport: (payload: {
    defaultName: string;
    markdown: string;
    imageNames: string[];
  }) => Promise<{ ok?: boolean; canceled?: boolean; filePath?: string }>;
  saveHtmlExport: (payload: {
    defaultName: string;
    htmlBody: string;
    title: string;
    imageSize?: ImageSizePreset;
    createdAt?: string;
    updatedAt?: string;
  }) => Promise<{ ok?: boolean; canceled?: boolean; filePath?: string }>;
  exportPdf: (payload: {
    defaultName: string;
    htmlBody: string;
    title: string;
    imageSize?: ImageSizePreset;
    createdAt?: string;
    updatedAt?: string;
  }) => Promise<{ ok?: boolean; canceled?: boolean; filePath?: string }>;
  openExternalUrl: (url: string) => Promise<{ ok: boolean }>;
  openPopOutWindow?: (payload: {
    noteId?: string;
    drawingId?: string;
    title?: string;
    x?: number;
    y?: number;
  }) => Promise<{ ok: boolean; id?: number }>;
  onDockEvent?: (
    channel: 'tab:dock-preview' | 'tab:dock-back',
    cb: (data: any) => void
  ) => () => void;
  onSyncUpdated?: (cb: (summary: any) => void) => () => void;
  hideScratchpad?: () => Promise<{ ok: boolean }>;
  toggleScratchpadMaximize?: () => Promise<{ ok: boolean; maximized?: boolean }>;
  setScratchpadPinned?: (pinned: boolean) => Promise<{ ok: boolean; pinned: boolean }>;
  getScratchpadShortcut?: () => Promise<{
    shortcut: string;
    label: string;
    registered: boolean;
    presets: { id: string; label: string }[];
  }>;
  setScratchpadShortcut?: (shortcut: string) => Promise<{
    ok: boolean;
    error?: string;
    shortcut?: string;
    label?: string;
    registered?: boolean;
  }>;
  openNoteInMain?: (noteId: string) => Promise<{ ok: boolean }>;
  showMainWindow?: () => Promise<{ ok: boolean }>;
  onScratchpadShown?: (cb: () => void) => () => void;
  onScratchpadPromoted?: (cb: (noteId: string) => void) => () => void;
  dockPopOutWindow?: (payload: {
    noteId?: string;
    drawingId?: string;
    title?: string;
  }) => Promise<{ ok: boolean }>;
  showDataFolder: () => Promise<{ ok: boolean }>;
  openFolder?: (dirPath: string) => Promise<{ ok: boolean; error?: string }>;
  trashDirectory?: (dirPath: string) => Promise<{ ok: boolean; error?: string }>;
  pickDirectoryDialog?: (opts?: { title?: string; defaultPath?: string }) => Promise<{
    canceled: boolean;
    dirPath?: string;
  }>;
  getDroppedFilePath: (file: File) => string;
  onMenuAction?: (channel: 'menu:undo' | 'menu:redo' | 'menu:open-settings', cb: () => void) => () => void;
  nativeUndo?: () => Promise<void>;
  nativeRedo?: () => Promise<void>;
  onFullscreenChange?: (cb: (isFullscreen: boolean) => void) => () => void;
}

declare global {
  interface Window {
    desktopBridge?: DesktopBridge;
  }
}
