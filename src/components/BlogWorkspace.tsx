import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Image from '@tiptap/extension-image';
import { TextStyle, Color } from '@tiptap/extension-text-style';
import { Table, TableRow, TableCell, TableHeader } from '@tiptap/extension-table';
import { TaskList, TaskItem } from '@tiptap/extension-list';
import Placeholder from '@tiptap/extension-placeholder';
import {
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  ExternalLink,
  Folder,
  FolderOpen,
  Globe,
  ImagePlus,
  Loader2,
  MessageSquare,
  MessageSquarePlus,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Send,
  Settings,
  Trash2,
  X,
} from 'lucide-react';
import type { BlogCategory, BlogConfig, BlogPost, StorageInfo } from '../types';
import { api, fileToDataUrl } from '../services/api';
import { modCombo } from '../utils/platform';
import {
  ListTabIndent,
  PreserveEmptyTaskItemOnEnter,
  ResetMarksOnEnter,
  SmartHighlight,
} from '../editor/extensions';
import { EditorToolbar } from './EditorToolbar';
import { TableControls } from './TableControls';

interface Props {
  sidebarWidth: number;
  blogConfig: BlogConfig;
  storageInfo: StorageInfo | null;
  lastHighlightColor: string;
  lastTextColor: string;
  onHighlightColorChange: (color: string) => void;
  onTextColorChange: (color: string) => void;
  onSwitchToVault: (dirPath?: string) => void;
  onCreateVault: (name: string) => Promise<void> | void;
  onOpenSettings: (tab?: 'appearance' | 'storage' | 'sync' | 'blog') => void;
  onToast: (msg: string) => void;
}

function baseName(p: string): string {
  const s = String(p || '').replace(/[\\/]+$/, '');
  const parts = s.split(/[\\/]/);
  return parts[parts.length - 1] || s || '笔记库';
}

