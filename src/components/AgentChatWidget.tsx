import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  MessageSquare,
  RefreshCw,
  Send,
  Share2,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Wrench,
} from 'lucide-react';
import type { AgentChatMessage, ChatTrialAction } from '../types';

interface Props {
  messages: AgentChatMessage[];
  busy: boolean;
  geminiConfigured: boolean;
  authorName: string;
  isMiniApp?: boolean;
  mode?: 'embedded' | 'fullscreen';
  onSend: (text: string) => Promise<void> | void;
  onReset: () => void;
  onCopyText: (key: string, value: string, label?: string) => Promise<void> | void;
  onShareUrl?: (url: string, text: string) => void;
  onApplyTrialAction?: (action: ChatTrialAction) => void;
  onHaptic?: (kind?: 'light' | 'medium' | 'success' | 'error') => void;
}

const NATURAL_STARTERS = [
  'Сделай 30-мин подписку под iPhone и обход белых списков РФ',
  'Проверь 5 серверов прямо сейчас и покажи реальный пинг',
  'Подбери топ-3 стабильных узла для 4K видео и игр',
  'Что сейчас происходит с пулом и источниками GitHub?',
];

export const AgentChatWidget: React.FC<Props> = ({
  messages,
  busy,
  geminiConfigured,
  authorName,
  isMiniApp,
  mode = 'embedded',
  onSend,
  onReset,
  onCopyText,
  onShareUrl,
  onApplyTrialAction,
  onHaptic,
}) => {
  const [draft, setDraft] = useState('');
  const [openThoughts, setOpenThoughts] = useState<Record<string, boolean>>({});
  const scrollEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    scrollEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, busy]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = draft.trim();
    if (!text || busy) return;
    setDraft('');
    await onSend(text);
  };

  const handlePickChip = (chip: string) => {
    if (busy) return;
    onHaptic?.('light');
    void onSend(chip);
  };

  const isFullscreen = mode === 'fullscreen';
  const lastAssistantIdx = messages.reduce(
    (acc, m, idx) => (m.role === 'assistant' && m.text ? idx : acc),
    -1
  );

  return (
    <div
      className={`notebook-card flex flex-col ${
        isFullscreen
          ? 'p-4 sm:p-5 min-h-[calc(100vh-11.5rem)] max-h-[calc(100vh-10rem)]'
          : 'p-5 min-h-[440px]'
      }`}
    >
      {/* Header */}
      <div className="pb-3 border-b border-[#174A83]/20 flex items-center justify-between gap-2 shrink-0">
        <div className="min-w-0">
          <h3 className="font-handwriting text-2xl font-bold text-[#174A83] flex items-center gap-2 truncate">
            <MessageSquare className="w-4 h-4 shrink-0" />
            <span>Чат с ИИ-инженером</span>
          </h3>
          <p className="font-mono text-[10px] text-[#252525]/60 truncate">
            Пишите свободно без /команд · помнит диалог · сам запускает задачи
            {isMiniApp ? ' · Mini App' : ''}
          </p>
        </div>
        <div className="flex items-center gap-2 font-mono text-[10px] shrink-0">
          <span
            className={`hidden sm:inline ${
              geminiConfigured ? 'text-[#397A55]' : 'text-[#C34438]'
            }`}
          >
            {geminiConfigured ? 'GEMINI READY' : 'KEY MISSING'}
          </span>
          <span className="text-[#252525]/55 truncate max-w-[90px]">{authorName}</span>
          {messages.length > 0 && (
            <button
              type="button"
              onClick={onReset}
              disabled={busy}
              title="Новый диалог (сбросить память)"
              className="inline-flex items-center gap-1 px-2 py-1 text-[#C34438] border border-[#C34438]/35 rounded hover:bg-[#C34438]/10 cursor-pointer disabled:opacity-40"
            >
              <Trash2 className="w-3 h-3" />
              <span className="hidden sm:inline">Новый</span>
            </button>
          )}
        </div>
      </div>

      {/* Messages area */}
      <div
        className={`flex-1 overflow-y-auto space-y-3 py-3 pr-1 ${
          isFullscreen ? '' : 'max-h-[320px]'
        }`}
      >
        {messages.length === 0 ? (
          <div className="py-3 space-y-3">
            <p className="font-notes text-sm text-[#252525]/80">
              Опишите задачу обычными словами — без жёстких команд. Агент поймёт устройство, уточнит детали при необходимости или сам проверит серверы, соберёт источники и выдаст ссылку.
            </p>
            <div className="space-y-1.5 font-mono text-[11px]">
              {NATURAL_STARTERS.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => handlePickChip(q)}
                  disabled={busy}
                  className="block w-full text-left px-3 py-2 border border-[#174A83]/25 bg-[#F4EBD8]/70 rounded hover:bg-[#174A83]/10 text-[#174A83] cursor-pointer disabled:opacity-40 leading-snug"
                >
                  {q}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((m, idx) => {
            const thoughtOpen = Boolean(openThoughts[m.id]);
            const showSuggestions =
              idx === lastAssistantIdx && !busy && Array.isArray(m.suggestions) && m.suggestions.length > 0;

            return (
              <div key={m.id} className="space-y-2">
                <div
                  className={`p-3 rounded border text-xs space-y-2 ${
                    m.role === 'user'
                      ? 'bg-[#174A83] text-[#F4EBD8] border-[#174A83] ml-6 sm:ml-10'
                      : m.role === 'error'
                      ? 'bg-[#C34438]/10 text-[#C34438] border-[#C34438]/40 mr-3 sm:mr-6'
                      : 'bg-[#F4EBD8] text-[#252525] border-[#174A83]/30 mr-3 sm:mr-6'
                  }`}
                >
                  {/* Live Progress Bar during analysis / tool execution */}
                  {m.role === 'assistant' && m.progress !== undefined && m.progress < 100 && (
                    <div className="space-y-1 pb-1 border-b border-[#174A83]/15">
                      <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-[#174A83]">
                        <span className="truncate">{m.progressStage || 'Выполняю задачу…'}</span>
                        <span className="tabular-nums shrink-0">{m.progress}%</span>
                      </div>
                      <div className="h-1.5 w-full bg-[#174A83]/15 rounded overflow-hidden">
                        <div
                          className="h-full bg-[#174A83] transition-all duration-200"
                          style={{ width: `${Math.min(100, Math.max(5, m.progress))}%` }}
                        />
                      </div>
                    </div>
                  )}

                  {/* Active / Completed Tool Badges */}
                  {m.tools && m.tools.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 font-mono text-[10px]">
                      {m.tools.map((t) => (
                        <span
                          key={t.name}
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded border ${
                            t.status === 'running'
                              ? 'border-[#E89A36] bg-[#E89A36]/15 text-[#9A5B09]'
                              : t.status === 'error'
                              ? 'border-[#C34438]/50 bg-[#C34438]/10 text-[#C34438]'
                              : 'border-[#397A55]/40 bg-[#397A55]/10 text-[#397A55]'
                          }`}
                        >
                          {t.status === 'running' ? (
                            <RefreshCw className="w-2.5 h-2.5 animate-spin" />
                          ) : t.status === 'done' ? (
                            <CheckCircle2 className="w-2.5 h-2.5" />
                          ) : (
                            <Wrench className="w-2.5 h-2.5" />
                          )}
                          <span>{t.label}</span>
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Collapsible Reasoning / Thoughts */}
                  {m.thought && (
                    <div className="border-b border-[#6B4C9A]/20 pb-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setOpenThoughts((prev) => ({ ...prev, [m.id]: !prev[m.id] }))
                        }
                        className="inline-flex items-center gap-1 font-mono text-[10px] text-[#6B4C9A] hover:underline cursor-pointer"
                      >
                        {thoughtOpen ? (
                          <ChevronDown className="w-3 h-3" />
                        ) : (
                          <ChevronRight className="w-3 h-3" />
                        )}
                        <span>Ход мыслей ИИ</span>
                      </button>
                      {thoughtOpen && (
                        <div className="mt-1 text-[10px] font-mono text-[#6B4C9A] whitespace-pre-wrap break-words">
                          {m.thought}
                        </div>
                      )}
                    </div>
                  )}

                  {/* Main Message Text */}
                  <div className="font-notes text-sm whitespace-pre-wrap break-words leading-snug">
                    {m.text || (busy ? 'Готовлю ответ…' : '')}
                  </div>

                  {/* Interactive Trial Subscription Action Card inside chat */}
                  {m.trialAction && (
                    <div className="border border-[#174A83]/35 bg-[#F8F3E9] p-2.5 rounded space-y-2 font-mono text-[11px]">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-[#174A83]">
                          Ключ готов · Код: {m.trialAction.shortCode}
                        </span>
                        <span className="text-[10px] text-[#252525]/65">
                          {m.trialAction.client !== 'auto' ? m.trialAction.client : m.trialAction.format} ·{' '}
                          {m.trialAction.pool === 'ru' ? 'РФ/белые списки' : 'весь пул'}
                        </span>
                      </div>
                      <div className="text-[10px] text-[#252525]/80 truncate" title={m.trialAction.url}>
                        {m.trialAction.url}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() =>
                            void onCopyText(
                              `chat_sub_${m.id}`,
                              m.trialAction!.url,
                              'Ссылка подписки из чата скопирована.'
                            )
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#174A83] text-[#F4EBD8] rounded text-[10px] cursor-pointer whitespace-nowrap"
                        >
                          <Copy className="w-3 h-3" />
                          Копировать ссылку
                        </button>
                        {onShareUrl && (
                          <button
                            type="button"
                            onClick={() =>
                              onShareUrl(
                                m.trialAction!.url,
                                `NEXUS VPN · 30-мин подписка (код: ${m.trialAction!.shortCode})`
                              )
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 border border-[#174A83]/40 text-[#174A83] rounded text-[10px] hover:bg-[#174A83]/10 cursor-pointer whitespace-nowrap"
                          >
                            <Share2 className="w-3 h-3" />
                            Поделиться
                          </button>
                        )}
                        {onApplyTrialAction && (
                          <button
                            type="button"
                            onClick={() => {
                              onHaptic?.('light');
                              onApplyTrialAction(m.trialAction!);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 border border-[#397A55]/50 text-[#397A55] rounded text-[10px] hover:bg-[#397A55]/10 cursor-pointer whitespace-nowrap"
                          >
                            <SlidersHorizontal className="w-3 h-3" />
                            В карточку QR
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {/* Interactive Top-3 AI Pick Cards inside chat */}
                  {m.recommendation && m.recommendation.recommendations.length > 0 && (
                    <div className="border border-[#174A83]/30 bg-[#F8F3E9] p-2.5 rounded space-y-1.5 font-mono text-[11px]">
                      <div className="flex items-center gap-1 font-semibold text-[#174A83]">
                        <Sparkles className="w-3 h-3" />
                        <span>Подобранные узлы ({m.recommendation.recommendations.length})</span>
                      </div>
                      <div className="space-y-1">
                        {m.recommendation.recommendations.map((rec, rIdx) => (
                          <div
                            key={rec.nodeId}
                            className="flex items-center justify-between gap-2 text-[10px] border-t border-[#174A83]/15 pt-1"
                          >
                            <span className="truncate text-[#252525]">
                              #{rIdx + 1} [{rec.node.protocol.toUpperCase()}] {rec.node.hostname}:{rec.node.port}{' '}
                              <span className="text-[#397A55]">
                                {rec.node.latencyMs > 0 ? `${rec.node.latencyMs}ms` : rec.node.probeStatus}
                              </span>
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                void onCopyText(
                                  `chat_rec_${m.id}_${rec.nodeId}`,
                                  `${rec.node.hostname}:${rec.node.port}`,
                                  'Адрес узла скопирован.'
                                )
                              }
                              className="text-[#174A83] underline shrink-0 cursor-pointer"
                            >
                              Копия
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Copy reply footer */}
                  {m.role === 'assistant' && m.text && (
                    <div className="flex justify-end pt-0.5">
                      <button
                        type="button"
                        onClick={() => void onCopyText(`chat_${m.id}`, m.text, 'Ответ ИИ скопирован.')}
                        className="text-[10px] font-mono text-[#174A83] underline cursor-pointer"
                      >
                        Копировать ответ
                      </button>
                    </div>
                  )}
                </div>

                {/* Clickable Clarifying / Follow-up Quick Chips */}
                {showSuggestions && (
                  <div className="flex flex-wrap gap-1.5 mr-3 sm:mr-6 font-mono text-[10px]">
                    {m.suggestions!.map((chip) => (
                      <button
                        key={chip}
                        type="button"
                        onClick={() => handlePickChip(chip)}
                        className="px-2.5 py-1 rounded border border-[#174A83]/35 bg-[#F8F3E9] text-[#174A83] hover:bg-[#174A83]/10 cursor-pointer text-left"
                      >
                        {chip}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })
        )}
        <div ref={scrollEndRef} />
      </div>

      {/* Input Form (16px font on mobile prevents iOS/Telegram WebView zoom) */}
      <form onSubmit={handleSubmit} className="pt-2.5 border-t border-[#174A83]/20 flex gap-2 shrink-0">
        <input
          type="text"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          enterKeyHint="send"
          placeholder="Напишите задачу обычными словами…"
          className="flex-1 min-w-0 px-3 py-2 text-base sm:text-xs font-mono bg-[#F4EBD8] border border-[#174A83]/40 rounded focus:outline-none focus:border-[#174A83]"
        />
        <button
          type="submit"
          disabled={busy || !draft.trim()}
          aria-label="Отправить сообщение"
          className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-mono bg-[#174A83] text-[#F4EBD8] rounded hover:bg-[#174A83]/90 disabled:opacity-40 cursor-pointer shrink-0"
        >
          {busy ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
        </button>
      </form>
    </div>
  );
};
