import React, { useEffect, useState } from 'react';
import {
  ArrowLeftRight,
  Check,
  Cloud,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  FolderSync,
  Globe,
  HardDrive,
  Keyboard,
  Loader2,
  Minus,
  Palette,
  Plus,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  AiConfig,
  BlogConfig,
  ImageSizePreset,
  StorageChangeResult,
  StorageInfo,
  SyncConfig,
  SyncStatus,
  ThemeId,
} from '../types';
import { api } from '../services/api';
import {
  AI_PROVIDERS,
  getAiProviderPreset,
  normalizeAiConfig,
  testAiConnection,
} from '../services/ai';
import { DARK_THEMES, LIGHT_THEMES, type ThemeDefinition } from '../services/themes';
import { isMac, MOD_KEY, SHIFT_KEY, modCombo } from '../utils/platform';
import { renderEmphasisText } from './HighlightText';
import { SapphireLogo } from './SapphireLogo';

export type SettingsTab = 'appearance' | 'ai' | 'storage' | 'sync' | 'blog' | 'shortcuts';

interface Props {
  initialTab: SettingsTab;
  themeId: ThemeId;
  zoom: number;
  imageSize: ImageSizePreset;
  aiConfig: AiConfig;
  noteCount: number;
  folderCount: number;
  trashCount: number;
  onSelectTheme: (id: ThemeId) => void;
  onZoomChange: (zoom: number) => void;
  onImageSizeChange: (size: ImageSizePreset) => void;
  onSaveAiConfig: (cfg: AiConfig) => void;
  onStorageChanged: (res: StorageChangeResult) => Promise<void> | void;
  onShowDataFolder?: () => void;
  onOpenInBrowser?: (url: string) => void;
  onToast: (msg: string) => void;
  onSyncStatusChange?: (status: SyncStatus) => void;
  onBlogConfigChange?: (cfg: BlogConfig) => void;
  onClose: () => void;
}

const SHORTCUTS: { keys: string[]; label: string }[] = [
  { keys: [MOD_KEY, 'N'], label: '新建笔记' },
  { keys: [MOD_KEY, 'O'], label: '打开 .md 文档' },
  { keys: [MOD_KEY, SHIFT_KEY, 'F'], label: '搜索全部笔记' },
  { keys: [MOD_KEY, 'S'], label: '立即保存 / 写回 .md' },
  { keys: [MOD_KEY, '/'], label: '切换排版 / Markdown 源码' },
  { keys: [MOD_KEY, '+ / - / 0'], label: '放大 / 缩小 / 重置字号' },
  { keys: [MOD_KEY, ','], label: '打开设置面板' },
  ...(isMac ? [{ keys: [MOD_KEY, 'W'], label: '关闭当前标签页' }] : []),
  { keys: ['Tab / Shift+Tab'], label: '列表缩进 / 减少缩进' },
];

const TIPS: { title: string; body: string }[] = [
  {
    title: '拖入 / 打开 Markdown 与 Excalidraw',
    body: `把「.md」或 Obsidian「.excalidraw(.md)」直接拖进窗口，或按「${modCombo('O')}」打开；普通文档按所见即所得排版，Excalidraw 会自动转为可编辑矢量画板（含附件图片与裁剪）。`,
  },
  {
    title: '左右分屏与 Chrome 式标签页',
    body: '顶部标签支持左右平滑拖拽排序、往下轻拉脱离为独立窗口、拖回顶部标签栏磁吸归位；点击分屏按钮或右键标签可左右并排对照。',
  },
  {
    title: '原生「MacBrush」画板',
    body: `双击任意绘图无损修改每一笔；支持「${modCombo('V')}」贴图与双击 8 点非破坏裁剪、文字 Enter 换行 / ${modCombo('Enter')} 提交、V 工具自由套索圈选、${modCombo('拖拽')} 快速复制、E 局部橡皮擦（[ / ] 调大小）。`,
  },
  {
    title: '纯 .md 文件夹库 & 目录拖拽排序',
    body: '每篇笔记都是独立「.md」文件，可直接放进 iCloud / 网盘 / Git 同步或与 Obsidian 互通；侧栏拖拽排序不改变修改时间。',
  },
];

