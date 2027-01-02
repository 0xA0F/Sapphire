import type { AiActionId, AiConfig, AiProviderId } from '../types';
import { getLocalAuthHeaders } from './api';

export interface AiProviderPreset {
  id: AiProviderId;
  name: string;
  shortName: string;
  baseUrl: string;
  models: string[];
  keyOptional?: boolean;
  hint?: string;
}

export const AI_PROVIDERS: AiProviderPreset[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    shortName: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    hint: '推荐 · 性价比高，中文写作自然',
  },
  {
    id: 'openai',
    name: 'OpenAI',
    shortName: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    models: ['gpt-4o-mini', 'gpt-4o', 'gpt-4.1-mini'],
    hint: '官方 OpenAI 接口',
  },
  {
    id: 'moonshot',
    name: 'Kimi (Moonshot)',
    shortName: 'Kimi',
    baseUrl: 'https://api.moonshot.cn/v1',
    models: ['moonshot-v1-8k', 'moonshot-v1-32k'],
    hint: '长文本总结表现出色',
  },
  {
    id: 'qwen',
    name: '通义千问',
    shortName: '通义千问',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    models: ['qwen-plus', 'qwen-turbo', 'qwen-max'],
    hint: '阿里云百炼 OpenAI 兼容接口',
  },
  {
    id: 'zhipu',
    name: '智谱 GLM',
    shortName: '智谱',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    models: ['glm-4-flash', 'glm-4-plus'],
    hint: 'GLM-4-Flash 支持免费额度',
  },
  {
    id: 'siliconflow',
    name: '硅基流动',
    shortName: '硅基流动',
    baseUrl: 'https://api.siliconflow.cn/v1',
    models: ['deepseek-ai/DeepSeek-V3', 'Qwen/Qwen2.5-72B-Instruct'],
    hint: '聚合多种开源大模型',
  },
  {
    id: 'ollama',
    name: 'Ollama 本地',
    shortName: 'Ollama',
    baseUrl: 'http://127.0.0.1:11434/v1',
    models: ['qwen2.5:7b', 'deepseek-r1:8b'],
    keyOptional: true,
    hint: '本地离线模型，Token 可留空',
  },
  {
    id: 'custom',
    name: '自定义兼容',
    shortName: '自定义',
    baseUrl: '',
    models: [],
    hint: '任意兼容 OpenAI Chat Completions 的接口',
  },
];

export const DEFAULT_AI_CONFIG: AiConfig = {
  provider: 'deepseek',
  apiKey: '',
  baseUrl: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
  customSystemPrompt: '',
};

const PROVIDER_MAP = new Map<AiProviderId, AiProviderPreset>(
  AI_PROVIDERS.map((p) => [p.id, p])
);

export function getAiProviderPreset(id: AiProviderId): AiProviderPreset {
  return PROVIDER_MAP.get(id) || AI_PROVIDERS[0];
}

export function normalizeAiConfig(raw?: Partial<AiConfig> | null): AiConfig {
  const provider: AiProviderId =
    raw?.provider && PROVIDER_MAP.has(raw.provider) ? raw.provider : DEFAULT_AI_CONFIG.provider;
  const preset = getAiProviderPreset(provider);
  return {
    provider,
    apiKey: typeof raw?.apiKey === 'string' ? raw.apiKey.trim() : '',
    baseUrl:
      typeof raw?.baseUrl === 'string' && (raw.baseUrl.trim() || provider === 'custom')
        ? raw.baseUrl.trim()
        : preset.baseUrl,
    model:
      typeof raw?.model === 'string' && (raw.model.trim() || provider === 'custom')
        ? raw.model.trim()
        : preset.models[0] || '',
    customSystemPrompt:
      typeof raw?.customSystemPrompt === 'string' ? raw.customSystemPrompt : '',
  };
}

export function isAiConfigured(cfg?: Partial<AiConfig> | null): boolean {
  const norm = normalizeAiConfig(cfg);
  if (!norm.baseUrl || !norm.model) return false;
  const preset = getAiProviderPreset(norm.provider);
  if (preset.keyOptional) return true;
  return norm.apiKey.length > 0;
}

