import type {
  AppSettings,
  BlogCategory,
  BlogConfig,
  BlogPost,
  BrushElement,
  BoardMode,
  DrawingRecord,
  Folder,
  ImageUploadResult,
  Note,
  NoteSummary,
  OpenMdResult,
  ScratchpadState,
  StorageChangeResult,
  StorageInfo,
  SyncConfig,
  SyncStatus,
} from '../types';

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options?.headers || {}),
    },
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    throw new Error(json?.error || `请求失败 (${res.status})`);
  }
  return json as T;
}

export const api = {
  health: () => request<{ ok: boolean; port: number; dataDir: string }>('/api/health'),

  // Storage / Vault management
  getStorage: () => request<StorageInfo>('/api/storage'),
  migrateStorage: (targetDir: string) =>
    request<StorageChangeResult>('/api/storage/migrate', {
      method: 'POST',
      body: JSON.stringify({ targetDir }),
    }),
  switchStorage: (targetDir: string) =>
    request<StorageChangeResult>('/api/storage/switch', {
      method: 'POST',
      body: JSON.stringify({ targetDir }),
    }),
  removeRecentStorage: (targetDir: string) =>
    request<{ ok: boolean; storage: StorageInfo }>('/api/storage/remove-recent', {
      method: 'POST',
      body: JSON.stringify({ targetDir }),
    }),

  // Cloud Sync (built-in)
  getSyncStatus: () => request<SyncStatus>('/api/sync/status'),
  getSyncConfig: () => request<SyncConfig>('/api/sync/config'),
  saveSyncConfig: (partial: Partial<SyncConfig>) =>
    request<{ config: SyncConfig; status: SyncStatus }>('/api/sync/config', {
      method: 'PUT',
      body: JSON.stringify(partial),
    }),
  testSyncConnection: (payload: { serverUrl: string; token: string }) =>
    request<{ ok: boolean; serverFileCount: number; latencyMs?: number }>('/api/sync/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  runSyncNow: () =>
    request<SyncStatus>('/api/sync/run', { method: 'POST' }),

  // WordPress Blog Mode
  getBlogConfig: () => request<BlogConfig>('/api/blog/config'),
  saveBlogConfig: (partial: { siteUrl?: string; siteName?: string; username?: string; appPassword?: string }) =>
    request<BlogConfig>('/api/blog/config', {
      method: 'PUT',
      body: JSON.stringify(partial),
    }),
  testBlogConnection: (payload: { siteUrl?: string; username?: string; appPassword?: string }) =>
    request<{ ok: boolean; siteName: string; user: string; latencyMs: number }>('/api/blog/test', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  listBlogCategories: () => request<BlogCategory[]>('/api/blog/categories'),
  listBlogPosts: (params?: { type?: 'post' | 'shuoshuo'; status?: string; q?: string }) => {
    const sp = new URLSearchParams();
    if (params?.type) sp.set('type', params.type);
    if (params?.status) sp.set('status', params.status);
    if (params?.q) sp.set('q', params.q);
    const qs = sp.toString();
    return request<BlogPost[]>(`/api/blog/posts${qs ? `?${qs}` : ''}`);
  },
  getBlogPost: (postId: number, type: 'post' | 'shuoshuo' = 'post') =>
    request<BlogPost>(`/api/blog/posts/${postId}?type=${type}`),
  saveBlogPost: (payload: {
    id?: number;
    type?: 'post' | 'shuoshuo';
    title?: string;
    content: string;
    status: 'publish' | 'draft';
    categories?: number[];
    excerpt?: string;
  }) =>
    request<BlogPost>('/api/blog/posts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  deleteBlogPost: (postId: number, type: 'post' | 'shuoshuo' = 'post') =>
    request<{ ok: boolean }>(`/api/blog/posts/${postId}?type=${type}`, { method: 'DELETE' }),
  uploadBlogMedia: (dataUrl: string, fileName = 'image.png') =>
    request<{ id: number; url: string }>('/api/blog/media', {
      method: 'POST',
      body: JSON.stringify({ data: dataUrl, fileName }),
    }),

  // Settings
  getSettings: () => request<AppSettings>('/api/settings'),
  saveSettings: (partial: Partial<AppSettings>) =>
    request<AppSettings>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(partial),
    }),

  // Folders
  listFolders: () => request<Folder[]>('/api/folders'),
  createFolder: (payload: { name: string; parent_id?: string }) =>
    request<Folder>('/api/folders', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateFolder: (folderId: string, payload: { name?: string; parent_id?: string }) =>
    request<Folder>(`/api/folders/${encodeURIComponent(folderId)}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),
  deleteFolder: (folderId: string) =>
    request<{ ok: boolean; parent_id: string; movedFolders: number; movedNotes: number }>(
      `/api/folders/${encodeURIComponent(folderId)}`,
      { method: 'DELETE' }
    ),
  reorderFolders: (parentId: string, orderedFolderIds: string[]) =>
    request<{ ok: boolean; count: number }>('/api/folders/reorder', {
      method: 'POST',
      body: JSON.stringify({ parent_id: parentId, ordered_folder_ids: orderedFolderIds }),
    }),

  // Notes
  listNotes: (params?: { q?: string; important?: boolean; trash?: boolean }) => {
    const sp = new URLSearchParams();
    if (params?.q) sp.set('q', params.q);
    if (params?.important) sp.set('important', '1');
    if (params?.trash) sp.set('trash', '1');
    const qs = sp.toString();
    return request<NoteSummary[]>(`/api/notes${qs ? `?${qs}` : ''}`);
  },
  getNote: (noteId: string) => request<Note>(`/api/notes/${encodeURIComponent(noteId)}`),
  createNote: (payload: Partial<Note>) =>
    request<Note>('/api/notes', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  saveNote: (noteId: string, payload: Partial<Note>) =>
    request<Note>(`/api/notes/${encodeURIComponent(noteId)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  reorderNotes: (folderId: string, orderedNoteIds: string[]) =>
    request<{ ok: boolean; count: number }>('/api/notes/reorder', {
      method: 'POST',
      body: JSON.stringify({ folder_id: folderId, ordered_note_ids: orderedNoteIds }),
    }),
  deleteNote: (noteId: string, permanent = false) =>
    request<{ ok: boolean; permanent: boolean }>(
      `/api/notes/${encodeURIComponent(noteId)}${permanent ? '?permanent=1' : ''}`,
      { method: 'DELETE' }
    ),
  emptyTrash: () =>
    request<{ ok: boolean; deleted: number }>('/api/notes/trash', { method: 'DELETE' }),
  restoreNote: (noteId: string) =>
    request<Note>(`/api/notes/${encodeURIComponent(noteId)}/restore`, { method: 'POST' }),

  // Images
  uploadImageDataUrl: (dataUrl: string, fileName = 'image.png', ownerId = '') =>
    request<ImageUploadResult>('/api/images', {
      method: 'POST',
      body: JSON.stringify({ data: dataUrl, fileName, ownerId }),
    }),

  uploadImageFile: async (file: File, ownerId = ''): Promise<ImageUploadResult> => {
    const dataUrl = await fileToDataUrl(file);
    return api.uploadImageDataUrl(dataUrl, file.name || 'image.png', ownerId);
  },

  // Drawings
  getDrawing: (drawingId: string) =>
    request<DrawingRecord>(`/api/drawings/${encodeURIComponent(drawingId)}`),
  saveDrawing: (payload: {
    drawing_id?: string;
    note_id?: string;
    png_base64: string;
    existing_png_file_name?: string;
    base_image_file_name?: string;
    board_mode: BoardMode;
    canvas_width: number;
    canvas_height: number;
    elements: BrushElement[];
  }) =>
    request<{
      drawing_id: string;
      png_file_name: string;
      base_image_file_name: string;
      url: string;
      version: number;
    }>('/api/drawings', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // External Markdown files
  openMdPath: (filePath: string) =>
    request<OpenMdResult>('/api/md/open', {
      method: 'POST',
      body: JSON.stringify({ filePath }),
    }),
  saveMdPath: (filePath: string, content: string) =>
    request<{ ok: boolean; filePath: string; savedAt: string }>('/api/md/save', {
      method: 'POST',
      body: JSON.stringify({ filePath, content }),
    }),
  importMdAsset: (baseDir: string, relPath: string, ownerId = 'md_import', fallbackSearch = false) =>
    request<ImageUploadResult>('/api/md/import-asset', {
      method: 'POST',
      body: JSON.stringify({ baseDir, relPath, ownerId, fallbackSearch }),
    }),

  // Scratchpad (Quick Floating Notes)
  getScratchpad: () => request<ScratchpadState>('/api/scratchpad'),
  saveScratchpad: (payload: Partial<ScratchpadState>) =>
    request<ScratchpadState>('/api/scratchpad', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  promoteScratchpad: (payload: { content: string; title?: string }) =>
    request<Note>('/api/scratchpad/promote', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Export assets helper (browser fallback)
  fetchNoteAssets: (fileNames: string[]) =>
    request<{ assets: Record<string, { mime: string; base64: string }> }>(
      '/api/export/note-assets',
      {
        method: 'POST',
        body: JSON.stringify({ fileNames }),
      }
    ),
};

export function fileToDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

export function extractImageNames(html: string): string[] {
  const found = new Set<string>();
  const r1 = /data-note-img=["']([a-zA-Z0-9._-]+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = r1.exec(html)) !== null) found.add(m[1]);
  const r2 = /\/note-img\/([a-zA-Z0-9._-]+)/gi;
  while ((m = r2.exec(html)) !== null) found.add(m[1]);
  return Array.from(found);
}

export function buildNoteBrowserUrl(noteId: string): string {
  return `${window.location.origin}/#/notes/${encodeURIComponent(noteId)}`;
}