function formatStorageSize(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  if (mb >= 100) return `${mb.toFixed(1)} MB`;
  if (mb >= 0.01) return `${mb.toFixed(2)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export const SettingsModal: React.FC<Props> = ({
  initialTab,
  themeId,
  zoom,
  imageSize,
  aiConfig,
  noteCount,
  folderCount,
  trashCount,
  onSelectTheme,
  onZoomChange,
  onImageSizeChange,
  onSaveAiConfig,
  onStorageChanged,
  onShowDataFolder,
  onOpenInBrowser,
  onToast,
  onSyncStatusChange,
  onBlogConfigChange,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const [serverInfo, setServerInfo] = useState<{ port: number; dataDir: string } | null>(null);
  const [storageInfo, setStorageInfo] = useState<StorageInfo | null>(null);
  const [storageBusy, setStorageBusy] = useState(false);
  const [storageErr, setStorageErr] = useState<string | null>(null);
  const [manualMode, setManualMode] = useState<'migrate' | 'switch' | null>(null);
  const [manualPath, setManualPath] = useState('');
  const [confirmTrashDir, setConfirmTrashDir] = useState<string | null>(null);
  const [draftAi, setDraftAi] = useState<AiConfig>(() => normalizeAiConfig(aiConfig));
  const [showKey, setShowKey] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);
  const [syncCfg, setSyncCfg] = useState<SyncConfig>({
    enabled: false,
    serverUrl: '',
    token: '',
    autoSyncIntervalS: 60,
  });
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  const [showSyncToken, setShowSyncToken] = useState(false);
  const [syncTesting, setSyncTesting] = useState(false);
  const [syncRunning, setSyncRunning] = useState(false);
  const [syncTestMsg, setSyncTestMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [blogSiteUrl, setBlogSiteUrl] = useState('');
  const [blogSiteName, setBlogSiteName] = useState('');
  const [blogUser, setBlogUser] = useState('');
  const [blogPass, setBlogPass] = useState('');
  const [showBlogPass, setShowBlogPass] = useState(false);
  const [blogHasPass, setBlogHasPass] = useState(false);
  const [blogTesting, setBlogTesting] = useState(false);
  const [blogMsg, setBlogMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    setDraftAi(normalizeAiConfig(aiConfig));
  }, [aiConfig]);

  useEffect(() => {
    let mounted = true;
    void api
      .health()
      .then((res) => {
        if (mounted) setServerInfo({ port: res.port, dataDir: res.dataDir });
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, []);

  useEffect(() => {
    if (activeTab !== 'blog') return;
    let mounted = true;
    void api.getBlogConfig()
      .then((cfg) => {
        if (!mounted) return;
        setBlogSiteUrl(cfg.siteUrl);
        setBlogSiteName(cfg.siteName);
        setBlogUser(cfg.username);
        setBlogHasPass(cfg.hasPassword);
        setBlogPass('');
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [activeTab]);

  useEffect(() => {
    if (activeTab !== 'sync') return;
    let mounted = true;
    void Promise.all([api.getSyncConfig(), api.getSyncStatus()])
      .then(([cfg, st]) => {
        if (!mounted) return;
        setSyncCfg(cfg);
        setSyncStatus(st);
        onSyncStatusChange?.(st);
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [activeTab, onSyncStatusChange]);

  useEffect(() => {
    if (activeTab !== 'storage') return;
    let mounted = true;
    void api
      .getStorage()
      .then((info) => {
        if (mounted) {
          setStorageInfo(info);
          setServerInfo((prev) => ({ port: prev?.port || 8899, dataDir: info.dataDir }));
        }
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [activeTab]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const copyText = async (text: string, okMsg: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onToast(okMsg);
    } catch {
      onToast('复制失败，请手动选中复制');
    }
  };

  const localUrl = `http://127.0.0.1:${serverInfo?.port || 8899}`;

  const renderThemeCard = (t: ThemeDefinition) => {
    const active = t.id === themeId;
    return (
      <button
        key={t.id}
        type="button"
        className={`theme-card${active ? ' active' : ''}`}
        data-settings-theme={t.id}
        aria-pressed={active}
        onClick={() => onSelectTheme(t.id)}
      >
        <div
          className="theme-swatch"
          style={{ borderColor: t.preview.border, background: t.preview.surface }}
        >
          <div
            className="theme-swatch-side"
            style={{ background: t.preview.sidebar, borderColor: t.preview.border }}
          >
            <div className="theme-swatch-side-line" style={{ background: t.preview.muted }} />
            <div className="theme-swatch-side-line short" style={{ background: t.preview.accent }} />
            <div className="theme-swatch-side-line" style={{ background: t.preview.muted }} />
          </div>
          <div className="theme-swatch-main" style={{ background: t.preview.canvas }}>
            <div className="theme-swatch-line" style={{ background: t.preview.text }} />
            <div className="theme-swatch-line muted" style={{ background: t.preview.muted }} />
            <div className="theme-swatch-pill" style={{ background: t.preview.accent }} />
          </div>
        </div>
        <div className="theme-card-meta">
          <span className="theme-card-name">{t.name}</span>
          {active && <Check size={13} className="theme-card-check" />}
        </div>
        <div className="theme-card-sub">{t.subtitle}</div>
      </button>
    );
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card settings-modal"
        role="dialog"
        aria-modal="true"
        aria-label="蓝宝石设置"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="settings-modal-head">
          <div className="modal-title">
            <SapphireLogo size={20} />
            <span>设置</span>
          </div>
          <button
            type="button"
            className="icon-btn"
            title="关闭 (Esc)"
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        <div className="settings-modal-body">
          <nav className="settings-nav" aria-label="设置分类">
            <button
              type="button"
              className={`settings-nav-btn${activeTab === 'appearance' ? ' active' : ''}`}
              data-settings-tab="appearance"
              onClick={() => setActiveTab('appearance')}
            >
              <Palette size={15} />
              <span>外观与阅读</span>
            </button>
            <button
              type="button"
              className={`settings-nav-btn${activeTab === 'ai' ? ' active' : ''}`}
              data-settings-tab="ai"
              onClick={() => setActiveTab('ai')}
            >
              <Sparkles size={15} />
              <span>AI 助手</span>
            </button>
            <button
              type="button"
              className={`settings-nav-btn${activeTab === 'storage' ? ' active' : ''}`}
              data-settings-tab="storage"
              onClick={() => setActiveTab('storage')}
            >
              <HardDrive size={15} />
              <span>本地存储</span>
            </button>
            <button
              type="button"
              className={`settings-nav-btn${activeTab === 'sync' ? ' active' : ''}`}
              data-settings-tab="sync"
              onClick={() => setActiveTab('sync')}
            >
              <Cloud size={15} />
              <span>云同步</span>
            </button>
            <button
              type="button"
              className={`settings-nav-btn${activeTab === 'blog' ? ' active' : ''}`}
              data-settings-tab="blog"
              onClick={() => setActiveTab('blog')}
            >
              <Globe size={15} />
              <span>博客连接</span>
            </button>
            <button
              type="button"
              className={`settings-nav-btn${activeTab === 'shortcuts' ? ' active' : ''}`}
              data-settings-tab="shortcuts"
              onClick={() => setActiveTab('shortcuts')}
            >
              <Keyboard size={15} />
              <span>快捷键与指南</span>
            </button>
          </nav>

          <div className="settings-content">
            {activeTab === 'appearance' && (
              <>
                <section className="settings-section">
                  <div className="settings-section-title">内置主题</div>
                  <div className="theme-section-label">浅色系 · 4 套</div>
                  <div className="theme-grid settings-theme-grid">
                    {LIGHT_THEMES.map(renderThemeCard)}
                  </div>
                  <div className="theme-section-label">深色系 · 4 套</div>
                  <div className="theme-grid settings-theme-grid">
                    {DARK_THEMES.map(renderThemeCard)}
                  </div>
                </section>

                <section className="settings-section">
                  <div className="settings-section-title">阅读与排版</div>
                  <div className="settings-row">
                    <div className="settings-row-info">
                      <div className="settings-row-label">正文字号缩放</div>
                      <div className="settings-row-desc">仅缩放笔记标题、正文与源码编辑区，界面按钮保持清晰</div>
                    </div>
                    <div className="settings-zoom-ctrl">
                      <button
                        type="button"
                        className="settings-step-btn"
                        data-role="settings-zoom-minus"
                        disabled={zoom <= 70}
                        title="缩小字号"
                        onClick={() => onZoomChange(Math.max(70, zoom - 10))}
                      >
                        <Minus size={13} />
                      </button>
                      <button
                        type="button"
                        className="settings-zoom-val"
                        data-role="settings-zoom-reset"
                        title="点击还原 100%"
                        onClick={() => onZoomChange(100)}
                      >
                        {zoom}%
                      </button>
                      <button
                        type="button"
                        className="settings-step-btn"
                        data-role="settings-zoom-plus"
                        disabled={zoom >= 200}
                        title="放大字号"
                        onClick={() => onZoomChange(Math.min(200, zoom + 10))}
                      >
                        <Plus size={13} />
                      </button>
                    </div>
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-info">
                      <div className="settings-row-label">全局图片显示尺寸</div>
                      <div className="settings-row-desc">控制笔记内截图与画板图像的默认显示宽度</div>
                    </div>
                    <div className="settings-seg">
                      {(['small', 'medium', 'large'] as ImageSizePreset[]).map((sz) => (
                        <button
                          key={sz}
                          type="button"
                          className={imageSize === sz ? 'active' : ''}
                          data-settings-img-size={sz}
                          onClick={() => onImageSizeChange(sz)}
                        >
                          {sz === 'small' ? '小图' : sz === 'medium' ? '适中' : '大图'}
                        </button>
                      ))}
                    </div>
                  </div>
                </section>
              </>
            )}

            {activeTab === 'ai' && (() => {
              const preset = getAiProviderPreset(draftAi.provider);
              const handleSaveAi = () => {
                const norm = normalizeAiConfig(draftAi);
                setDraftAi(norm);
                onSaveAiConfig(norm);
                onToast('已保存 AI 配置');
              };
              const handleTestAi = async () => {
                const norm = normalizeAiConfig(draftAi);
                setDraftAi(norm);
                onSaveAiConfig(norm);
                setTesting(true);
                setTestResult(null);
                try {
                  const res = await testAiConnection(norm);
                  setTestResult({
                    ok: true,
                    text: `连接成功 · ${res.model} · 延迟 ${res.latencyMs} ms`,
                  });
                } catch (err: any) {
                  setTestResult({
                    ok: false,
                    text: err?.message || '连接失败，请检查 Token 与接口地址',
                  });
                } finally {
                  setTesting(false);
                }
              };
              return (
                <>
                  <section className="settings-section">
                    <div className="settings-section-title">服务商预设</div>
                    <div className="ai-provider-grid">
                      {AI_PROVIDERS.map((p) => {
                        const active = draftAi.provider === p.id;
                        return (
                          <button
                            key={p.id}
                            type="button"
                            className={`ai-provider-pill${active ? ' active' : ''}`}
                            data-ai-provider={p.id}
                            aria-pressed={active}
                            title={p.hint}
                            onClick={() => {
                              setTestResult(null);
                              setDraftAi((prev) => ({
                                ...prev,
                                provider: p.id,
                                baseUrl: p.id === 'custom' ? prev.baseUrl : p.baseUrl,
                                model: p.id === 'custom' ? prev.model : p.models[0] || '',
                              }));
                            }}
                          >
                            {p.shortName}
                          </button>
                        );
                      })}
                    </div>
                    {preset.hint && <div className="settings-row-desc">{preset.hint}</div>}
                  </section>

                  <section className="settings-section">
                    <div className="settings-section-title">接口与密钥</div>

                    <div className="ai-field-group">
                      <label className="field-label" htmlFor="ai-api-key">API Token</label>
                      <div className="ai-input-wrap">
                        <input
                          id="ai-api-key"
                          type={showKey ? 'text' : 'password'}
                          className="text-input ai-input-with-eye"
                          data-role="ai-api-key-input"
                          placeholder={preset.keyOptional ? '本地模型可留空' : '粘贴你的 API Token，如 sk-...'}
                          value={draftAi.apiKey}
                          autoComplete="off"
                          spellCheck={false}
                          onChange={(e) => {
                            setTestResult(null);
                            setDraftAi((prev) => ({ ...prev, apiKey: e.target.value }));
                          }}
                        />
                        <button
                          type="button"
                          className="ai-eye-btn"
                          data-role="ai-toggle-key"
                          title={showKey ? '隐藏 Token' : '显示 Token'}
                          onClick={() => setShowKey((v) => !v)}
                        >
                          {showKey ? <EyeOff size={15} /> : <Eye size={15} />}
                        </button>
                      </div>
                    </div>

                    <div className="ai-field-group">
                      <label className="field-label" htmlFor="ai-base-url">接口地址 (Base URL)</label>
                      <input
                        id="ai-base-url"
                        type="text"
                        className="text-input"
                        data-role="ai-base-url-input"
                        placeholder="https://api.deepseek.com/v1"
                        spellCheck={false}
                        value={draftAi.baseUrl}
                        onChange={(e) => {
                          setTestResult(null);
                          setDraftAi((prev) => ({ ...prev, baseUrl: e.target.value }));
                        }}
                      />
                    </div>

                    <div className="ai-field-group">
                      <label className="field-label" htmlFor="ai-model">模型名称 (Model)</label>
                      <input
                        id="ai-model"
                        type="text"
                        className="text-input"
                        data-role="ai-model-input"
                        placeholder="deepseek-chat"
                        spellCheck={false}
                        value={draftAi.model}
                        onChange={(e) => {
                          setTestResult(null);
                          setDraftAi((prev) => ({ ...prev, model: e.target.value }));
                        }}
                      />
                      {preset.models.length > 0 && (
                        <div className="ai-model-chips">
                          {preset.models.map((m) => (
                            <button
                              key={m}
                              type="button"
                              className={`ai-model-chip${draftAi.model === m ? ' active' : ''}`}
                              onClick={() => {
                                setTestResult(null);
                                setDraftAi((prev) => ({ ...prev, model: m }));
                              }}
                            >
                              {m}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="ai-field-group">
                      <label className="field-label" htmlFor="ai-system-prompt">个人写作风格偏好（可选）</label>
                      <input
                        id="ai-system-prompt"
                        type="text"
                        className="text-input"
                        data-role="ai-system-prompt-input"
                        placeholder="可选：如「语言简洁专业，优先使用中文标点」"
                        value={draftAi.customSystemPrompt || ''}
                        onChange={(e) =>
                          setDraftAi((prev) => ({ ...prev, customSystemPrompt: e.target.value }))
                        }
                      />
                    </div>

                    <div className="settings-btn-row">
                      <button
                        type="button"
                        className="btn-primary"
                        data-role="ai-save-btn"
                        onClick={handleSaveAi}
                      >
                        <Check size={14} />
                        保存配置
                      </button>
                      <button
                        type="button"
                        className="btn-secondary"
                        data-role="ai-test-btn"
                        disabled={testing}
                        onClick={() => void handleTestAi()}
                      >
                        {testing ? <Loader2 size={14} className="spin" /> : <Sparkles size={14} />}
                        {testing ? '测试中…' : '测试连接'}
                      </button>
                    </div>

                    {testResult && (
                      <div
                        className={`ai-test-status${testResult.ok ? ' is-ok' : ' is-err'}`}
                        data-role="ai-test-result"
                      >
                        {testResult.text}
                      </div>
                    )}
                  </section>

                  <section className="settings-section">
                    <div className="settings-info-item">
                      <strong>本地隐私保护</strong>
                      <span>API Token 仅保存在你本地的「.sapphire/settings.json」配置文件中，请求由本机服务直连所选模型接口，不经过任何第三方中转。</span>
                    </div>
                  </section>
                </>
              );
            })()}

            {activeTab === 'storage' && (() => {
              const currentDir = storageInfo?.dataDir || serverInfo?.dataDir || '';
              const runStorageAction = async (mode: 'migrate' | 'switch', targetDir: string) => {
                const trimmed = targetDir.trim();
                if (!trimmed) {
                  setStorageErr('请输入或选择目标文件夹路径');
                  return;
                }
                setStorageBusy(true);
                setStorageErr(null);
                try {
                  const res =
                    mode === 'migrate'
                      ? await api.migrateStorage(trimmed)
                      : await api.switchStorage(trimmed);
                  setStorageInfo(res.storage);
                  setServerInfo((prev) => ({ port: prev?.port || 8899, dataDir: res.dataDir }));
                  setManualMode(null);
                  setManualPath('');
                  await onStorageChanged(res);
                } catch (err: any) {
                  setStorageErr(err?.message || '操作失败，请检查目录权限后重试');
                } finally {
                  setStorageBusy(false);
                }
              };
              const pickOrPrompt = async (mode: 'migrate' | 'switch') => {
                setStorageErr(null);
                if (window.desktopBridge?.pickDirectoryDialog) {
                  const pick = await window.desktopBridge.pickDirectoryDialog({
                    title:
                      mode === 'migrate'
                        ? '选择迁移目标文件夹（建议新建空文件夹）'
                        : '选择已有笔记库或新建空白目录',
                    defaultPath: currentDir || undefined,
                  });
                  if (pick.canceled || !pick.dirPath) return;
                  await runStorageAction(mode, pick.dirPath);
                  return;
                }
                setManualMode(mode);
                setManualPath('');
              };
              const handleRemoveRecent = async (targetDir: string) => {
                setStorageBusy(true);
                setStorageErr(null);
                try {
                  const res = await api.removeRecentStorage(targetDir);
                  setStorageInfo(res.storage);
                  if (confirmTrashDir === targetDir) setConfirmTrashDir(null);
                } catch (err: any) {
                  setStorageErr(err?.message || '移除记录失败');
                } finally {
                  setStorageBusy(false);
                }
              };
              const handleOpenRecent = async (targetDir: string) => {
                if (!window.desktopBridge?.openFolder) return;
                const res = await window.desktopBridge.openFolder(targetDir);
                if (!res.ok) setStorageErr(res.error || '无法打开该目录');
              };
              const handleTrashRecent = async (targetDir: string) => {
                if (!window.desktopBridge?.trashDirectory) return;
                setStorageBusy(true);
                setStorageErr(null);
                try {
                  const res = await window.desktopBridge.trashDirectory(targetDir);
                  if (!res.ok) {
                    setStorageErr(res.error || '移到废纸篓失败');
                    return;
                  }
                  setConfirmTrashDir(null);
                  const fresh = await api.getStorage();
                  setStorageInfo(fresh);
                  onToast('已将旧笔记库移到废纸篓');
                } catch (err: any) {
                  setStorageErr(err?.message || '移到废纸篓失败');
                } finally {
                  setStorageBusy(false);
                }
              };
              return (
                <>
                  <section className="settings-section">
                    <div className="settings-section-title">数据概览</div>
                    <div className="settings-stat-grid">
                      <div className="settings-stat-card">
                        <span className="settings-stat-val">{noteCount}</span>
                        <span className="settings-stat-label">笔记</span>
                      </div>
                      <div className="settings-stat-card">
                        <span className="settings-stat-val">{folderCount}</span>
                        <span className="settings-stat-label">分组</span>
                      </div>
                      <div className="settings-stat-card">
                        <span className="settings-stat-val">{trashCount}</span>
                        <span className="settings-stat-label">回收站</span>
                      </div>
                    </div>
                    {storageInfo?.stats && (
                      <div className="settings-size-card" data-role="settings-storage-size">
                        <div className="settings-size-main">
                          <span className="settings-stat-label">当前笔记库占用空间</span>
                          <span className="settings-size-total">
                            {formatStorageSize(storageInfo.stats.totalBytes)}
                          </span>
                        </div>
                        <div className="settings-size-breakdown">
                          <span>笔记与画板 {formatStorageSize(storageInfo.stats.dbBytes)}</span>
                          <span className="settings-size-dot">·</span>
                          <span>附件图片 {formatStorageSize(storageInfo.stats.imagesBytes)}</span>
                          <span className="settings-size-dot">·</span>
                          <span>备份与旧档 {formatStorageSize(storageInfo.stats.backupsBytes)}</span>
                        </div>
                      </div>
                    )}
                  </section>

                  <section className="settings-section">
                    <div className="storage-dir-head">
                      <span className="settings-section-title" style={{ borderBottom: 'none', paddingBottom: 0 }}>
                        当前数据目录
                      </span>
                      {storageInfo && (
                        <span className={`storage-badge${storageInfo.isDefault ? '' : ' is-custom'}`}>
                          {storageInfo.isDefault ? '默认位置' : '自定义位置'}
                        </span>
                      )}
                    </div>
                    <div className="settings-path-box" data-role="settings-data-dir">
                      {currentDir || '加载中...'}
                    </div>
                    <div className="settings-btn-row">
                      {onShowDataFolder && (
                        <button
                          type="button"
                          className="btn-primary"
                          onClick={onShowDataFolder}
                        >
                          <FolderOpen size={14} />
                          打开本地数据目录
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={!currentDir}
                        onClick={() =>
                          currentDir && void copyText(currentDir, '已复制本地数据目录路径')
                        }
                      >
                        <Copy size={14} />
                        复制路径
                      </button>
                      <button
                        type="button"
                        className="btn-secondary"
                        data-role="storage-migrate-btn"
                        disabled={storageBusy}
                        title="把当前所有笔记、图片与备份完整复制到新文件夹并切换（原目录保留作备份）"
                        onClick={() => void pickOrPrompt('migrate')}
                      >
                        {storageBusy ? <Loader2 size={14} className="spin" /> : <FolderSync size={14} />}
                        迁移数据到新位置
                      </button>
                      <button
                        type="button"
                        className="btn-secondary"
                        data-role="storage-switch-btn"
                        disabled={storageBusy}
                        title="打开其他位置的已有笔记库，或在空白文件夹里新建独立笔记库"
                        onClick={() => void pickOrPrompt('switch')}
                      >
                        <ArrowLeftRight size={14} />
                        新建 / 切换笔记库
                      </button>
                      {storageInfo && !storageInfo.isDefault && (
                        <button
                          type="button"
                          className="btn-secondary"
                          data-role="storage-reset-default-btn"
                          disabled={storageBusy}
                          title="切回系统默认数据目录"
                          onClick={() => void runStorageAction('switch', storageInfo.defaultDataDir)}
                        >
                          <RotateCcw size={14} />
                          恢复默认位置
                        </button>
                      )}
                    </div>

                    {manualMode && (
                      <div className="storage-manual-box">
                        <div className="settings-row-desc">
                          {manualMode === 'migrate'
                            ? '请输入迁移目标文件夹绝对路径（将复制全部笔记与图片，原目录保留作备份）：'
                            : '请输入目标笔记库文件夹绝对路径（空目录将新建空白库，已有库直接打开）：'}
                        </div>
                        <div className="ai-custom-row">
                          <input
                            type="text"
                            className="text-input"
                            data-role="storage-manual-input"
                            placeholder="例如：D:\Notes\蓝宝石"
                            value={manualPath}
                            onChange={(e) => setManualPath(e.target.value)}
                          />
                          <button
                            type="button"
                            className="btn-primary"
                            data-role="storage-manual-confirm"
                            disabled={storageBusy || !manualPath.trim()}
                            onClick={() => void runStorageAction(manualMode, manualPath)}
                          >
                            确定
                          </button>
                          <button
                            type="button"
                            className="btn-secondary"
                            onClick={() => {
                              setManualMode(null);
                              setManualPath('');
                            }}
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    )}

                    {storageErr && (
                      <div className="ai-test-status is-err" data-role="storage-error-box">
                        {storageErr}
                      </div>
                    )}
                  </section>

                  {storageInfo && storageInfo.recentDirs.length > 0 && (
                    <section className="settings-section">
                      <div className="settings-section-title">最近使用的笔记库</div>
                      <div className="storage-recent-list" data-role="storage-recent-list">
                        {storageInfo.recentDirs.map((item) => (
                          <div
                            key={item.path}
                            className={`storage-recent-row${item.isCurrent ? ' is-current' : ''}`}
                            data-storage-dir={item.path}
                          >
                            <div className="storage-recent-meta">
                              <div className="storage-recent-path" title={item.path}>
                                {item.path}
                              </div>
                              <div className="storage-recent-tags">
                                {item.isCurrent && <span className="storage-tag is-primary">当前</span>}
                                {item.isDefault && <span className="storage-tag">默认</span>}
                                {item.exists && item.hasDb && <span className="storage-tag">已有数据</span>}
                                {!item.exists && <span className="storage-tag is-warn">路径不存在</span>}
                              </div>
                            </div>
                            {!item.isCurrent && (
                              <div className="storage-recent-actions">
                                {confirmTrashDir === item.path ? (
                                  <>
                                    <button
                                      type="button"
                                      className="settings-inline-btn is-danger"
                                      data-role="storage-recent-trash-confirm"
                                      disabled={storageBusy}
                                      onClick={() => void handleTrashRecent(item.path)}
                                    >
                                      移到废纸篓
                                    </button>
                                    <button
                                      type="button"
                                      className="settings-inline-btn"
                                      disabled={storageBusy}
                                      onClick={() => setConfirmTrashDir(null)}
                                    >
                                      取消
                                    </button>
                                  </>
                                ) : (
                                  <>
                                    <button
                                      type="button"
                                      className="settings-inline-btn"
                                      data-role="storage-recent-switch"
                                      disabled={storageBusy || !item.exists}
                                      onClick={() => void runStorageAction('switch', item.path)}
                                    >
                                      切换
                                    </button>
                                    <button
                                      type="button"
                                      className="icon-btn storage-remove-btn"
                                      data-role="storage-recent-copy"
                                      title="复制完整路径"
                                      disabled={storageBusy}
                                      onClick={() => void copyText(item.path, '已复制笔记库路径')}
                                    >
                                      <Copy size={13} />
                                    </button>
                                    {window.desktopBridge?.openFolder && item.exists && (
                                      <button
                                        type="button"
                                        className="icon-btn storage-remove-btn"
                                        data-role="storage-recent-open"
                                        title="在访达中打开目录"
                                        disabled={storageBusy}
                                        onClick={() => void handleOpenRecent(item.path)}
                                      >
                                        <FolderOpen size={13} />
                                      </button>
                                    )}
                                    {window.desktopBridge?.trashDirectory && item.exists && (
                                      <button
                                        type="button"
                                        className="icon-btn storage-remove-btn is-danger-ico"
                                        data-role="storage-recent-trash"
                                        title="将整个旧笔记库移到废纸篓（可在系统废纸篓恢复）"
                                        disabled={storageBusy}
                                        onClick={() => setConfirmTrashDir(item.path)}
                                      >
                                        <Trash2 size={13} />
                                      </button>
                                    )}
                                    <button
                                      type="button"
                                      className="icon-btn storage-remove-btn"
                                      data-role="storage-recent-remove"
                                      title="仅从最近列表移除（保留硬盘文件）"
                                      disabled={storageBusy}
                                      onClick={() => void handleRemoveRecent(item.path)}
                                    >
                                      <X size={13} />
                                    </button>
                                  </>
                                )}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </section>
                  )}

                  <section className="settings-section">
                    <div className="settings-section-title">存储机制与同步提示</div>
                    <div className="settings-info-list">
                      <div className="settings-info-item storage-warn-card">
                        <strong>可放心放入 iCloud / 网盘 / Git 同步</strong>
                        <span>
                          {renderEmphasisText(
                            '当前采用纯文件库架构（无数据库锁），改哪篇就只同步那一个「.md」文件；放到 iCloud、OneDrive、坚果云、Syncthing 或移动硬盘都更稳妥。'
                          )}
                        </span>
                      </div>
                      <div className="settings-info-item">
                        <strong>纯 .md 文件夹库（与 Obsidian 互通）</strong>
                        <span>
                          {renderEmphasisText(
                            '笔记直接按分组保存为「.md」文件，截图与画板预览存放在「附件/」，矢量源文件保存在「drawings/」，回收站在「.trash/」；「.sapphire/settings.json」保存主题/AI 等可同步设置，「.sapphire/local-ui.json」保存缩放与侧栏等本机布局。'
                          )}
                        </span>
                      </div>
                      <div className="settings-info-item">
                        <strong>本地实时服务地址</strong>
                        <div className="settings-url-row">
                          <code className="settings-url-code">{localUrl}</code>
                          <button
                            type="button"
                            className="settings-inline-btn"
                            onClick={() => void copyText(localUrl, '已复制本地服务地址')}
                          >
                            <Copy size={12} />
                            复制
                          </button>
                          {onOpenInBrowser && (
                            <button
                              type="button"
                              className="settings-inline-btn"
                              onClick={() => onOpenInBrowser(localUrl)}
                            >
                              <ExternalLink size={12} />
                              浏览器打开
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </section>
                </>
              );
            })()}

            {activeTab === 'sync' && (() => {
              const handleSaveSync = async (nextCfg?: SyncConfig) => {
                const payload = nextCfg || syncCfg;
                try {
                  const res = await api.saveSyncConfig(payload);
                  setSyncCfg(res.config);
                  setSyncStatus(res.status);
                  onSyncStatusChange?.(res.status);
                  onToast('已保存云同步配置');
                } catch (err: any) {
                  setSyncTestMsg({ ok: false, text: err?.message || '保存失败' });
                }
              };
              const handleTestSync = async () => {
                setSyncTesting(true);
                setSyncTestMsg(null);
                try {
                  const res = await api.testSyncConnection({
                    serverUrl: syncCfg.serverUrl,
                    token: syncCfg.token,
                  });
                  const msTxt = typeof res.latencyMs === 'number' ? ` · ${res.latencyMs} ms` : '';
                  setSyncTestMsg({ ok: true, text: `连接成功${msTxt} · 云端已有 ${res.serverFileCount} 个文件` });
                } catch (err: any) {
                  setSyncTestMsg({ ok: false, text: err?.message || '连接失败' });
                } finally {
                  setSyncTesting(false);
                }
              };
              const handleRunSync = async () => {
                setSyncRunning(true);
                setSyncTestMsg(null);
                try {
                  await api.saveSyncConfig(syncCfg);
                  const st = await api.runSyncNow();
                  setSyncStatus(st);
                  onSyncStatusChange?.(st);
                  if (st.lastError) {
                    setSyncTestMsg({ ok: false, text: st.lastError });
                  } else {
                    const s = st.lastSummary;
                    const detail = s
                      ? `上传 ${s.uploaded} · 下载 ${s.downloaded}${s.conflicts ? ` · 冲突副本 ${s.conflicts}` : ''}`
                      : '已是最新';
                    setSyncTestMsg({ ok: true, text: `同步完成（${detail}）` });
                    onToast('云同步已完成');
                  }
                } catch (err: any) {
                  setSyncTestMsg({ ok: false, text: err?.message || '同步失败' });
                } finally {
                  setSyncRunning(false);
                }
              };
              const lastSyncText = syncStatus?.lastSyncAt
                ? new Date(syncStatus.lastSyncAt).toLocaleString('zh-CN', { hour12: false })
                : '尚未同步';

              return (
                <>
                  <section className="settings-section">
                    <div className="settings-section-title">内置云同步（无后台常驻软件）</div>
                    <div className="storage-size-card">
                      <div className="storage-size-top">
                        <span className="storage-size-label">
                          {syncStatus?.syncing
                            ? '正在同步...'
                            : syncStatus?.lastError
                              ? '同步异常'
                              : syncCfg.enabled
                                ? '已启用自动同步'
                                : '未启用'}
                        </span>
                        <span className="storage-size-total">
                          {syncStatus?.fileCount ? `${syncStatus.fileCount} 个文件` : '待同步'}
                        </span>
                      </div>
                      <div className="storage-size-meta">
                        <span>最近同步：{lastSyncText}</span>
                        {typeof syncStatus?.latencyMs === 'number' && !syncStatus.lastError && (
                          <span className="sync-latency-inline"> · 延迟 {syncStatus.latencyMs} ms</span>
                        )}
                        {syncStatus?.lastError && (
                          <span className="sync-err-inline"> · {syncStatus.lastError}</span>
                        )}
                      </div>
                    </div>
                  </section>

                  <section className="settings-section">
                    <label className="sync-toggle-row">
                      <input
                        type="checkbox"
                        checked={syncCfg.enabled}
                        data-role="sync-enabled-toggle"
                        onChange={(e) => {
                          const next = { ...syncCfg, enabled: e.target.checked };
                          setSyncCfg(next);
                          void handleSaveSync(next);
                        }}
                      />
                      <span>开启自动双向同步（打开 / 切回窗口 / 保存后 3 秒 / 闲置每 {Math.round(syncCfg.autoSyncIntervalS / 60)} 分钟轻检，无变化零写盘）</span>
                    </label>

                    <div className="settings-field">
                      <label className="settings-field-label">服务器地址</label>
                      <input
                        type="text"
                        className="text-input"
                        data-role="sync-url-input"
                        placeholder="https://example.com/sapphire-sync"
                        value={syncCfg.serverUrl}
                        onChange={(e) => setSyncCfg((p) => ({ ...p, serverUrl: e.target.value }))}
                      />
                    </div>

                    <div className="settings-field">
                      <label className="settings-field-label">同步密钥（Bearer Token）</label>
                      <div className="ai-key-row">
                        <input
                          type={showSyncToken ? 'text' : 'password'}
                          className="text-input"
                          data-role="sync-token-input"
                          placeholder="在另一台电脑填写相同密钥即可互通"
                          value={syncCfg.token}
                          onChange={(e) => setSyncCfg((p) => ({ ...p, token: e.target.value }))}
                        />
                        <button
                          type="button"
                          className="btn-secondary"
                          title={showSyncToken ? '隐藏密钥' : '显示密钥'}
                          onClick={() => setShowSyncToken((v) => !v)}
                        >
                          {showSyncToken ? <EyeOff size={14} /> : <Eye size={14} />}
                        </button>
                        <button
                          type="button"
                          className="btn-secondary"
                          title="复制密钥（用于配置新电脑）"
                          disabled={!syncCfg.token}
                          onClick={() => void copyText(syncCfg.token, '已复制同步密钥')}
                        >
                          <Copy size={14} />
                        </button>
                      </div>
                    </div>

                    <div className="settings-btn-row">
                      <button
                        type="button"
                        className="btn-primary"
                        data-role="sync-save-btn"
                        onClick={() => void handleSaveSync()}
                      >
                        <Check size={14} />
                        保存配置
                      </button>
                      <button
                        type="button"
                        className="btn-secondary"
                        data-role="sync-test-btn"
                        disabled={syncTesting || !syncCfg.serverUrl || !syncCfg.token}
                        onClick={() => void handleTestSync()}
                      >
                        {syncTesting ? <Loader2 size={14} className="spin" /> : <Cloud size={14} />}
                        测试连接
                      </button>
                      <button
                        type="button"
                        className="btn-secondary"
                        data-role="sync-run-btn"
                        disabled={syncRunning || !syncCfg.serverUrl || !syncCfg.token}
                        onClick={() => void handleRunSync()}
                      >
                        <RefreshCw size={14} className={syncRunning ? 'spin' : ''} />
                        立即同步
                      </button>
                    </div>

                    {syncTestMsg && (
                      <div
                        className={`ai-test-status${syncTestMsg.ok ? ' is-ok' : ' is-err'}`}
                        data-role="sync-test-result"
                      >
                        {syncTestMsg.text}
                      </div>
                    )}
                  </section>

                  <section className="settings-section">
                    <div className="settings-info-list">
                      <div className="settings-info-item">
                        <strong>同步范围与隐私</strong>
                        <span>
                          {renderEmphasisText(
                            '双向同步所有「.md」笔记、「附件/」、「drawings/」与「.sapphire/settings.json」（含主题与 AI 配置）；每台电脑的缩放与侧栏布局保存在「.sapphire/local-ui.json」，绝不同步互相覆盖。连接密钥仅保存在本机应用目录，不会上传进笔记库。'
                          )}
                        </span>
                      </div>
                      <div className="settings-info-item">
                        <strong>冲突保护</strong>
                        <span>
                          如果两台电脑同时改了同一篇笔记，App 会自动把本地修改另存为「sync-conflict」副本并拉取云端版本，不会静默覆盖你的文字；云端删除的文件也会保留 30 天安全备份。
                        </span>
                      </div>
                    </div>
                  </section>
                </>
              );
            })()}

            {activeTab === 'blog' && (() => {
              const handleSaveBlog = async () => {
                setBlogMsg(null);
                try {
                  const payload: { siteUrl: string; siteName?: string; username: string; appPassword?: string } = {
                    siteUrl: blogSiteUrl,
                    siteName: blogSiteName || undefined,
                    username: blogUser,
                  };
                  if (blogPass.trim()) payload.appPassword = blogPass.trim();
                  const saved = await api.saveBlogConfig(payload);
                  setBlogHasPass(saved.hasPassword);
                  setBlogSiteName(saved.siteName);
                  setBlogPass('');
                  onBlogConfigChange?.(saved);
                  onToast('已保存博客连接配置');
                  setBlogMsg({ ok: true, text: '已保存配置（以后更换 .com 域名直接改这里即可）' });
                } catch (err: any) {
                  setBlogMsg({ ok: false, text: err?.message || '保存失败' });
                }
              };
              const handleTestBlog = async () => {
                setBlogTesting(true);
                setBlogMsg(null);
                try {
                  const res = await api.testBlogConnection({
                    siteUrl: blogSiteUrl,
                    username: blogUser,
                    appPassword: blogPass.trim() || undefined,
                  });
                  setBlogSiteName(res.siteName);
                  const latest = await api.getBlogConfig();
                  setBlogHasPass(latest.hasPassword);
                  onBlogConfigChange?.(latest);
                  setBlogMsg({ ok: true, text: `连接成功 · ${res.siteName}（${res.user} · ${res.latencyMs} ms）` });
                } catch (err: any) {
                  setBlogMsg({ ok: false, text: err?.message || '连接失败' });
                } finally {
                  setBlogTesting(false);
                }
              };
              return (
                <>
                  <section className="settings-section">
                    <div className="settings-section-title">WordPress 博客连接</div>
                    <div className="settings-field">
                      <label className="settings-field-label">博客地址</label>
                      <input
                        type="text"
                        className="text-input"
                        placeholder="https://example.com"
                        value={blogSiteUrl}
                        onChange={(e) => setBlogSiteUrl(e.target.value)}
                      />
                    </div>
                    <div className="settings-field">
                      <label className="settings-field-label">显示名称</label>
                      <input
                        type="text"
                        className="text-input"
                        placeholder="例如：观价录"
                        value={blogSiteName}
                        onChange={(e) => setBlogSiteName(e.target.value)}
                      />
                    </div>
                    <div className="settings-field">
                      <label className="settings-field-label">WordPress 用户名</label>
                      <input
                        type="text"
                        className="text-input"
                        placeholder="admin / tao"
                        value={blogUser}
                        onChange={(e) => setBlogUser(e.target.value)}
                      />
                    </div>
                    <div className="settings-field">
                      <label className="settings-field-label">
                        应用程序密码{blogHasPass ? '（已保存，留空则保持不变）' : ''}
                      </label>
                      <div className="ai-key-row">
                        <input
                          type={showBlogPass ? 'text' : 'password'}
                          className="text-input"
                          placeholder={blogHasPass ? '••••••••••••••••' : '在 WordPress 后台「个人资料」生成'}
                          value={blogPass}
                          onChange={(e) => setBlogPass(e.target.value)}
                        />
                        <button
                          type="button"
                          className="btn-secondary"
                          onClick={() => setShowBlogPass((v) => !v)}
                        >
                          {showBlogPass ? <EyeOff size={14} /> : <Eye size={14} />}
                        </button>
                      </div>
                    </div>
                    <div className="settings-btn-row">
                      <button type="button" className="btn-primary" onClick={() => void handleSaveBlog()}>
                        <Check size={14} />
                        保存配置
                      </button>
                      <button
                        type="button"
                        className="btn-secondary"
                        disabled={blogTesting || !blogSiteUrl || !blogUser}
                        onClick={() => void handleTestBlog()}
                      >
                        {blogTesting ? <Loader2 size={14} className="spin" /> : <Globe size={14} />}
                        测试连接
                      </button>
                    </div>
                    {blogMsg && (
                      <div className={`ai-test-status${blogMsg.ok ? ' is-ok' : ' is-err'}`}>
                        {blogMsg.text}
                      </div>
                    )}
                  </section>
                  <section className="settings-section">
                    <div className="settings-info-item">
                      <strong>切换方式</strong>
                      <span>
                        配置完成后，直接点击左下角笔记本名称，在菜单里即可一键切换到博客模式，编辑草稿或直接发布新文章；密码仅保存在本机应用目录。
                      </span>
                    </div>
                  </section>
                </>
              );
            })()}

            {activeTab === 'shortcuts' && (
              <>
                <section className="settings-section">
                  <div className="settings-section-title">实用技巧</div>
                  <div className="settings-tips-list">
                    {TIPS.map((tip) => (
                      <div key={tip.title} className="settings-tip-card">
                        <div className="settings-tip-title">{renderEmphasisText(tip.title)}</div>
                        <div className="settings-tip-body">{renderEmphasisText(tip.body)}</div>
                      </div>
                    ))}
                  </div>
                </section>

                <section className="settings-section">
                  <div className="settings-section-title">快捷键速查</div>
                  <div className="shortcut-grid">
                    {SHORTCUTS.map((sc) => (
                      <div key={sc.label} className="shortcut-row">
                        <span className="shortcut-label">{sc.label}</span>
                        <span className="shortcut-keys">
                          {sc.keys.map((k, idx) => (
                            <React.Fragment key={k}>
                              {idx > 0 && <span className="shortcut-plus">+</span>}
                              <kbd className="shortcut-kbd">{k}</kbd>
                            </React.Fragment>
                          ))}
                        </span>
                      </div>
                    ))}
                  </div>
                </section>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