function formatShortDate(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function formatFeedDate(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function htmlToPlainLines(html: string): string {
  return String(html || '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>\s*<p[^>]*>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#039;|&#39;|&apos;/g, "'")
    .trim();
}

function plainToHtml(text: string): string {
  const escaped = text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const paras = escaped.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  if (paras.length === 0) return '';
  return paras.map((p) => `<p>${p.replace(/\n/g, '<br>')}</p>`).join('\n');
}

function sanitizeBlogHtml(rawHtml: string): string {
  if (!rawHtml) return '';
  const doc = new DOMParser().parseFromString(rawHtml, 'text/html');
  doc
    .querySelectorAll('script, style, iframe, object, embed, form, input, button, textarea, select, base, meta, link')
    .forEach((el) => el.remove());
  doc.body.querySelectorAll('*').forEach((el) => {
    for (const attr of Array.from(el.attributes)) {
      const name = attr.name.toLowerCase();
      const val = attr.value.trim();
      if (name.startsWith('on') || name === 'srcdoc') {
        el.removeAttribute(attr.name);
        continue;
      }
      if ((name === 'href' || name === 'src' || name === 'xlink:href') && /^(javascript|vbscript|data:text\/html)/i.test(val.replace(/\s+/g, ''))) {
        el.removeAttribute(attr.name);
      }
    }
  });
  return doc.body.innerHTML;
}

// Module-level session cache so switching Notebook <-> Blog is instant (zero repeated re-fetching)
const blogMemoryCache: {
  siteUrl: string;
  posts: BlogPost[];
  shuoshuos: BlogPost[];
  categories: BlogCategory[];
  loaded: boolean;
} = {
  siteUrl: '',
  posts: [],
  shuoshuos: [],
  categories: [],
  loaded: false,
};

type ActiveView =
  | { kind: 'welcome' }
  | { kind: 'post'; id: number | 'new' }
  | { kind: 'shuoshuo' };

export const BlogWorkspace: React.FC<Props> = ({
  sidebarWidth,
  blogConfig,
  storageInfo,
  lastHighlightColor,
  lastTextColor,
  onHighlightColorChange,
  onTextColorChange,
  onSwitchToVault,
  onCreateVault,
  onOpenSettings,
  onToast,
}) => {
  const cacheValid = blogMemoryCache.loaded && blogMemoryCache.siteUrl === blogConfig.siteUrl;
  const [posts, setPosts] = useState<BlogPost[]>(() => (cacheValid ? blogMemoryCache.posts : []));
  const [shuoshuos, setShuoshuos] = useState<BlogPost[]>(() => (cacheValid ? blogMemoryCache.shuoshuos : []));
  const [categories, setCategories] = useState<BlogCategory[]>(() => (cacheValid ? blogMemoryCache.categories : []));
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filterStatus, setFilterStatus] = useState<'any' | 'publish' | 'draft'>('any');
  const [query, setQuery] = useState('');
  const [activeView, setActiveView] = useState<ActiveView>({ kind: 'welcome' });

  const [expandedCats, setExpandedCats] = useState<Set<string>>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('sapphire_blog_expanded_cats') || '[]');
      if (Array.isArray(saved)) return new Set(saved.map(String));
    } catch {
      // ignore
    }
    return new Set();
  });

  // Post editor state
  const [title, setTitle] = useState('');
  const [selectedCats, setSelectedCats] = useState<number[]>([]);
  const [status, setStatus] = useState<'draft' | 'publish'>('draft');
  const [postLink, setPostLink] = useState('');
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<
    | { kind: 'post'; id: number; title: string }
    | { kind: 'shuoshuo'; item: BlogPost }
    | null
  >(null);

  // Shuoshuo X-style composer state
  const [ssEditId, setSsEditId] = useState<number | null>(null);
  const [ssText, setSsText] = useState('');
  const [ssImages, setSsImages] = useState<{ url: string; name: string }[]>([]);
  const [ssUploading, setSsUploading] = useState(false);
  const [ssSaving, setSsSaving] = useState(false);
  const ssFileInputRef = useRef<HTMLInputElement | null>(null);
  const ssTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Bottom-left Obsidian-style switcher state
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const [newVaultOpen, setNewVaultOpen] = useState(false);
  const [newVaultName, setNewVaultName] = useState('');
  const switcherRef = useRef<HTMLDivElement | null>(null);
  const switcherBtnRef = useRef<HTMLButtonElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const editorScrollRef = useRef<HTMLDivElement | null>(null);
  const loadingContentRef = useRef(false);

  const persistExpanded = (next: Set<string>) => {
    setExpandedCats(next);
    try {
      localStorage.setItem('sapphire_blog_expanded_cats', JSON.stringify(Array.from(next)));
    } catch {
      // ignore
    }
  };

  const toggleCatFolder = (key: string) => {
    const next = new Set(expandedCats);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    persistExpanded(next);
  };

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: { levels: [2, 3, 4] },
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
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
      TaskList,
      TaskItem.configure({ nested: true }),
      Image.configure({ inline: false }),
      Placeholder.configure({ placeholder: '在这里写博客正文，粘贴图片会自动上传到 WordPress 媒体库…' }),
    ],
    content: '',
    shouldRerenderOnTransaction: true,
    onUpdate: () => {
      if (!loadingContentRef.current) setDirty(true);
    },
    editorProps: {
      attributes: { class: 'ink-prose blog-prosemirror' },
      handlePaste: (_view, event) => {
        const items = event.clipboardData?.items;
        if (!items) return false;
        const imgFiles: File[] = [];
        for (const item of Array.from(items)) {
          if (item.type.startsWith('image/')) {
            const f = item.getAsFile();
            if (f) imgFiles.push(f);
          }
        }
        if (imgFiles.length === 0) return false;
        event.preventDefault();
        void uploadAndInsertImages(imgFiles);
        return true;
      },
    },
  });

  const uploadAndInsertImages = useCallback(
    async (files: File[]) => {
      if (!editor) return;
      for (const f of files) {
        try {
          onToast('正在上传图片到博客…');
          const dataUrl = await fileToDataUrl(f);
          const up = await api.uploadBlogMedia(dataUrl, f.name || 'image.png');
          editor.chain().focus().setImage({ src: up.url, alt: f.name || '' }).run();
          setDirty(true);
          onToast('图片已上传并插入');
        } catch (err: any) {
          onToast(`图片上传失败：${err?.message || '未知错误'}`);
        }
      }
    },
    [editor, onToast]
  );

  const loadAll = useCallback(async (force = false) => {
    if (!force && blogMemoryCache.loaded && blogMemoryCache.siteUrl === blogConfig.siteUrl) {
      setPosts(blogMemoryCache.posts);
      setShuoshuos(blogMemoryCache.shuoshuos);
      setCategories(blogMemoryCache.categories);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [pList, sList, cList] = await Promise.all([
        api.listBlogPosts({ type: 'post', status: 'any' }),
        api.listBlogPosts({ type: 'shuoshuo', status: 'any' }).catch(() => [] as BlogPost[]),
        api.listBlogCategories().catch(() => [] as BlogCategory[]),
      ]);
      blogMemoryCache.siteUrl = blogConfig.siteUrl;
      blogMemoryCache.posts = pList;
      blogMemoryCache.shuoshuos = sList;
      blogMemoryCache.categories = cList;
      blogMemoryCache.loaded = true;
      setPosts(pList);
      setShuoshuos(sList);
      setCategories(cList);
    } catch (err: any) {
      setError(err?.message || '拉取博客内容失败');
    } finally {
      setLoading(false);
    }
  }, [blogConfig.siteUrl]);

  useEffect(() => {
    void loadAll(false);
  }, [loadAll]);

  useEffect(() => {
    if (!switcherOpen) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (switcherRef.current?.contains(t) || switcherBtnRef.current?.contains(t)) return;
      setSwitcherOpen(false);
      setNewVaultOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setSwitcherOpen(false);
        setNewVaultOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [switcherOpen]);

  const hasUnsavedChanges = useCallback(() => {
    if (activeView.kind === 'post' && dirty) return true;
    if (activeView.kind === 'shuoshuo' && (ssText.trim().length > 0 || ssImages.length > 0 || ssEditId !== null)) {
      return true;
    }
    return false;
  }, [activeView.kind, dirty, ssEditId, ssImages.length, ssText]);

  const confirmDiscardIfDirty = useCallback(
    (actionDesc = '切换页面') => {
      if (!hasUnsavedChanges()) return true;
      return window.confirm(`当前有尚未保存到博客的修改，确定放弃并${actionDesc}吗？`);
    },
    [hasUnsavedChanges]
  );

  useEffect(() => {
    if (!hasUnsavedChanges()) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [hasUnsavedChanges]);

  const openPost = useCallback(
    (p: BlogPost) => {
      if (activeView.kind === 'post' && activeView.id === p.id) return;
      if (!confirmDiscardIfDirty('打开其他文章')) return;
      setActiveView({ kind: 'post', id: p.id });
      setTitle(p.title);
      setStatus(p.status === 'publish' ? 'publish' : 'draft');
      setSelectedCats(p.categories || []);
      setPostLink(p.link || '');
      loadingContentRef.current = true;
      editor?.commands.setContent(p.content || '');
      loadingContentRef.current = false;
      setDirty(false);
    },
    [activeView, confirmDiscardIfDirty, editor]
  );

  const startNewPost = useCallback(() => {
    if (!confirmDiscardIfDirty('新建文章')) return;
    setActiveView({ kind: 'post', id: 'new' });
    setTitle('');
    setStatus('draft');
    setSelectedCats([]);
    setPostLink('');
    loadingContentRef.current = true;
    editor?.commands.setContent('');
    loadingContentRef.current = false;
    setDirty(false);
  }, [confirmDiscardIfDirty, editor]);

  const openShuoshuoFeed = useCallback(
    (editTarget?: BlogPost) => {
      if (activeView.kind === 'post' && !confirmDiscardIfDirty('切换到说说')) return;
      setActiveView({ kind: 'shuoshuo' });
      if (editTarget) {
        setSsEditId(editTarget.id);
        const imgs: { url: string; name: string }[] = [];
        const imgRe = /<img[^>]+src=["']([^"']+)["'][^>]*>/gi;
        let m: RegExpExecArray | null;
        while ((m = imgRe.exec(editTarget.content || '')) !== null) {
          imgs.push({ url: m[1], name: 'image' });
        }
        setSsImages(imgs);
        setSsText(htmlToPlainLines(editTarget.content || ''));
      } else {
        setSsEditId(null);
        setSsText('');
        setSsImages([]);
      }
      window.setTimeout(() => ssTextareaRef.current?.focus(), 60);
    },
    [activeView.kind, confirmDiscardIfDirty]
  );

  const handleSavePost = useCallback(
    async (targetStatus?: 'draft' | 'publish') => {
      if (!editor || activeView.kind !== 'post') return;
      const finalTitle = title.trim() || '未命名文章';
      const finalStatus = targetStatus ?? status;
      setSaving(true);
      try {
        const html = editor.getHTML();
        const saved = await api.saveBlogPost({
          id: activeView.id !== 'new' ? activeView.id : undefined,
          type: 'post',
          title: finalTitle,
          content: html,
          status: finalStatus,
          categories: selectedCats,
        });
        setActiveView({ kind: 'post', id: saved.id });
        setTitle(saved.title);
        setStatus(saved.status === 'publish' ? 'publish' : 'draft');
        setPostLink(saved.link || '');
        setDirty(false);
        const nowStr = new Date().toLocaleTimeString('zh-CN', { hour12: false });
        setSavedNotice(
          finalStatus === 'publish'
            ? `已更新发布 ${nowStr}`
            : `草稿已保存 ${nowStr}`
        );
        window.setTimeout(() => setSavedNotice(null), 5000);
        setPosts((prev) => {
          const exists = prev.some((p) => p.id === saved.id);
          const next = exists ? prev.map((p) => (p.id === saved.id ? saved : p)) : [saved, ...prev];
          if (blogMemoryCache.siteUrl === blogConfig.siteUrl) blogMemoryCache.posts = next;
          return next;
        });
        onToast(
          finalStatus === 'publish'
            ? activeView.id === 'new'
              ? '已发布到博客'
              : '已更新博客文章'
            : '已保存为博客草稿'
        );
      } catch (err: any) {
        onToast(`保存失败：${err?.message || '未知错误'}`);
      } finally {
        setSaving(false);
      }
    },
    [activeView, blogConfig.siteUrl, editor, onToast, selectedCats, status, title]
  );

  // Cmd+S / Ctrl+S quick save in blog post editor
  useEffect(() => {
    if (activeView.kind !== 'post') return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (!saving && (dirty || activeView.id === 'new')) {
          void handleSavePost(activeView.id === 'new' ? 'draft' : status);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeView, dirty, handleSavePost, saving, status]);

  const requestDeletePost = useCallback(() => {
    if (activeView.kind !== 'post' || activeView.id === 'new') return;
    setConfirmDelete({ kind: 'post', id: activeView.id, title: title || '此文章' });
  }, [activeView, title]);

  const executeConfirmedDelete = useCallback(async () => {
    if (!confirmDelete) return;
    const target = confirmDelete;
    setConfirmDelete(null);
    if (target.kind === 'post') {
      try {
        await api.deleteBlogPost(target.id, 'post');
        setPosts((prev) => {
          const next = prev.filter((p) => p.id !== target.id);
          if (blogMemoryCache.siteUrl === blogConfig.siteUrl) blogMemoryCache.posts = next;
          return next;
        });
        setActiveView({ kind: 'welcome' });
        setTitle('');
        setPostLink('');
        loadingContentRef.current = true;
        editor?.commands.setContent('');
        loadingContentRef.current = false;
        setDirty(false);
        onToast('已移入 WordPress 回收站');
      } catch (err: any) {
        onToast(`删除失败：${err?.message || '未知错误'}`);
      }
      return;
    }
    try {
      await api.deleteBlogPost(target.item.id, 'shuoshuo');
      setShuoshuos((prev) => {
        const next = prev.filter((x) => x.id !== target.item.id);
        if (blogMemoryCache.siteUrl === blogConfig.siteUrl) blogMemoryCache.shuoshuos = next;
        return next;
      });
      if (ssEditId === target.item.id) {
        setSsEditId(null);
        setSsText('');
        setSsImages([]);
      }
      onToast('说说已移入回收站');
    } catch (err: any) {
      onToast(`删除失败：${err?.message || '未知错误'}`);
    }
  }, [blogConfig.siteUrl, confirmDelete, editor, onToast, ssEditId]);

  const handleUploadSsImages = async (files: File[]) => {
    setSsUploading(true);
    try {
      for (const f of files) {
        const dataUrl = await fileToDataUrl(f);
        const up = await api.uploadBlogMedia(dataUrl, f.name || 'shuoshuo.png');
        setSsImages((prev) => [...prev, { url: up.url, name: f.name || 'image' }]);
      }
    } catch (err: any) {
      onToast(`配图上传失败：${err?.message || '未知错误'}`);
    } finally {
      setSsUploading(false);
    }
  };

  const handlePublishShuoshuo = async (ssStatus: 'publish' | 'draft' = 'publish') => {
    const trimmed = ssText.trim();
    if (!trimmed && ssImages.length === 0) {
      onToast('说点什么再发吧');
      return;
    }
    setSsSaving(true);
    try {
      let html = plainToHtml(trimmed);
      for (const img of ssImages) {
        html += `\n<p><img src="${img.url}" alt="" /></p>`;
      }
      const notesCat = categories.find((c) => c.name.toLowerCase() === 'notes');
      const saved = await api.saveBlogPost({
        id: ssEditId ?? undefined,
        type: 'shuoshuo',
        title: '',
        content: html.trim(),
        status: ssStatus,
        categories: notesCat ? [notesCat.id] : undefined,
      });
      setShuoshuos((prev) => {
        const exists = prev.some((x) => x.id === saved.id);
        const next = exists ? prev.map((x) => (x.id === saved.id ? saved : x)) : [saved, ...prev];
        if (blogMemoryCache.siteUrl === blogConfig.siteUrl) blogMemoryCache.shuoshuos = next;
        return next;
      });
      setSsEditId(null);
      setSsText('');
      setSsImages([]);
      onToast(ssEditId ? '说说已更新' : ssStatus === 'publish' ? '说说已发布' : '说说已存为草稿');
    } catch (err: any) {
      onToast(`发布说说失败：${err?.message || '未知错误'}`);
    } finally {
      setSsSaving(false);
    }
  };

  const handleDeleteShuoshuo = (item: BlogPost) => {
    setConfirmDelete({ kind: 'shuoshuo', item });
  };

  const filteredPosts = useMemo(() => {
    const q = query.trim().toLowerCase();
    return posts.filter((p) => {
      if (filterStatus === 'publish' && p.status !== 'publish') return false;
      if (filterStatus === 'draft' && p.status !== 'draft') return false;
      if (q && !p.title.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [filterStatus, posts, query]);

  const filteredShuoshuos = useMemo(() => {
    const q = query.trim().toLowerCase();
    return shuoshuos.filter((s) => {
      if (filterStatus === 'publish' && s.status !== 'publish') return false;
      if (filterStatus === 'draft' && s.status !== 'draft') return false;
      if (q && !(s.preview || '').toLowerCase().includes(q) && !s.title.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [filterStatus, shuoshuos, query]);

  const catMap = useMemo(() => {
    const m = new Map<number, string>();
    for (const c of categories) m.set(c.id, c.name);
    return m;
  }, [categories]);

  const categoryGroups = useMemo(() => {
    const groups: { key: string; name: string; isDraft?: boolean; posts: BlogPost[] }[] = [];
    const byKey = new Map<string, BlogPost[]>();
    for (const p of filteredPosts) {
      if (p.status === 'draft' && filterStatus === 'any') {
        const k = '__drafts__';
        if (!byKey.has(k)) byKey.set(k, []);
        byKey.get(k)!.push(p);
        continue;
      }
      const catId = p.categories && p.categories.length > 0 ? p.categories[0] : null;
      const k = catId !== null && catMap.has(catId) ? `cat:${catId}` : '__uncat__';
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k)!.push(p);
    }
    if (byKey.has('__drafts__')) {
      groups.push({ key: '__drafts__', name: '草稿箱', isDraft: true, posts: byKey.get('__drafts__')! });
    }
    for (const c of categories) {
      const k = `cat:${c.id}`;
      const list = byKey.get(k);
      if (list && list.length > 0) {
        groups.push({ key: k, name: c.name, posts: list });
      }
    }
    if (byKey.has('__uncat__')) {
      groups.push({ key: '__uncat__', name: '未分类', posts: byKey.get('__uncat__')! });
    }
    return groups;
  }, [catMap, categories, filterStatus, filteredPosts]);

  const allExpanded =
    categoryGroups.length > 0 && categoryGroups.every((g) => expandedCats.has(g.key));

  const toggleAllCats = () => {
    if (allExpanded) persistExpanded(new Set());
    else persistExpanded(new Set(categoryGroups.map((g) => g.key)));
  };

  const toggleCat = (id: number) => {
    setSelectedCats((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
    setDirty(true);
  };

  const recentVaults = storageInfo?.recentDirs || [];

  return (
    <div className="app-shell wc-expanded">
      <aside className="sidebar blog-sidebar" style={{ width: sidebarWidth }}>
        <div className="sidebar-top-row blog-top-row">
          <div className="blog-sidebar-title">
            <Globe size={14} className="blog-title-ico" />
            <span>{blogConfig.siteName || '我的博客'}</span>
          </div>
        </div>

        <div className="blog-action-strip">
          <button
            type="button"
            className="blog-icon-btn"
            title="发说说（X 式短动态）"
            onClick={() => openShuoshuoFeed()}
          >
            <MessageSquarePlus size={14} />
          </button>
          <button
            type="button"
            className="blog-icon-btn"
            title="新建文章"
            onClick={startNewPost}
          >
            <Plus size={15} />
          </button>
          <button
            type="button"
            className="blog-icon-btn"
            title="刷新博客列表"
            disabled={loading}
            onClick={() => void loadAll(true)}
          >
            <RefreshCw size={14} className={loading ? 'spin' : ''} />
          </button>
          <button
            type="button"
            className="blog-icon-btn"
            title={allExpanded ? '全部折叠' : '全部展开'}
            onClick={toggleAllCats}
          >
            {allExpanded ? <ChevronsDownUp size={14} /> : <ChevronsUpDown size={14} />}
          </button>
        </div>

        <div className="blog-filter-bar">
          <div className="blog-search-wrap">
            <Search size={13} />
            <input
              type="text"
              placeholder="搜索文章或说说…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <div className="blog-status-pills">
            {(['any', 'publish', 'draft'] as const).map((st) => {
              const count =
                st === 'any'
                  ? posts.length
                  : posts.filter((p) => (st === 'publish' ? p.status === 'publish' : p.status === 'draft')).length;
              return (
                <button
                  key={st}
                  type="button"
                  className={`blog-pill${filterStatus === st ? ' active' : ''}`}
                  onClick={() => setFilterStatus(st)}
                >
                  {st === 'any' ? `文章 ${count}` : st === 'publish' ? `已发 ${count}` : `草稿 ${count}`}
                </button>
              );
            })}
          </div>
        </div>

        <div className="sidebar-scroll blog-post-list">
          {error && (
            <div className="blog-empty-hint is-err">
              <div>{error}</div>
              <button type="button" className="btn-secondary" onClick={() => onOpenSettings('blog')}>
                检查博客配置
              </button>
            </div>
          )}
          {!error && loading && posts.length === 0 && shuoshuos.length === 0 && (
            <div className="blog-empty-hint">
              <Loader2 size={16} className="spin" />
              <span>正在拉取博客内容…</span>
            </div>
          )}

          {/* Dedicated X-style Shuoshuo entry */}
          {!error && (
            <button
              type="button"
              className={`blog-cat-head blog-ss-nav${activeView.kind === 'shuoshuo' ? ' is-ss-active' : ''}`}
              data-role="blog-shuoshuo-btn"
              onClick={() => openShuoshuoFeed()}
            >
              <span className="blog-cat-chev">
                <MessageSquare size={12} />
              </span>
              <span className="blog-cat-name">说说</span>
              <span className="blog-cat-count">{filteredShuoshuos.length}</span>
            </button>
          )}

          <div className="blog-tree-divider" />

          {!error && !loading && filteredPosts.length === 0 && (
            <div className="blog-empty-hint">暂无匹配文章</div>
          )}
          {query.trim() ? (
            filteredPosts.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`blog-post-row${activeView.kind === 'post' && activeView.id === p.id ? ' active' : ''}`}
                onClick={() => openPost(p)}
              >
                <div className="blog-post-row-title">{p.title || '无标题'}</div>
                <div className="blog-post-row-meta">
                  <span className={`blog-dot is-${p.status === 'publish' ? 'pub' : 'draft'}`} />
                  <span>{formatShortDate(p.date)}</span>
                  {p.categories?.[0] && catMap.get(p.categories[0]) && (
                    <span className="blog-cat-tag">{catMap.get(p.categories[0])}</span>
                  )}
                </div>
              </button>
            ))
          ) : (
            categoryGroups.map((g) => {
              const isOpen = expandedCats.has(g.key);
              return (
                <div key={g.key} className="blog-cat-group">
                  <button
                    type="button"
                    className={`blog-cat-head${isOpen ? ' is-open' : ''}`}
                    data-blog-cat={g.name}
                    onClick={() => toggleCatFolder(g.key)}
                  >
                    <span className="blog-cat-chev">
                      {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                    </span>
                    <span className={`blog-cat-ico${g.isDraft ? ' is-draft' : ''}`}>
                      {isOpen ? <FolderOpen size={13} /> : <Folder size={13} />}
                    </span>
                    <span className="blog-cat-name">{g.name}</span>
                    <span className="blog-cat-count">{g.posts.length}</span>
                  </button>
                  {isOpen && (
                    <div className="blog-cat-children">
                      {g.posts.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          className={`blog-post-row is-nested${activeView.kind === 'post' && activeView.id === p.id ? ' active' : ''}`}
                          title={p.title || '无标题'}
                          onClick={() => openPost(p)}
                        >
                          <div className="blog-post-row-title">{p.title || '无标题'}</div>
                          <div className="blog-post-row-meta">
                            <span className={`blog-dot is-${p.status === 'publish' ? 'pub' : 'draft'}`} />
                            <span>{formatShortDate(p.date)}</span>
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        <div className="sidebar-foot">
          <button
            ref={switcherBtnRef}
            type="button"
            className="vault-switcher-btn"
            data-role="vault-switcher-btn"
            onClick={() => setSwitcherOpen((v) => !v)}
          >
            <ChevronsUpDown size={13} className="vault-switcher-ico" />
            <span className="vault-switcher-name">{blogConfig.siteName || '我的博客'}</span>
          </button>
          <div className="sidebar-foot-actions">
            <button
              type="button"
              className="sb-foot-btn"
              title={`设置 (${modCombo(',')})`}
              onClick={() => onOpenSettings('blog')}
            >
              <Settings size={14} />
            </button>
          </div>

          {switcherOpen && (
            <div ref={switcherRef} className="vault-switcher-menu" data-role="vault-switcher-menu">
              {recentVaults.map((v) => (
                <button
                  key={v.path}
                  type="button"
                  className="vault-sw-item"
                  onClick={() => {
                    if (!confirmDiscardIfDirty('切换笔记本')) return;
                    setSwitcherOpen(false);
                    onSwitchToVault(v.path);
                  }}
                >
                  <span className="vault-sw-check" />
                  <span className="vault-sw-label" title={v.path}>{baseName(v.path)}</span>
                </button>
              ))}
              <button
                type="button"
                className="vault-sw-item is-active"
                onClick={() => setSwitcherOpen(false)}
              >
                <span className="vault-sw-check"><Check size={13} /></span>
                <Globe size={13} className="vault-sw-globe" />
                <span className="vault-sw-label">{blogConfig.siteName || '我的博客'}</span>
                <span className="vault-sw-tag">博客</span>
              </button>
              <div className="vault-sw-sep" />
              {newVaultOpen ? (
                <form
                  className="vault-sw-new-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const nm = newVaultName.trim();
                    if (!nm) return;
                    if (!confirmDiscardIfDirty('新建笔记本')) return;
                    setSwitcherOpen(false);
                    setNewVaultOpen(false);
                    setNewVaultName('');
                    void onCreateVault(nm);
                  }}
                >
                  <input
                    autoFocus
                    type="text"
                    className="text-input vault-sw-new-input"
                    placeholder="例如：学做菜"
                    value={newVaultName}
                    onChange={(e) => setNewVaultName(e.target.value)}
                  />
                  <button type="submit" className="btn-primary vault-sw-new-ok">创建</button>
                </form>
              ) : (
                <button
                  type="button"
                  className="vault-sw-item"
                  onClick={() => setNewVaultOpen(true)}
                >
                  <span className="vault-sw-check"><Plus size={13} /></span>
                  <span className="vault-sw-label">新建笔记本…</span>
                </button>
              )}
              <button
                type="button"
                className="vault-sw-item"
                onClick={() => {
                  setSwitcherOpen(false);
                  onOpenSettings('storage');
                }}
              >
                <span className="vault-sw-check" />
                <span className="vault-sw-label">管理储存库…</span>
              </button>
            </div>
          )}
        </div>
      </aside>

      <main className="main-area blog-main">
        {activeView.kind === 'welcome' && (
          <div className="blog-welcome">
            <Globe size={32} />
            <h2>{blogConfig.siteName || '我的博客'}</h2>
            <p>随时发一条 X 式短「说说」，或在左侧展开分类编辑、发布博客长文。</p>
            <div className="blog-welcome-btns">
              <button type="button" className="btn-primary" onClick={() => openShuoshuoFeed()}>
                <MessageSquarePlus size={14} />
                发说说
              </button>
              <button type="button" className="btn-secondary" onClick={startNewPost}>
                <Plus size={14} />
                写长文
              </button>
            </div>
          </div>
        )}

        {activeView.kind === 'shuoshuo' && (
          <div className="ss-shell">
            <div className="blog-pane-tabbar">
              <div className="blog-pane-tab">
                <MessageSquare size={12} className="blog-title-ico" />
                <span className="blog-pane-tab-title">说说 · {shuoshuos.length} 条动态</span>
              </div>
              <button
                type="button"
                className="blog-icon-btn"
                title="刷新说说"
                disabled={loading}
                onClick={() => void loadAll(true)}
              >
                <RefreshCw size={13} className={loading ? 'spin' : ''} />
              </button>
            </div>

            <div className="ss-scroll">
              <div className="ss-inner">
                <div className="ss-composer">
                  {ssEditId && (
                    <div className="ss-editing-bar">
                      <span>正在编辑说说 #{ssEditId}</span>
                      <button
                        type="button"
                        className="ss-cancel-edit"
                        onClick={() => {
                          setSsEditId(null);
                          setSsText('');
                          setSsImages([]);
                        }}
                      >
                        <X size={12} /> 取消
                      </button>
                    </div>
                  )}
                  <textarea
                    ref={ssTextareaRef}
                    className="ss-textarea"
                    rows={4}
                    placeholder="此刻在想什么？支持直接粘贴截图，⌘+Enter 立即发布…"
                    value={ssText}
                    onChange={(e) => setSsText(e.target.value)}
                    onKeyDown={(e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                        e.preventDefault();
                        void handlePublishShuoshuo('publish');
                      }
                    }}
                    onPaste={(e) => {
                      const items = e.clipboardData?.items;
                      if (!items) return;
                      const files: File[] = [];
                      for (const item of Array.from(items)) {
                        if (item.type.startsWith('image/')) {
                          const f = item.getAsFile();
                          if (f) files.push(f);
                        }
                      }
                      if (files.length > 0) {
                        e.preventDefault();
                        void handleUploadSsImages(files);
                      }
                    }}
                  />
                  {ssImages.length > 0 && (
                    <div className="ss-preview-imgs">
                      {ssImages.map((img, i) => (
                        <div key={`${img.url}-${i}`} className="ss-preview-thumb">
                          <img src={img.url} alt="" />
                          <button
                            type="button"
                            className="ss-preview-del"
                            onClick={() => setSsImages((prev) => prev.filter((_, idx) => idx !== i))}
                          >
                            <X size={11} />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="ss-composer-foot">
                    <div className="ss-composer-tools">
                      <button
                        type="button"
                        className="blog-icon-btn"
                        title="添加图片"
                        disabled={ssUploading}
                        onClick={() => ssFileInputRef.current?.click()}
                      >
                        {ssUploading ? <Loader2 size={14} className="spin" /> : <ImagePlus size={15} />}
                      </button>
                      <span className="ss-char-count">{ssText.length} 字</span>
                      <input
                        ref={ssFileInputRef}
                        type="file"
                        accept="image/*"
                        multiple
                        hidden
                        onChange={(e) => {
                          const files = e.target.files ? Array.from(e.target.files) : [];
                          if (files.length) void handleUploadSsImages(files);
                          e.target.value = '';
                        }}
                      />
                    </div>
                    <div className="ss-composer-btns">
                      <button
                        type="button"
                        className="blog-tb-pill"
                        disabled={ssSaving}
                        onClick={() => void handlePublishShuoshuo('draft')}
                      >
                        草稿
                      </button>
                      <button
                        type="button"
                        className="blog-tb-pill is-primary"
                        disabled={ssSaving || (!ssText.trim() && ssImages.length === 0)}
                        onClick={() => void handlePublishShuoshuo('publish')}
                      >
                        {ssSaving ? <Loader2 size={12} className="spin" /> : <Send size={12} />}
                        <span>{ssEditId ? '保存' : '发布'}</span>
                      </button>
                    </div>
                  </div>
                </div>

                <div className="ss-feed">
                  {filteredShuoshuos.map((item) => (
                    <article key={item.id} className="ss-card">
                      <div className="ss-card-head">
                        <span className="ss-card-meta">
                          <span className={`blog-dot is-${item.status === 'publish' ? 'pub' : 'draft'}`} />
                          <span>{formatFeedDate(item.date)}</span>
                          {item.status !== 'publish' && <span className="ss-draft-tag">草稿</span>}
                        </span>
                        <div className="ss-card-actions">
                          {item.link && window.desktopBridge?.openExternalUrl && (
                            <button
                              type="button"
                              className="blog-icon-btn"
                              title="在浏览器查看"
                              onClick={() => void window.desktopBridge!.openExternalUrl(item.link)}
                            >
                              <ExternalLink size={13} />
                            </button>
                          )}
                          <button
                            type="button"
                            className="blog-icon-btn"
                            title="编辑"
                            onClick={() => openShuoshuoFeed(item)}
                          >
                            <Pencil size={13} />
                          </button>
                          <button
                            type="button"
                            className="blog-icon-btn is-danger-ico"
                            title="移入回收站"
                            onClick={() => void handleDeleteShuoshuo(item)}
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                      {item.title && <div className="ss-card-title">{item.title}</div>}
                      <div
                        className="ss-card-body"
                        dangerouslySetInnerHTML={{ __html: sanitizeBlogHtml(item.content || '') }}
                      />
                    </article>
                  ))}
                  {filteredShuoshuos.length === 0 && (
                    <div className="blog-empty-hint">还没有说说，发第一条吧！</div>
                  )}
                </div>
              </div>
            </div>
          </div>
        )}

        {activeView.kind === 'post' && (
          <div className="blog-editor-shell">
            <div className="blog-pane-tabbar">
              <div className="blog-pane-tab">
                <Globe size={12} className="blog-title-ico" />
                <span className="blog-pane-tab-title">
                  {title.trim() || (activeView.id === 'new' ? '新建文章' : '无标题')}
                </span>
                {dirty && <span className="blog-pane-dirty-dot" title="有未同步修改" />}
              </div>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              multiple
              hidden
              onChange={(e) => {
                const files = e.target.files ? Array.from(e.target.files) : [];
                if (files.length) void uploadAndInsertImages(files);
                e.target.value = '';
              }}
            />
            <EditorToolbar
              editor={editor}
              lastHighlightColor={lastHighlightColor}
              lastTextColor={lastTextColor}
              onHighlightColorChange={onHighlightColorChange}
              onTextColorChange={onTextColorChange}
              onInsertImages={() => fileInputRef.current?.click()}
              onToast={onToast}
              headingLevels={[2, 3, 4]}
              hideBrush
              hideAi
              hideTimestamp
              insertImageLabel="插图"
              insertImageTitle={`上传图片到 WordPress 媒体库（也支持直接 ${modCombo('V')} 粘贴截图）`}
              rightSlot={
                <div className="blog-action-group">
                  {savedNotice && (
                    <span className="blog-saved-flash">
                      <Check size={12} />
                      {savedNotice}
                    </span>
                  )}
                  {postLink && window.desktopBridge?.openExternalUrl && (
                    <button
                      type="button"
                      className="blog-tb-ico"
                      title="在浏览器中查看线上文章"
                      onClick={() => void window.desktopBridge!.openExternalUrl(postLink)}
                    >
                      <ExternalLink size={14} />
                    </button>
                  )}
                  {activeView.id !== 'new' && (
                    <button
                      type="button"
                      className="blog-tb-ico is-danger"
                      title="移入 WordPress 回收站"
                      onClick={requestDeletePost}
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                  <button
                    type="button"
                    className="blog-tb-pill"
                    disabled={saving || (!dirty && status === 'draft' && activeView.id !== 'new')}
                    title={!dirty && status === 'draft' && activeView.id !== 'new' ? '草稿未修改' : '保存为草稿'}
                    onClick={() => void handleSavePost('draft')}
                  >
                    存稿
                  </button>
                  <button
                    type="button"
                    className={`blog-tb-pill${dirty || activeView.id === 'new' || status !== 'publish' ? ' is-primary' : ' is-synced'}`}
                    disabled={saving || (!dirty && status === 'publish' && activeView.id !== 'new')}
                    title={
                      !dirty && status === 'publish' && activeView.id !== 'new'
                        ? '当前内容已与线上一致，无须更新'
                        : status === 'publish' && activeView.id !== 'new'
                          ? '推送修改到线上文章'
                          : '发布为公开文章'
                    }
                    onClick={() => void handleSavePost('publish')}
                  >
                    {saving ? <Loader2 size={12} className="spin" /> : dirty || status !== 'publish' || activeView.id === 'new' ? <Send size={12} /> : <Check size={12} />}
                    <span>
                      {status === 'publish' && activeView.id !== 'new'
                        ? dirty
                          ? '更新'
                          : '已同步'
                        : '发布'}
                    </span>
                  </button>
                </div>
              }
            />

            <div
              ref={editorScrollRef}
              className="blog-editor-scroll"
              onMouseDown={(e) => {
                if (!editor || e.button !== 0) return;
                const scroller = e.currentTarget;
                const sRect = scroller.getBoundingClientRect();
                if (e.clientX >= sRect.left + scroller.clientWidth) return;
                const target = e.target as HTMLElement | null;
                if (!target) return;
                if (target.closest('.ProseMirror, .blog-title-input, .blog-cats-row, button, input, textarea')) return;
                e.preventDefault();
                editor.chain().focus('end').run();
              }}
            >
              <div className="blog-editor-inner">
                <input
                  type="text"
                  className="doc-title-input blog-title-input"
                  placeholder="文章标题"
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    setDirty(true);
                  }}
                />
                {categories.length > 0 && (
                  <div className="blog-cats-row">
                    {categories.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        className={`blog-cat-chip${selectedCats.includes(c.id) ? ' active' : ''}`}
                        onClick={() => toggleCat(c.id)}
                      >
                        {c.name}
                      </button>
                    ))}
                  </div>
                )}
                <EditorContent editor={editor} />
              </div>
            </div>

            <TableControls editor={editor} scrollContainerRef={editorScrollRef} />

            <div className="editor-footer">
              <div className="footer-left">
                <span className="footer-sync-pill is-ok">
                  <span className={`footer-sync-dot${status === 'publish' ? '' : ' is-draft-dot'}`} />
                  <span>{activeView.id === 'new' ? '新建文章' : status === 'publish' ? `已发布 · #${activeView.id}` : `草稿 · #${activeView.id}`}</span>
                </span>
              </div>
              <div className="footer-right">
                <span className="save-badge">{dirty ? '有未保存修改' : '与博客同步'}</span>
              </div>
            </div>
          </div>
        )}
      </main>

      {confirmDelete && (
        <div
          className="blog-confirm-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={() => setConfirmDelete(null)}
        >
          <div className="blog-confirm-card" onClick={(e) => e.stopPropagation()}>
            <div className="blog-confirm-title">确认移入回收站？</div>
            <div className="blog-confirm-desc">
              {confirmDelete.kind === 'post'
                ? `即将将文章「${confirmDelete.title}」移入 WordPress 回收站，之后仍可在网站后台恢复。`
                : `即将将这条说说移入 WordPress 回收站，之后仍可在网站后台恢复。`}
            </div>
            <div className="blog-confirm-actions">
              <button
                type="button"
                className="blog-tb-pill"
                onClick={() => setConfirmDelete(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="blog-tb-pill is-danger-fill"
                onClick={() => void executeConfirmedDelete()}
              >
                移入回收站
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