export interface AiActionDef {
  id: Exclude<AiActionId, 'custom'>;
  label: string;
  description: string;
  requiresSelection: boolean;
}

export const AI_ACTIONS: AiActionDef[] = [
  {
    id: 'polish',
    label: '优化润色',
    description: '提升流畅度与表达质感',
    requiresSelection: true,
  },
  {
    id: 'rewrite',
    label: '换种写法重写',
    description: '保留原意，重新组织句式',
    requiresSelection: true,
  },
  {
    id: 'concise',
    label: '精简提炼',
    description: '去掉冗余，保留核心信息',
    requiresSelection: true,
  },
  {
    id: 'expand',
    label: '扩写丰富',
    description: '补充细节与清晰阐述',
    requiresSelection: true,
  },
  {
    id: 'fix',
    label: '纠错改病句',
    description: '修正错别字、标点与语病',
    requiresSelection: true,
  },
  {
    id: 'bullets',
    label: '转为要点列表',
    description: '拆成条理清晰的 Markdown 列表',
    requiresSelection: true,
  },
  {
    id: 'translate',
    label: '中英互译',
    description: '中文译英文，英文译中文',
    requiresSelection: true,
  },
  {
    id: 'summarize',
    label: '总结摘要',
    description: '提炼选中或全文核心要点',
    requiresSelection: false,
  },
  {
    id: 'continue',
    label: '续写下文',
    description: '顺着上下文自然往下写',
    requiresSelection: false,
  },
  {
    id: 'todos',
    label: '提取待办清单',
    description: '整理为可勾选的待办事项',
    requiresSelection: false,
  },
];

export interface AiChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export function buildAiMessages(params: {
  action: AiActionId;
  selectedText: string;
  customPrompt?: string;
  documentText?: string;
  customSystemPrompt?: string;
}): AiChatMessage[] {
  const { action, selectedText, customPrompt, documentText, customSystemPrompt } = params;
  const sel = selectedText.trim();
  const doc = (documentText || '').trim();
  const sysParts = [
    '你是内置在个人图文笔记本「蓝宝石」中的写作助手。',
    '直接输出处理后的正文，不要添加开场白、解释、寒暄或多余引号。',
    '保持输出语言与原文或用户指令一致；如需结构化排版，可使用简洁的 Markdown。',
  ];
  if (customSystemPrompt && customSystemPrompt.trim()) {
    sysParts.push(`用户写作风格偏好：${customSystemPrompt.trim()}`);
  }

  let userContent = '';
  switch (action) {
    case 'polish':
      userContent = `请对下面这段文字进行润色优化，保持原意不变，让表达更自然、流畅、准确：\n\n${sel}`;
      break;
    case 'rewrite':
      userContent = `请在完整保留原意的前提下，换一种更清晰的表达方式重写下面这段文字：\n\n${sel}`;
      break;
    case 'concise':
      userContent = `请精简下面这段文字，去除重复和冗余修饰，保留核心信息：\n\n${sel}`;
      break;
    case 'expand':
      userContent = `请在不偏离原意的前提下，适度扩写下面这段文字，补充必要的逻辑连接和细节表达：\n\n${sel}`;
      break;
    case 'fix':
      userContent = `请仅修正下面这段文字中的错别字、标点错误和语病，尽量保留作者原有的语气和用词：\n\n${sel}`;
      break;
    case 'bullets':
      userContent = `请将下面这段文字整理为条理清晰的 Markdown 无序列表要点（每条简洁明确）：\n\n${sel}`;
      break;
    case 'translate':
      userContent = `请将下面这段文字进行中英互译（若主要为中文则译为地道英文，若主要为英文则译为自然中文）：\n\n${sel}`;
      break;
    case 'summarize': {
      const target = sel || doc.slice(0, 6000);
      userContent = `请用简明扼要的中文总结以下内容的核心要点：\n\n${target}`;
      break;
    }
    case 'continue': {
      const context = sel || doc.slice(-2000);
      userContent = `请顺着以下文字的语气、主题和逻辑，自然地续写一段内容（不要重复已有原文）：\n\n${context}`;
      break;
    }
    case 'todos': {
      const source = sel || doc.slice(0, 6000);
      userContent = `请从以下内容中提取可执行的待办事项，直接输出为 Markdown 待办勾选列表（每行以 "- [ ] " 开头，简洁清晰）：\n\n${source}`;
      break;
    }
    case 'custom':
    default: {
      const instruction = (customPrompt || '').trim();
      if (sel) {
        userContent = `请严格按照以下指令处理选中的文字：\n指令：${instruction}\n\n选中文字：\n${sel}`;
      } else if (doc) {
        userContent = `请根据以下笔记上下文完成写作指令（仅输出需要生成/插入的正文）：\n指令：${instruction}\n\n当前笔记参考：\n${doc.slice(0, 4000)}`;
      } else {
        userContent = instruction;
      }
      break;
    }
  }

  return [
    { role: 'system', content: sysParts.join('\n') },
    { role: 'user', content: userContent },
  ];
}

