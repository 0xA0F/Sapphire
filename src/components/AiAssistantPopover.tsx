import React, { forwardRef, useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/core';
import { marked } from 'marked';
import {
  AlertCircle,
  ArrowDownToLine,
  ArrowLeft,
  Check,
  Copy,
  Loader2,
  RefreshCw,
  Send,
  Settings,
  Sparkles,
  Square,
  X,
} from 'lucide-react';
import type { AiActionId, AiConfig } from '../types';
import {
  AI_ACTIONS,
  buildAiMessages,
  isAiConfigured,
  streamAiChat,
} from '../services/ai';
import { markdownToTipTapHtml } from '../services/markdown';
import { modCombo } from '../utils/platform';

interface Props {
  editor: Editor;
  aiConfig: AiConfig;
  selection: { from: number; to: number; text: string };
  style?: React.CSSProperties;
  onOpenAiSettings: () => void;
  onClose: () => void;
  onToast: (msg: string) => void;
}

function cleanAiMarkdown(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/^```(?:markdown|md|txt|text)?\r?\n([\s\S]*?)\r?\n```$/i);
  if (fenced) return fenced[1].trim();
  return trimmed;
}

function toInsertHtml(cleanText: string, inlinePreferred: boolean): string {
  const looksBlock =
    cleanText.includes('\n') || /^(#{1,6}\s|>|[-*+]\s|\d+\.\s|```|\|)/.test(cleanText);
  if (inlinePreferred && !looksBlock) {
    return marked.parseInline(cleanText, { async: false }) as string;
  }
  return markdownToTipTapHtml(cleanText);
}

export const AiAssistantPopover = forwardRef<HTMLDivElement, Props>(
  ({ editor, aiConfig, selection, style, onOpenAiSettings, onClose, onToast }, ref) => {
    const [customPrompt, setCustomPrompt] = useState('');
    const [mode, setMode] = useState<'picker' | 'result'>('picker');
    const [activeActionLabel, setActiveActionLabel] = useState('');
    const [lastRun, setLastRun] = useState<{ action: AiActionId; prompt?: string } | null>(null);
    const [streaming, setStreaming] = useState(false);
    const [reasoning, setReasoning] = useState(false);
    const [resultText, setResultText] = useState('');
    const [errorText, setErrorText] = useState('');

    const abortRef = useRef<AbortController | null>(null);
    const customInputRef = useRef<HTMLInputElement | null>(null);
    const previewRef = useRef<HTMLDivElement | null>(null);

    const configured = isAiConfigured(aiConfig);
    const hasSelection = selection.text.trim().length > 0;

    useEffect(() => {
      if (configured && mode === 'picker') {
        window.setTimeout(() => customInputRef.current?.focus(), 0);
      }
    }, [configured, mode]);

    useEffect(() => {
      if (previewRef.current) {
        previewRef.current.scrollTop = previewRef.current.scrollHeight;
      }
    }, [resultText]);

    useEffect(() => {
      return () => {
        abortRef.current?.abort();
      };
    }, []);

    const stopGeneration = () => {
      abortRef.current?.abort();
      abortRef.current = null;
      setStreaming(false);
      setReasoning(false);
    };

    const runAction = async (action: AiActionId, promptText?: string) => {
      if (!configured) {
        onOpenAiSettings();
        onClose();
        return;
      }
      const docText = editor.getText().trim();
      if (action === 'custom' && !(promptText || '').trim()) {
        onToast('请输入自定义指令');
        return;
      }
      if ((action === 'summarize' || action === 'continue' || action === 'todos') && !hasSelection && !docText) {
        onToast('当前笔记还是空的，先写点内容或输入自定义指令吧');
        return;
      }

      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;

      const label =
        action === 'custom'
          ? (promptText || '').trim().slice(0, 14) || '自定义指令'
          : AI_ACTIONS.find((a) => a.id === action)?.label || 'AI 生成';

      setActiveActionLabel(label);
      setLastRun({ action, prompt: promptText });
      setMode('result');
      setStreaming(true);
      setReasoning(false);
      setResultText('');
      setErrorText('');

      const messages = buildAiMessages({
        action,
        selectedText: selection.text,
        customPrompt: promptText,
        documentText: docText,
        customSystemPrompt: aiConfig.customSystemPrompt,
      });

      await streamAiChat({
        messages,
        signal: ctrl.signal,
        onReasoning: () => setReasoning(true),
        onDelta: (chunk) => {
          setReasoning(false);
          setResultText((prev) => prev + chunk);
        },
        onDone: () => {
          if (abortRef.current === ctrl) abortRef.current = null;
          setStreaming(false);
          setReasoning(false);
        },
        onError: (msg) => {
          if (abortRef.current === ctrl) abortRef.current = null;
          setStreaming(false);
          setReasoning(false);
          setErrorText(msg);
        },
      });
    };

    const applyResult = (insertMode: 'replace' | 'insert') => {
      const clean = cleanAiMarkdown(resultText);
      if (!clean) return;
      const docSize = editor.state.doc.content.size;
      const safeFrom = Math.max(0, Math.min(docSize, selection.from));
      const safeTo = Math.max(safeFrom, Math.min(docSize, selection.to));

      if (insertMode === 'replace' && safeTo > safeFrom) {
        const html = toInsertHtml(clean, true);
        editor.chain().focus().insertContentAt({ from: safeFrom, to: safeTo }, html).run();
        onToast(`已替换选中内容（${modCombo('Z')} 可撤销）`);
      } else {
        const html = toInsertHtml(clean, false);
        let insertPos = safeTo;
        if (hasSelection) {
          const $to = editor.state.doc.resolve(safeTo);
          insertPos = $to.depth >= 1 ? $to.after(1) : safeTo;
        }
        editor.chain().focus().insertContentAt(insertPos, html).run();
        onToast('已插入 AI 生成内容');
      }
      onClose();
    };

    const copyResult = async () => {
      const clean = cleanAiMarkdown(resultText);
      if (!clean) return;
      try {
        await navigator.clipboard.writeText(clean);
        onToast('已复制 AI 结果');
      } catch {
        onToast('复制失败，请手动选中复制');
      }
    };

    const selSnippet = selection.text.replace(/\s+/g, ' ').trim();
    const displaySnippet = selSnippet.length > 46 ? selSnippet.slice(0, 46) + '…' : selSnippet;

    return (
      <div
        ref={ref}
        className="tb-popover ai-popover"
        style={style}
        role="dialog"
        aria-label="AI 写作助手"
        onMouseDown={(e) => {
          const tag = (e.target as HTMLElement).tagName;
          if (tag !== 'INPUT' && tag !== 'TEXTAREA') {
            e.preventDefault();
          }
        }}
      >
        <div className="ai-pop-head">
          <div className="ai-pop-title">
            <Sparkles size={15} className="ai-pop-ico" />
            <span>AI 写作助手</span>
            {configured && <span className="ai-model-badge">{aiConfig.model}</span>}
          </div>
          <div className="ai-pop-head-actions">
            <button
              type="button"
              className="icon-btn ai-head-btn"
              data-role="ai-settings-btn"
              title="配置 AI 接口与 Token"
              onClick={() => {
                onClose();
                onOpenAiSettings();
              }}
            >
              <Settings size={14} />
            </button>
            <button
              type="button"
              className="icon-btn ai-head-btn"
              title="关闭 (Esc)"
              onClick={onClose}
            >
              <X size={14} />
            </button>
          </div>
        </div>

        {!configured ? (
          <div className="ai-unconfigured-box">
            <div className="ai-unconfigured-title">尚未配置 AI 服务 Token</div>
            <div className="ai-unconfigured-desc">
              填入 DeepSeek、OpenAI、通义千问、Kimi、智谱或 Ollama 本地接口后，即可选中文字一键润色、重写、精简与翻译。
            </div>
            <button
              type="button"
              className="btn-primary ai-cta-btn"
              data-role="ai-open-settings-cta"
              onClick={() => {
                onClose();
                onOpenAiSettings();
              }}
            >
              <Settings size={14} />
              前往配置 AI Token
            </button>
          </div>
        ) : mode === 'picker' ? (
          <>
            <div className="ai-sel-preview" data-role="ai-selection-preview">
              {hasSelection ? (
                <>
                  <strong>已选 {selection.text.length} 字：</strong>「{displaySnippet}」
                </>
              ) : (
                <span>未选中文字 · 可输入指令生成、总结全文或续写</span>
              )}
            </div>

            <form
              className="ai-custom-row"
              onSubmit={(e) => {
                e.preventDefault();
                void runAction('custom', customPrompt);
              }}
            >
              <input
                ref={customInputRef}
                type="text"
                className="ai-custom-input"
                data-role="ai-custom-input"
                placeholder={
                  hasSelection
                    ? '输入指令，如：改成更正式的语气、翻译成日语...'
                    : '输入你想让 AI 写的内容...'
                }
                value={customPrompt}
                onChange={(e) => setCustomPrompt(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && e.nativeEvent.isComposing) {
                    e.preventDefault();
                    return;
                  }
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    onClose();
                  }
                }}
              />
              <button
                type="submit"
                className="ai-custom-send"
                data-role="ai-custom-send"
                title="发送指令 (Enter)"
                disabled={!customPrompt.trim()}
              >
                <Send size={14} />
              </button>
            </form>

            <div className="ai-action-grid">
              {AI_ACTIONS.map((a) => {
                const disabled = a.requiresSelection && !hasSelection;
                return (
                  <button
                    key={a.id}
                    type="button"
                    className="ai-action-btn"
                    data-ai-action={a.id}
                    disabled={disabled}
                    title={disabled ? '请先在正文中选中一段文字' : a.description}
                    onClick={() => void runAction(a.id)}
                  >
                    <span className="ai-action-label">{a.label}</span>
                    <span className="ai-action-desc">{a.description}</span>
                  </button>
                );
              })}
            </div>
          </>
        ) : (
          <div className="ai-result-wrap">
            <div className="ai-stream-status">
              <div className="ai-status-left">
                {streaming ? (
                  <>
                    <Loader2 size={13} className="spin" />
                    <span>
                      {activeActionLabel} · {reasoning ? '深度思考中…' : '正在生成…'}
                    </span>
                  </>
                ) : errorText ? (
                  <>
                    <AlertCircle size={13} className="ai-err-ico" />
                    <span>{activeActionLabel} · 生成失败</span>
                  </>
                ) : (
                  <>
                    <Check size={13} className="ai-ok-ico" />
                    <span>
                      {activeActionLabel} · 已生成 {resultText.trim().length} 字
                    </span>
                  </>
                )}
              </div>
              {streaming && (
                <button
                  type="button"
                  className="ai-stop-btn"
                  data-role="ai-stop-btn"
                  onClick={stopGeneration}
                >
                  <Square size={10} fill="currentColor" />
                  <span>停止</span>
                </button>
              )}
            </div>

            {errorText && (
              <div className="ai-error-box" data-role="ai-error-box">
                <div className="ai-error-msg">{errorText}</div>
                <div className="ai-error-actions">
                  <button
                    type="button"
                    className="settings-inline-btn"
                    onClick={() => lastRun && void runAction(lastRun.action, lastRun.prompt)}
                  >
                    <RefreshCw size={12} />
                    重试
                  </button>
                  <button
                    type="button"
                    className="settings-inline-btn"
                    onClick={() => {
                      onClose();
                      onOpenAiSettings();
                    }}
                  >
                    <Settings size={12} />
                    检查 AI 配置
                  </button>
                </div>
              </div>
            )}

            {(resultText || streaming) && (
              <div ref={previewRef} className="ai-result-preview" data-role="ai-result-preview">
                {resultText || (reasoning ? '模型正在思考，请稍候…' : '等待响应…')}
              </div>
            )}

            <div className="ai-foot-actions">
              <div className="ai-foot-primary">
                {!streaming && resultText.trim() && (
                  <>
                    {hasSelection ? (
                      <>
                        <button
                          type="button"
                          className="btn-primary ai-foot-btn"
                          data-role="ai-apply-replace"
                          onClick={() => applyResult('replace')}
                        >
                          <Check size={13} />
                          替换选中内容
                        </button>
                        <button
                          type="button"
                          className="btn-secondary ai-foot-btn"
                          data-role="ai-apply-insert"
                          onClick={() => applyResult('insert')}
                        >
                          <ArrowDownToLine size={13} />
                          插入到下方
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        className="btn-primary ai-foot-btn"
                        data-role="ai-apply-insert"
                        onClick={() => applyResult('insert')}
                      >
                        <ArrowDownToLine size={13} />
                        插入到光标处
                      </button>
                    )}
                  </>
                )}
              </div>

              <div className="ai-foot-tools">
                {!streaming && resultText.trim() && (
                  <button
                    type="button"
                    className="icon-btn ai-head-btn"
                    data-role="ai-copy-btn"
                    title="复制结果"
                    onClick={() => void copyResult()}
                  >
                    <Copy size={14} />
                  </button>
                )}
                {!streaming && lastRun && (
                  <button
                    type="button"
                    className="icon-btn ai-head-btn"
                    data-role="ai-retry-btn"
                    title="重新生成"
                    onClick={() => void runAction(lastRun.action, lastRun.prompt)}
                  >
                    <RefreshCw size={14} />
                  </button>
                )}
                <button
                  type="button"
                  className="icon-btn ai-head-btn"
                  data-role="ai-back-btn"
                  title="返回指令列表"
                  onClick={() => {
                    stopGeneration();
                    setMode('picker');
                    setErrorText('');
                  }}
                >
                  <ArrowLeft size={14} />
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }
);

AiAssistantPopover.displayName = 'AiAssistantPopover';