export async function testAiConnection(config: AiConfig): Promise<{
  ok: true;
  latencyMs: number;
  model: string;
  reply: string;
}> {
  const res = await fetch('/api/ai/test', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getLocalAuthHeaders() },
    body: JSON.stringify(config),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok || !json?.ok) {
    throw new Error(json?.error || `连接测试失败 (${res.status})`);
  }
  return json;
}

export async function streamAiChat(params: {
  messages: AiChatMessage[];
  signal: AbortSignal;
  temperature?: number;
  onReasoning?: () => void;
  onDelta: (text: string) => void;
  onDone: () => void;
  onError: (message: string) => void;
}): Promise<void> {
  const { messages, signal, temperature, onReasoning, onDelta, onDone, onError } = params;
  let res: Response;
  try {
    res = await fetch('/api/ai/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getLocalAuthHeaders() },
      body: JSON.stringify({ messages, temperature }),
      signal,
    });
  } catch (err: any) {
    if (err?.name === 'AbortError') return;
    onError(err?.message || '无法连接本地 AI 服务');
    return;
  }

  if (!res.ok) {
    const json = await res.json().catch(() => null);
    onError(json?.error || `请求失败 (${res.status})`);
    return;
  }

  const contentType = res.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    const json = await res.json().catch(() => null);
    const text = json?.choices?.[0]?.message?.content || json?.text || '';
    if (text) onDelta(String(text));
    onDone();
    return;
  }

  if (!res.body) {
    onError('服务器未返回流式响应');
    return;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let finished = false;

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || !trimmed.startsWith('data:')) continue;
        const payloadStr = trimmed.slice(5).trim();
        if (!payloadStr) continue;
        if (payloadStr === '[DONE]') {
          finished = true;
          onDone();
          return;
        }
        try {
          const evt = JSON.parse(payloadStr);
          if (evt.type === 'reasoning') {
            onReasoning?.();
          } else if (evt.type === 'delta' && typeof evt.text === 'string') {
            onDelta(evt.text);
          } else if (evt.type === 'error') {
            finished = true;
            onError(evt.error || 'AI 生成出错');
            return;
          } else if (evt.type === 'done') {
            finished = true;
            onDone();
            return;
          }
        } catch {
          // ignore malformed event chunk
        }
      }
    }
    if (buffer.trim().startsWith('data:')) {
      const tail = buffer.trim().slice(5).trim();
      if (tail && tail !== '[DONE]') {
        try {
          const evt = JSON.parse(tail);
          if (evt.type === 'delta' && typeof evt.text === 'string') onDelta(evt.text);
          else if (evt.type === 'error') {
            finished = true;
            onError(evt.error || 'AI 生成出错');
            return;
          }
        } catch {
          // ignore
        }
      }
    }
    if (!finished) onDone();
  } catch (err: any) {
    if (err?.name === 'AbortError') return;
    onError(err?.message || '接收 AI 流式响应中断');
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
}
