import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowUpDown,
  Bot,
  Check,
  Clock,
  Copy,
  Globe,
  Radio,
  RefreshCw,
  Search,
  Send,
  Server,
  Share2,
  Sparkles,
  Users,
  Zap,
} from 'lucide-react';
import { AntennaSchematic, CompassRose } from './NotebookSketch';
import { useToast } from './ToastContext';
import { AgentChatWidget } from './AgentChatWidget';
import {
  ALL_REAL_SOURCES,
  GLOBAL_GITHUB_SOURCES,
  RUSSIA_WHITELIST_SOURCES,
} from '../data/realSourcesCatalog';
import type {
  AgentChatMessage,
  AgentStreamEntry,
  AiNodeRecommendation,
  ChatTrialAction,
  LivePresenceUser,
  PublicServerItem,
  SchedulerStatus,
  TelegramStatus,
  TrialInfo,
} from '../types';

interface Props {
  country: { countryCode: string; countryName: string; detectedFrom: string } | null;
  trial: TrialInfo | null;
  servers: PublicServerItem[];
  scheduler: SchedulerStatus | null;
  onlineCount: number;
  presenceUsers: LivePresenceUser[];
  selfId: string | null;
  wsConnected: boolean;
  wsRttMs: number | null;
  agentEntries: AgentStreamEntry[];
  geminiConfigured: boolean;
  telegramStatus: TelegramStatus | null;
  authorName: string;
  chatMessages: AgentChatMessage[];
  chatBusy: boolean;
  onSendChat: (text: string) => Promise<void> | void;
  onResetChat: () => void;
  recommendation: AiNodeRecommendation | null;
  onRecommendationUpdated: (rec: AiNodeRecommendation | null) => void;
  pendingTrialFilter?: ChatTrialAction | null;
  onClearPendingTrialFilter?: () => void;
  isMiniApp?: boolean;
  miniAppPlatform?: string;
  onHaptic?: (kind?: 'light' | 'medium' | 'success' | 'error') => void;
  onShareUrl?: (url: string, text: string) => Promise<'telegram' | 'webshare' | 'clipboard' | 'failed'>;
  onRefreshTrial: () => Promise<void>;
  onRefreshOverview: () => Promise<void>;
  onServersUpdated: (nextServers: PublicServerItem[]) => void;
  onSendWsPing: () => void;
  onOpenAiChat?: () => void;
  onOpenTelegram: () => void;
  onOpenCabinet: () => void;
}

const ENTRY_LABELS: Record<AgentStreamEntry['kind'], { label: string; color: string }> = {
  thought: { label: 'РАЗМЫШЛЕНИЕ', color: 'text-[#6B4C9A]' },
  action: { label: 'ДЕЙСТВИЕ', color: 'text-[#174A83]' },
  result: { label: 'РЕЗУЛЬТАТ', color: 'text-[#397A55]' },
  error: { label: 'ОШИБКА', color: 'text-[#C34438]' },
  chat_user: { label: 'ВОПРОС', color: 'text-[#D97706]' },
  chat_ai: { label: 'ОТВЕТ ИИ', color: 'text-[#174A83]' },
  telegram: { label: 'TELEGRAM', color: 'text-[#0F766E]' },
};

const CLIENT_PRESETS = [
  { id: 'auto', label: 'Auto' },
  { id: 'v2rayng', label: 'v2rayNG' },
  { id: 'hiddify', label: 'Hiddify' },
  { id: 'clash', label: 'Clash Meta' },
  { id: 'sing-box', label: 'sing-box' },
  { id: 'shadowrocket', label: 'Shadowrocket' },
] as const;

const TRIAL_PROTOS = [
  { id: 'all', label: 'Все' },
  { id: 'vless', label: 'VLESS' },
  { id: 'trojan', label: 'Trojan' },
  { id: 'hysteria2', label: 'Hysteria2' },
  { id: 'vmess', label: 'VMess' },
  { id: 'shadowsocks', label: 'SS' },
] as const;

function formatCountdown(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${String(rem).padStart(2, '0')}`;
}

export const PublicHomeView: React.FC<Props> = ({
  country,
  trial,
  servers,
  scheduler,
  onlineCount,
  presenceUsers,
  selfId,
  wsConnected,
  wsRttMs,
  agentEntries,
  geminiConfigured,
  telegramStatus,
  authorName,
  chatMessages,
  chatBusy,
  onSendChat,
  onResetChat,
  recommendation,
  onRecommendationUpdated,
  pendingTrialFilter,
  onClearPendingTrialFilter,
  isMiniApp,
  miniAppPlatform,
  onHaptic,
  onShareUrl,
  onRefreshTrial,
  onRefreshOverview,
  onServersUpdated,
  onSendWsPing,
  onOpenAiChat,
  onOpenTelegram,
  onOpenCabinet,
}) => {
  const { pushToast } = useToast();

  // Improvement #1: Filtered Trial Subscription state
  const [clientPreset, setClientPreset] = useState<string>('auto');
  const [trialProto, setTrialProto] = useState<string>('all');
  const [trialRuOnly, setTrialRuOnly] = useState<boolean>(false);
  const [dynamicQr, setDynamicQr] = useState<string | null>(null);

  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number>(trial?.secondsRemaining ?? 0);
  const [httpRttMs, setHttpRttMs] = useState<number | null>(null);
  const [pinging, setPinging] = useState(false);

  // Improvement #2: Server search, filter, sort & sample probe
  const [srvSearch, setSrvSearch] = useState('');
  const [srvProto, setSrvProto] = useState<string>('all');
  const [srvStatus, setSrvStatus] = useState<'all' | 'verified' | 'reachable' | 'untested'>('all');
  const [srvRuOnly, setSrvRuOnly] = useState(false);
  const [srvSortAsc, setSrvSortAsc] = useState(true);
  const [probingSample, setProbingSample] = useState(false);

  // Agent stream filter
  const [streamFilter, setStreamFilter] = useState<'all' | 'thought' | 'action' | 'chat'>('all');

  // Improvement #7: AI Node Advisor
  const [advisorBusy, setAdvisorBusy] = useState(false);

  // Public GitHub sources catalog toggle
  const [catalogFilter, setCatalogFilter] = useState<'russia_whitelist' | 'global'>('russia_whitelist');
  const [catalogExpanded, setCatalogExpanded] = useState(false);

  // Apply trial subscription filter requested by AI chat card
  const applyChatTrialAction = useCallback(
    (action: ChatTrialAction) => {
      if (action.client && ['auto', 'v2rayng', 'hiddify', 'clash', 'sing-box', 'shadowrocket'].includes(action.client)) {
        setClientPreset(action.client);
      } else if (action.format === 'clash' || action.format === 'sing-box') {
        setClientPreset(action.format);
      } else {
        setClientPreset('auto');
      }
      setTrialProto(action.proto || 'all');
      setTrialRuOnly(action.pool === 'ru');
      pushToast('Фильтры из чата применены к пробной подписке и QR.', 'ok');
      window.setTimeout(() => {
        document.getElementById('sec-trial')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }, 60);
    },
    [pushToast]
  );

  useEffect(() => {
    if (!pendingTrialFilter) return;
    applyChatTrialAction(pendingTrialFilter);
    onClearPendingTrialFilter?.();
  }, [pendingTrialFilter, applyChatTrialAction, onClearPendingTrialFilter]);

  const measurePing = useCallback(async () => {
    setPinging(true);
    try {
      const t0 = performance.now();
      const res = await fetch(`/api/public/ping?ts=${Date.now()}`, { cache: 'no-store' });
      if (res.ok) {
        const rtt = Math.max(1, Math.round(performance.now() - t0));
        setHttpRttMs(rtt);
      }
      onSendWsPing();
    } catch {
      setHttpRttMs(null);
    } finally {
      setPinging(false);
    }
  }, [onSendWsPing]);

  useEffect(() => {
    void measurePing();
  }, [measurePing]);

  useEffect(() => {
    if (!trial) return;
    setSecondsLeft(trial.secondsRemaining);
  }, [trial]);

  // Real countdown timer that refreshes the server-rotated token at 00:00
  useEffect(() => {
    if (!trial) return;
    const expiresMs = new Date(trial.expiresAt).getTime();
    let refreshedForBucket = false;
    const timer = window.setInterval(() => {
      const rem = Math.max(0, Math.floor((expiresMs - Date.now()) / 1000));
      setSecondsLeft(rem);
      if (rem === 0 && !refreshedForBucket) {
        refreshedForBucket = true;
        void onRefreshTrial().then(() => {
          pushToast('30-минутная пробная ссылка автоматически обновлена.', 'info');
        });
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [trial, onRefreshTrial, pushToast]);

  const effectiveTrialUrl = useMemo(() => {
    if (!trial?.url) return '';
    const params = new URLSearchParams();
    if (clientPreset !== 'auto') params.set('client', clientPreset);
    if (trialProto !== 'all') params.set('proto', trialProto);
    if (trialRuOnly) params.set('pool', 'ru');
    const qs = params.toString();
    return qs ? `${trial.url}?${qs}` : trial.url;
  }, [trial?.url, clientPreset, trialProto, trialRuOnly]);

  // Regenerate QR dynamically when filtered URL differs from default
  useEffect(() => {
    if (!effectiveTrialUrl || !trial?.url) {
      setDynamicQr(null);
      return;
    }
    if (effectiveTrialUrl === trial.url) {
      setDynamicQr(null);
      return;
    }
    let cancelled = false;
    fetch(`/api/public/qr?text=${encodeURIComponent(effectiveTrialUrl)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (!cancelled && data?.qrDataUrl) setDynamicQr(data.qrDataUrl);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [effectiveTrialUrl, trial?.url]);

  const copyText = async (key: string, value: string, label?: string) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      onHaptic?.('success');
      pushToast(label || 'Скопировано в буфер обмена.', 'ok');
      window.setTimeout(() => setCopiedKey(null), 1800);
    } catch {
      onHaptic?.('error');
      pushToast('Не удалось получить доступ к буферу обмена.', 'err');
    }
  };

  const handleShareTrial = async () => {
    if (!effectiveTrialUrl) return;
    onHaptic?.('light');
    if (onShareUrl) {
      const via = await onShareUrl(
        effectiveTrialUrl,
        `NEXUS VPN · 30-мин пробная подписка (код: ${trial?.shortCode || '—'})`
      );
      if (via === 'clipboard') {
        pushToast('Ссылка скопирована для отправки.', 'ok');
      } else if (via === 'failed') {
        pushToast('Не удалось поделиться ссылкой.', 'err');
      }
      return;
    }
    await copyText('url', effectiveTrialUrl, 'Ссылка подписки скопирована.');
  };

  const scrollToSection = (sectionId: string) => {
    onHaptic?.('light');
    document.getElementById(sectionId)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleProbeSample = async () => {
    if (probingSample) return;
    onHaptic?.('light');
    setProbingSample(true);
    try {
      const res = await fetch('/api/public/probe-sample', { method: 'POST' });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Ошибка проверки серверов');
      if (Array.isArray(data.servers)) {
        onServersUpdated(data.servers);
      }
      const s = data.summary;
      onHaptic?.('success');
      pushToast(
        data.probed > 0 && s
          ? `Проверено ${data.probed} узлов: TLS OK ${s.tlsOk}, TCP OK ${s.tcpOk}, Offline ${s.offline}.`
          : 'Пул узлов пока пуст — соберите источники в кабинете.',
        'info'
      );
    } catch (err: any) {
      onHaptic?.('error');
      pushToast(err?.message || 'Ошибка сетевой проверки.', 'err');
    } finally {
      setProbingSample(false);
    }
  };

  const handleRunAdvisor = async () => {
    if (advisorBusy) return;
    onHaptic?.('light');
    setAdvisorBusy(true);
    try {
      const res = await fetch('/api/public/ai/recommend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          goal: trialRuOnly ? 'Устойчивое подключение и обход белых списков' : 'Минимальный пинг и стабильный TLS',
          protocol: trialProto,
          russiaFocused: trialRuOnly,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Не удалось подобрать узлы');
      onRecommendationUpdated(data as AiNodeRecommendation);
      onHaptic?.('success');
      pushToast(`Gemini подобрал ${(data.recommendations || []).length} узл(ов) из реального пула.`, 'ok');
    } catch (err: any) {
      onHaptic?.('error');
      pushToast(err?.message || 'Ошибка AI-подбора.', 'err');
    } finally {
      setAdvisorBusy(false);
    }
  };

  const filteredServers = useMemo(() => {
    const q = srvSearch.trim().toLowerCase();
    return servers
      .filter((s) => {
        if (srvProto !== 'all' && s.protocol !== srvProto) return false;
        if (srvRuOnly && !s.isRuPool) return false;
        if (srvStatus === 'verified' && s.probeStatus !== 'handshake_ok' && s.probeStatus !== 'tunnel_ok') return false;
        if (srvStatus === 'reachable' && s.probeStatus !== 'reachable') return false;
        if (srvStatus === 'untested' && s.probeStatus !== 'untested') return false;
        if (q) {
          return (
            s.hostname.toLowerCase().includes(q) ||
            (s.label || '').toLowerCase().includes(q) ||
            s.countryCode.toLowerCase().includes(q) ||
            s.protocol.toLowerCase().includes(q)
          );
        }
        return true;
      })
      .sort((a, b) => {
        const la = a.latencyMs > 0 ? a.latencyMs : 99999;
        const lb = b.latencyMs > 0 ? b.latencyMs : 99999;
        return srvSortAsc ? la - lb : lb - la;
      });
  }, [servers, srvSearch, srvProto, srvStatus, srvRuOnly, srvSortAsc]);

  const filteredEntries = useMemo(() => {
    if (streamFilter === 'all') return agentEntries;
    if (streamFilter === 'thought') return agentEntries.filter((e) => e.kind === 'thought');
    if (streamFilter === 'action') return agentEntries.filter((e) => e.kind === 'action' || e.kind === 'result' || e.kind === 'error' || e.kind === 'telegram');
    return agentEntries.filter((e) => e.kind === 'chat_user' || e.kind === 'chat_ai');
  }, [agentEntries, streamFilter]);

  return (
    <div className="space-y-5 sm:space-y-6">
      {/* Mobile / Telegram Mini App Quick-Jump Bar */}
      <div className="lg:hidden sticky top-14 z-20 -mx-4 px-4 py-2 bg-[#F4EBD8]/95 backdrop-blur-sm border-b border-[#174A83]/20 flex items-center gap-1.5 overflow-x-auto font-mono text-[11px]">
        <button
          onClick={() => scrollToSection('sec-trial')}
          className="px-2.5 py-1 rounded border border-[#174A83]/35 bg-[#F8F3E9] text-[#174A83] whitespace-nowrap shrink-0 cursor-pointer"
        >
          Подписка
        </button>
        <button
          onClick={() => scrollToSection('sec-agent')}
          className="px-2.5 py-1 rounded border border-[#174A83]/35 bg-[#F8F3E9] text-[#174A83] whitespace-nowrap shrink-0 cursor-pointer"
        >
          ИИ-агент
        </button>
        <button
          onClick={() => scrollToSection('sec-servers')}
          className="px-2.5 py-1 rounded border border-[#174A83]/35 bg-[#F8F3E9] text-[#174A83] whitespace-nowrap shrink-0 cursor-pointer"
        >
          Серверы ({servers.length})
        </button>
        <button
          onClick={() => scrollToSection('sec-catalog')}
          className="px-2.5 py-1 rounded border border-[#174A83]/35 bg-[#F8F3E9] text-[#174A83] whitespace-nowrap shrink-0 cursor-pointer"
        >
          Источники ({ALL_REAL_SOURCES.length})
        </button>
      </div>

      {/* Telegram Mini App Instant Action Strip */}
      {isMiniApp && (
        <section className="notebook-card-dashed px-4 py-3 flex flex-wrap items-center justify-between gap-2 font-mono text-xs">
          <div className="flex items-center gap-2 min-w-0">
            <Send className="w-3.5 h-3.5 text-[#174A83] shrink-0" />
            <span className="font-semibold text-[#174A83] truncate">
              Telegram Mini App · {authorName}
            </span>
            <span className="text-[10px] text-[#252525]/60 shrink-0">({miniAppPlatform || 'tg'})</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {onOpenAiChat && (
              <button
                onClick={() => {
                  onHaptic?.('light');
                  onOpenAiChat();
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#397A55] text-[#F4EBD8] rounded text-[11px] cursor-pointer whitespace-nowrap"
              >
                <Sparkles className="w-3 h-3" />
                ИИ-Чат
              </button>
            )}
            <button
              onClick={() => void copyText('mini_url', effectiveTrialUrl, 'Ссылка подписки скопирована.')}
              disabled={!effectiveTrialUrl}
              className="inline-flex items-center gap-1 px-2.5 py-1 bg-[#174A83] text-[#F4EBD8] rounded text-[11px] cursor-pointer whitespace-nowrap disabled:opacity-40"
            >
              <Copy className="w-3 h-3" />
              Ключ
            </button>
            <button
              onClick={() => void handleShareTrial()}
              disabled={!effectiveTrialUrl}
              className="inline-flex items-center gap-1 px-2.5 py-1 border border-[#174A83]/45 text-[#174A83] rounded text-[11px] hover:bg-[#174A83]/10 cursor-pointer whitespace-nowrap disabled:opacity-40"
            >
              <Share2 className="w-3 h-3" />
              Поделиться
            </button>
          </div>
        </section>
      )}

      {/* Hero & Live Telemetry Header */}
      <section className="notebook-card p-5 sm:p-6 space-y-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-[#174A83]/20 pb-4">
          <div className="space-y-1 max-w-2xl">
            <p className="font-script text-sm text-[#174A83]">Открытый диспетчерский лист · Кабинет необязателен</p>
            <h2 className="font-handwriting text-4xl sm:text-5xl font-bold text-[#174A83] leading-none">
              NEXUS VPN Intelligence
            </h2>
            <p className="font-notes text-sm text-[#252525]/80">
              Фильтруемая 30-минутная подписка, живой поток мыслей и действий ИИ-агента, реальные TCP/TLS пинги и совместные курсоры всех гостей онлайн.
            </p>
          </div>
          <div className="hidden sm:flex items-center gap-2 shrink-0">
            <AntennaSchematic className="w-14 h-14" />
            <CompassRose className="w-11 h-11" />
          </div>
        </div>

        {/* Crisp horizontal telemetry strip (zero pills) */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 font-mono text-xs">
          <div className="space-y-0.5">
            <div className="text-[#252525]/55 flex items-center gap-1.5">
              <Globe className="w-3.5 h-3.5 text-[#174A83]" />
              Ваша страна
            </div>
            <div className="text-sm font-semibold text-[#174A83]">
              {country ? `${country.countryName}${country.countryCode !== 'UNK' ? ` (${country.countryCode})` : ''}` : '—'}
            </div>
            <div className="text-[10px] text-[#252525]/55">
              {country?.detectedFrom === 'unavailable' ? 'Прокси не передал geo-заголовок' : `Заголовок: ${country?.detectedFrom || '—'}`}
            </div>
          </div>

          <div className="space-y-0.5">
            <div className="text-[#252525]/55 flex items-center gap-1.5">
              <Activity className="w-3.5 h-3.5 text-[#397A55]" />
              Пинг до сервера
            </div>
            <div className="text-sm font-semibold text-[#174A83] tabular-nums flex items-center gap-2">
              <span>{httpRttMs !== null ? `${httpRttMs} ms` : '—'}</span>
              {wsRttMs !== null && (
                <span className="text-[11px] font-normal text-[#252525]/60">WS {wsRttMs} ms</span>
              )}
            </div>
            <button
              onClick={() => void measurePing()}
              disabled={pinging}
              className="text-[10px] text-[#174A83] underline cursor-pointer disabled:opacity-50"
            >
              {pinging ? 'Измеряю…' : 'Измерить снова'}
            </button>
          </div>

          <div className="space-y-0.5">
            <div className="text-[#252525]/55 flex items-center gap-1.5">
              <Users className="w-3.5 h-3.5 text-[#C34438]" />
              На странице сейчас
            </div>
            <div className="text-sm font-semibold text-[#174A83] tabular-nums">
              {onlineCount} {onlineCount === 1 ? 'человек' : 'человек(а)'}
            </div>
            <div className="text-[10px] text-[#252525]/55">
              {wsConnected ? 'WebSocket активен · курсоры видны' : 'Переподключение WS…'}
            </div>
          </div>

          <div className="space-y-0.5">
            <div className="text-[#252525]/55 flex items-center gap-1.5">
              <Send className="w-3.5 h-3.5 text-[#0F766E]" />
              Бот и планировщик
            </div>
            <div className={`text-sm font-semibold ${telegramStatus?.configured ? 'text-[#397A55]' : 'text-[#C34438]'}`}>
              {telegramStatus?.configured ? (telegramStatus.botUsername ? `@${telegramStatus.botUsername}` : 'Polling OK') : 'TG NOT CONFIGURED'}
            </div>
            <div className="flex items-center gap-2 text-[10px] text-[#252525]/65">
              <button onClick={onOpenTelegram} className="text-[#174A83] underline cursor-pointer">
                Telegram
              </button>
              <span aria-hidden="true">·</span>
              <span>Фон: {scheduler?.active ? `каждые ${scheduler.intervalMinutes}м` : 'пауза'}</span>
            </div>
          </div>
        </div>
      </section>

      {/* 30-Minute Rotating Filtered Trial Subscription + Dynamic QR Code */}
      <section id="sec-trial" className="notebook-card p-5 sm:p-6 scroll-mt-28 lg:scroll-mt-20">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-center">
          <div className="md:col-span-8 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-script text-sm text-[#174A83]">Автоматическая ротация каждые 30 минут</p>
                <h3 className="font-handwriting text-3xl font-bold text-[#174A83]">
                  Пробная подписка (ссылка, фильтры и код)
                </h3>
              </div>
              <div className="flex items-center gap-2 font-mono text-sm text-[#C34438] font-semibold tabular-nums">
                <Clock className="w-4 h-4" />
                <span>смена через {formatCountdown(secondsLeft)}</span>
              </div>
            </div>

            <div className="flex flex-col sm:flex-row gap-3">
              <div className="border border-[#174A83]/40 bg-[#F4EBD8] px-4 py-2.5 rounded flex items-center justify-between gap-3 sm:w-56 shrink-0">
                <div>
                  <div className="font-mono text-[10px] text-[#252525]/60 uppercase">Код доступа</div>
                  <div className="font-mono text-xl font-bold tracking-widest text-[#174A83] tabular-nums">
                    {trial?.shortCode || '—'}
                  </div>
                </div>
                <button
                  onClick={() => void copyText('code', trial?.shortCode || '', 'Код подписки скопирован.')}
                  className="p-1.5 text-[#174A83] hover:bg-[#174A83]/10 rounded cursor-pointer"
                  title="Скопировать код"
                >
                  {copiedKey === 'code' ? <Check className="w-4 h-4 text-[#397A55]" /> : <Copy className="w-4 h-4" />}
                </button>
              </div>

              <div className="flex-1 min-w-0 border border-[#174A83]/40 bg-[#F4EBD8] px-3 py-2.5 rounded flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-mono text-[10px] text-[#252525]/60 uppercase">Ссылка подписки</div>
                  <div className="font-mono text-xs text-[#252525] truncate" title={effectiveTrialUrl}>
                    {effectiveTrialUrl || 'Генерация ссылки…'}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    onClick={() => void copyText('url', effectiveTrialUrl, 'Ссылка подписки скопирована.')}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-mono bg-[#174A83] text-[#F4EBD8] rounded hover:bg-[#174A83]/90 cursor-pointer shrink-0 whitespace-nowrap"
                  >
                    {copiedKey === 'url' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedKey === 'url' ? 'Скопировано' : 'Копировать'}
                  </button>
                  <button
                    onClick={() => void handleShareTrial()}
                    disabled={!effectiveTrialUrl}
                    className="p-1.5 border border-[#174A83]/40 text-[#174A83] rounded hover:bg-[#174A83]/10 cursor-pointer shrink-0 disabled:opacity-40"
                    title="Поделиться ссылкой"
                    aria-label="Поделиться ссылкой"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>

            {/* Client preset + Protocol + RU/Whitelist filter controls */}
            <div className="space-y-2.5 pt-1 font-mono text-[11px]">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[#252525]/60 mr-1">Клиент:</span>
                {CLIENT_PRESETS.map((c) => (
                  <button
                    key={c.id}
                    onClick={() => setClientPreset(c.id)}
                    className={`px-2.5 py-1 rounded border cursor-pointer whitespace-nowrap ${
                      clientPreset === c.id
                        ? 'bg-[#174A83] text-[#F4EBD8] border-[#174A83]'
                        : 'border-[#174A83]/30 text-[#174A83] hover:bg-[#174A83]/10'
                    }`}
                  >
                    {c.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[#252525]/60 mr-1">Протокол:</span>
                  {TRIAL_PROTOS.map((p) => (
                    <button
                      key={p.id}
                      onClick={() => setTrialProto(p.id)}
                      className={`px-2 py-0.5 rounded border cursor-pointer whitespace-nowrap ${
                        trialProto === p.id
                          ? 'bg-[#174A83] text-[#F4EBD8] border-[#174A83]'
                          : 'border-[#174A83]/30 text-[#174A83] hover:bg-[#174A83]/10'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                  <button
                    onClick={() => setTrialRuOnly((v) => !v)}
                    className={`ml-1 px-2.5 py-0.5 rounded border cursor-pointer whitespace-nowrap ${
                      trialRuOnly
                        ? 'bg-[#C34438] text-[#F4EBD8] border-[#C34438]'
                        : 'border-[#C34438]/40 text-[#C34438] hover:bg-[#C34438]/10'
                    }`}
                  >
                    {trialRuOnly ? '✓ РФ / Белые списки' : 'РФ / Белые списки'}
                  </button>
                </div>

                <div className="text-[#252525]/65">
                  {trial && trial.availableNodeCount > 0 ? (
                    <span>Пул: {trial.availableNodeCount} узлов · проверено: {trial.verifiedNodeCount}</span>
                  ) : (
                    <span className="text-[#C34438]">
                      Пул пуст —{' '}
                      <button onClick={onOpenCabinet} className="underline cursor-pointer">собрать в кабинете</button>
                    </span>
                  )}
                </div>
              </div>
            </div>
          </div>

          <div className="md:col-span-4 flex flex-col items-center justify-center gap-2 border-t md:border-t-0 md:border-l border-[#174A83]/20 pt-4 md:pt-0 md:pl-6">
            {dynamicQr || trial?.qrDataUrl ? (
              <img
                src={dynamicQr || trial?.qrDataUrl}
                alt="QR-код пробной подписки"
                className="w-40 h-40 border border-[#174A83]/30 p-1.5 bg-[#F4EBD8] rounded"
              />
            ) : (
              <div className="w-40 h-40 border border-dashed border-[#174A83]/30 flex items-center justify-center font-mono text-xs text-[#252525]/50">
                QR…
              </div>
            )}
            <span className="font-mono text-[10px] text-[#252525]/60 text-center">
              QR обновляется под выбранный клиент и фильтр
            </span>
          </div>
        </div>
      </section>

      {/* AI Smart Node Advisor Panel (Improvement #7) */}
      <section className="notebook-card p-5 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="font-handwriting text-2xl font-bold text-[#174A83] flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#174A83]" />
              Умный подбор лучших узлов (Gemini)
            </h3>
            <p className="font-mono text-[11px] text-[#252525]/65">
              Анализирует только реальные активные узлы из текущего пула (без вымышленных адресов) с учётом фильтров пробной подписки.
            </p>
          </div>
          <button
            onClick={() => void handleRunAdvisor()}
            disabled={advisorBusy || !geminiConfigured}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-mono bg-[#174A83] text-[#F4EBD8] rounded hover:bg-[#174A83]/90 disabled:opacity-40 cursor-pointer whitespace-nowrap shrink-0"
          >
            {advisorBusy ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
            {advisorBusy ? 'Анализирую пул…' : 'Подобрать топ-3 узла'}
          </button>
        </div>

        {!geminiConfigured && (
          <div className="font-mono text-[11px] text-[#C34438]">
            Для запуска AI-подбора добавьте GEMINI_API_KEY в Settings &gt; Secrets.
          </div>
        )}

        {recommendation && (
          <div className="border-t border-[#174A83]/20 pt-3 space-y-3">
            <p className="font-notes text-sm text-[#252525]">{recommendation.summary}</p>
            {recommendation.caveat && (
              <p className="font-mono text-[11px] text-[#C34438]">{recommendation.caveat}</p>
            )}
            {recommendation.recommendations.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {recommendation.recommendations.map((rec, idx) => (
                  <div
                    key={rec.nodeId}
                    className="border border-[#174A83]/30 bg-[#F4EBD8]/70 p-3 rounded space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2 font-mono text-xs">
                      <span className="font-semibold text-[#174A83]">
                        #{idx + 1} · {rec.node.protocol.toUpperCase()}
                      </span>
                      <span className="tabular-nums text-[#397A55]">
                        {rec.node.latencyMs > 0 ? `${rec.node.latencyMs} ms` : rec.node.probeStatus}
                      </span>
                    </div>
                    <div className="font-mono text-xs text-[#252525] truncate" title={`${rec.node.hostname}:${rec.node.port}`}>
                      {rec.node.hostname}:{rec.node.port}
                    </div>
                    <p className="font-notes text-xs text-[#252525]/80">{rec.reason}</p>
                    <button
                      onClick={() => void copyText(`rec_${rec.nodeId}`, `${rec.node.hostname}:${rec.node.port}`, 'Адрес узла скопирован.')}
                      className="text-[11px] font-mono text-[#174A83] underline cursor-pointer"
                    >
                      Копировать хост:порт
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Live AI Agent Thoughts/Actions + Persistent Streaming Chat */}
      <section id="sec-agent" className="grid grid-cols-1 lg:grid-cols-12 gap-6 scroll-mt-28 lg:scroll-mt-20">
        {/* Live Agent Reasoning Stream */}
        <div className="lg:col-span-7 notebook-card p-5 flex flex-col min-h-[420px]">
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-[#174A83]/20">
            <div>
              <h3 className="font-handwriting text-2xl font-bold text-[#174A83] flex items-center gap-2">
                <Radio className="w-4 h-4 text-[#C34438]" />
                Работа ИИ-агента в реальном времени
              </h3>
              <p className="font-mono text-[10px] text-[#252525]/60">
                Размышления Gemini, планировщик, пробы и события Telegram-бота
              </p>
            </div>
            <div className="flex items-center gap-1 font-mono text-[11px]">
              {([
                { id: 'all', label: 'Все' },
                { id: 'thought', label: 'Мысли' },
                { id: 'action', label: 'Действия' },
                { id: 'chat', label: 'Диалог' },
              ] as const).map((tab) => (
                <button
                  key={tab.id}
                  onClick={() => setStreamFilter(tab.id)}
                  className={`px-2 py-1 rounded cursor-pointer ${
                    streamFilter === tab.id
                      ? 'bg-[#174A83] text-[#F4EBD8]'
                      : 'text-[#174A83] hover:bg-[#174A83]/10'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="flex-1 overflow-y-auto max-h-[360px] divide-y divide-[#174A83]/15 mt-2 pr-1">
            {filteredEntries.length === 0 ? (
              <div className="py-12 text-center space-y-2">
                <Bot className="w-8 h-8 text-[#174A83]/40 mx-auto" />
                <p className="font-notes text-sm text-[#252525]/70">
                  В этой категории пока нет событий. Задайте вопрос ИИ справа или запустите проверку — события появятся здесь мгновенно.
                </p>
              </div>
            ) : (
              filteredEntries.map((entry) => {
                const style = ENTRY_LABELS[entry.kind] || ENTRY_LABELS.action;
                return (
                  <div key={entry.id} className="py-3 space-y-1">
                    <div className="flex items-center justify-between gap-2 font-mono text-[10px]">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className={`font-semibold shrink-0 ${style.color}`}>{style.label}</span>
                        <span className="text-[#252525]/55 truncate">{entry.agent}</span>
                      </div>
                      <span className="text-[#252525]/50 tabular-nums shrink-0">
                        {new Date(entry.timestamp).toLocaleTimeString()}
                      </span>
                    </div>
                    <div className="font-notes text-sm font-medium text-[#174A83]">{entry.title}</div>
                    <p className="font-notes text-sm text-[#252525]/85 whitespace-pre-wrap break-words leading-snug">
                      {entry.message}
                    </p>
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Interactive Conversational AI Agent Chat */}
        <div className="lg:col-span-5">
          <AgentChatWidget
            messages={chatMessages}
            busy={chatBusy}
            geminiConfigured={geminiConfigured}
            authorName={authorName}
            isMiniApp={isMiniApp}
            mode="embedded"
            onSend={onSendChat}
            onReset={onResetChat}
            onCopyText={copyText}
            onShareUrl={
              onShareUrl
                ? (url, text) => {
                    void onShareUrl(url, text);
                  }
                : undefined
            }
            onApplyTrialAction={applyChatTrialAction}
            onHaptic={onHaptic}
          />
        </div>
      </section>

      {/* Servers & Real Pings with Live Search, Filter, Sort & Batch Probe (Improvement #2) */}
      <section id="sec-servers" className="grid grid-cols-1 lg:grid-cols-12 gap-6 scroll-mt-28 lg:scroll-mt-20">
        <div className="lg:col-span-8 notebook-card p-5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-handwriting text-2xl font-bold text-[#174A83] flex items-center gap-2">
              <Server className="w-4 h-4" />
              Серверы и реальные пинги ({filteredServers.length})
            </h3>
            <div className="flex flex-wrap items-center gap-2">
              <button
                onClick={() => void handleProbeSample()}
                disabled={probingSample || servers.length === 0}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-mono border border-[#397A55] text-[#397A55] rounded hover:bg-[#397A55] hover:text-[#F4EBD8] disabled:opacity-40 cursor-pointer whitespace-nowrap"
              >
                <Zap className={`w-3.5 h-3.5 ${probingSample ? 'animate-pulse' : ''}`} />
                {probingSample ? 'Проверяю…' : 'Проверить 5 узлов'}
              </button>
              <button
                onClick={() => {
                  void onRefreshOverview();
                  void measurePing();
                }}
                className="inline-flex items-center gap-1 text-xs font-mono text-[#174A83] underline cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
                Обновить
              </button>
            </div>
          </div>

          {/* Search & Filter Toolbar */}
          <div className="flex flex-col sm:flex-row gap-2 font-mono text-xs">
            <div className="relative flex-1 min-w-0">
              <Search className="w-3.5 h-3.5 text-[#174A83]/60 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                value={srvSearch}
                onChange={(e) => setSrvSearch(e.target.value)}
                placeholder="Поиск по хосту, стране, метке…"
                className="w-full pl-8 pr-3 py-1.5 bg-[#F4EBD8] border border-[#174A83]/35 rounded focus:outline-none focus:border-[#174A83]"
              />
            </div>
            <select
              value={srvProto}
              onChange={(e) => setSrvProto(e.target.value)}
              className="px-2.5 py-1.5 bg-[#F4EBD8] border border-[#174A83]/35 rounded"
            >
              <option value="all">Все протоколы</option>
              <option value="vless">VLESS</option>
              <option value="trojan">Trojan</option>
              <option value="hysteria2">Hysteria2</option>
              <option value="vmess">VMess</option>
              <option value="shadowsocks">Shadowsocks</option>
            </select>
            <select
              value={srvStatus}
              onChange={(e) => setSrvStatus(e.target.value as any)}
              className="px-2.5 py-1.5 bg-[#F4EBD8] border border-[#174A83]/35 rounded"
            >
              <option value="all">Все статусы</option>
              <option value="verified">TLS OK</option>
              <option value="reachable">TCP OK</option>
              <option value="untested">Не проверен</option>
            </select>
            <button
              onClick={() => setSrvRuOnly((v) => !v)}
              className={`px-2.5 py-1.5 rounded border cursor-pointer whitespace-nowrap ${
                srvRuOnly
                  ? 'bg-[#C34438] text-[#F4EBD8] border-[#C34438]'
                  : 'border-[#C34438]/40 text-[#C34438] hover:bg-[#C34438]/10'
              }`}
            >
              {srvRuOnly ? '✓ RU-пул' : 'RU-пул'}
            </button>
          </div>

          <div className="overflow-x-auto max-h-[380px] overflow-y-auto">
            <table className="w-full text-left border-collapse font-mono text-xs">
              <thead>
                <tr className="border-b border-[#174A83]/30 text-[#174A83]">
                  <th className="py-2 px-2">Протокол</th>
                  <th className="py-2 px-2">Хост / узел</th>
                  <th className="py-2 px-2">Страна</th>
                  <th className="py-2 px-2">Статус</th>
                  <th className="py-2 px-2 text-right">
                    <button
                      onClick={() => setSrvSortAsc((v) => !v)}
                      className="inline-flex items-center gap-1 hover:underline cursor-pointer"
                    >
                      Пинг
                      <ArrowUpDown className="w-3 h-3" />
                    </button>
                  </th>
                  <th className="py-2 px-1 text-right" />
                </tr>
              </thead>
              <tbody className="divide-y divide-[#174A83]/15">
                <tr>
                  <td className="py-2 px-2 font-semibold text-[#174A83]">HTTPS/WS</td>
                  <td className="py-2 px-2">NEXUS Control API (текущий сервер)</td>
                  <td className="py-2 px-2">CLOUD</td>
                  <td className="py-2 px-2 text-[#397A55]">online</td>
                  <td className="py-2 px-2 text-right tabular-nums font-semibold">
                    {httpRttMs !== null ? `${httpRttMs} ms` : '—'}
                  </td>
                  <td className="py-2 px-1" />
                </tr>
                {filteredServers.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-6 px-2 text-center font-notes text-sm text-[#252525]/60">
                      {servers.length === 0
                        ? 'VPN-узлы пока не добавлены в серверный пул. Реальные серверы появятся после сбора источников.'
                        : 'По заданным фильтрам серверы не найдены.'}
                    </td>
                  </tr>
                ) : (
                  filteredServers.map((srv) => (
                    <tr key={srv.id} className="hover:bg-[#E89A36]/10">
                      <td className="py-2 px-2 uppercase font-semibold">{srv.protocol}</td>
                      <td className="py-2 px-2 truncate max-w-[200px]" title={`${srv.hostname}:${srv.port}`}>
                        {srv.label || `${srv.hostname}:${srv.port}`}
                      </td>
                      <td className="py-2 px-2">
                        {srv.countryCode}
                        {srv.geoConfidence === 'inferred_label' && (
                          <span className="text-[10px] text-[#252525]/45 ml-1">~</span>
                        )}
                      </td>
                      <td
                        className={`py-2 px-2 ${
                          srv.probeStatus === 'handshake_ok' || srv.probeStatus === 'tunnel_ok'
                            ? 'text-[#397A55]'
                            : srv.probeStatus === 'reachable'
                            ? 'text-[#174A83]'
                            : srv.probeStatus === 'offline'
                            ? 'text-[#C34438]'
                            : 'text-[#252525]/60'
                        }`}
                      >
                        {srv.probeStatus}
                      </td>
                      <td className="py-2 px-2 text-right tabular-nums">
                        {srv.latencyMs > 0 ? `${srv.latencyMs} ms` : '—'}
                      </td>
                      <td className="py-2 px-1 text-right">
                        <button
                          onClick={() =>
                            void copyText(`srv_${srv.id}`, `${srv.hostname}:${srv.port}`, `Скопировано ${srv.hostname}:${srv.port}`)
                          }
                          className="p-1 text-[#174A83] hover:bg-[#174A83]/10 rounded cursor-pointer"
                          title="Скопировать host:port"
                        >
                          {copiedKey === `srv_${srv.id}` ? (
                            <Check className="w-3.5 h-3.5 text-[#397A55]" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Online visitors & cursors legend */}
        <div className="lg:col-span-4 notebook-card p-5 space-y-3">
          <h3 className="font-handwriting text-2xl font-bold text-[#174A83] flex items-center gap-2">
            <Users className="w-4 h-4" />
            Гости на странице ({onlineCount})
          </h3>
          <p className="font-notes text-xs text-[#252525]/70">
            Двигайте мышь — все открывшие страницу видят курсоры друг друга в реальном времени через WebSocket.
          </p>
          <div className="divide-y divide-[#174A83]/15 max-h-[300px] overflow-y-auto font-mono text-xs">
            {presenceUsers.map((u) => (
              <div key={u.id} className="py-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: u.color }}
                  />
                  <span className="truncate font-medium text-[#252525]">
                    {u.displayName}
                    {u.id === selfId ? ' (вы)' : ''}
                  </span>
                </div>
                <span className="text-[10px] text-[#252525]/60 shrink-0">
                  {u.countryCode !== 'UNK' ? u.countryCode : '—'}
                  {u.authType === 'telegram' ? ' · TG' : u.authType === 'google' ? ' · G' : ''}
                </span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Verified Real GitHub Sources Catalog (Public Preview) */}
      <section id="sec-catalog" className="notebook-card p-5 space-y-4 scroll-mt-28 lg:scroll-mt-20">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <p className="font-script text-sm text-[#174A83]">Открытые списки (HTTP 200 проверены)</p>
            <h3 className="font-handwriting text-2xl font-bold text-[#174A83]">
              Каталог реальных источников GitHub ({ALL_REAL_SOURCES.length})
            </h3>
            <p className="font-mono text-[11px] text-[#252525]/65">
              {RUSSIA_WHITELIST_SOURCES.length} для РФ и обхода белых списков · {GLOBAL_GITHUB_SOURCES.length} глобальных
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 font-mono text-xs">
            <button
              onClick={() => setCatalogFilter('russia_whitelist')}
              className={`px-3 py-1 rounded border cursor-pointer ${
                catalogFilter === 'russia_whitelist'
                  ? 'bg-[#C34438] text-[#F4EBD8] border-[#C34438]'
                  : 'border-[#C34438]/40 text-[#C34438] hover:bg-[#C34438]/10'
              }`}
            >
              РФ / Белые списки ({RUSSIA_WHITELIST_SOURCES.length})
            </button>
            <button
              onClick={() => setCatalogFilter('global')}
              className={`px-3 py-1 rounded border cursor-pointer ${
                catalogFilter === 'global'
                  ? 'bg-[#174A83] text-[#F4EBD8] border-[#174A83]'
                  : 'border-[#174A83]/40 text-[#174A83] hover:bg-[#174A83]/10'
              }`}
            >
              Global ({GLOBAL_GITHUB_SOURCES.length})
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 font-mono text-xs">
          {(catalogFilter === 'russia_whitelist' ? RUSSIA_WHITELIST_SOURCES : GLOBAL_GITHUB_SOURCES)
            .slice(0, catalogExpanded ? 50 : 9)
            .map((entry) => (
              <a
                key={entry.id}
                href={entry.url}
                target="_blank"
                rel="noopener noreferrer"
                className="border border-[#174A83]/25 bg-[#F4EBD8]/70 p-3 rounded hover:border-[#174A83] transition-colors space-y-1 block"
              >
                <div className="font-semibold text-[#174A83] truncate">{entry.name}</div>
                <div className="font-notes text-xs text-[#252525]/80 line-clamp-2">{entry.description}</div>
                <div className="text-[10px] text-[#252525]/50 truncate">{entry.repo}</div>
              </a>
            ))}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 font-mono text-xs">
          <button
            onClick={() => setCatalogExpanded((prev) => !prev)}
            className="text-[#174A83] underline cursor-pointer"
          >
            {catalogExpanded
              ? 'Свернуть список'
              : `Показать все ${catalogFilter === 'russia_whitelist' ? RUSSIA_WHITELIST_SOURCES.length : GLOBAL_GITHUB_SOURCES.length} источников`}
          </button>
          <button
            onClick={onOpenCabinet}
            className="text-[#174A83] underline cursor-pointer"
          >
            Импортировать и собрать в кабинете →
          </button>
        </div>
      </section>
    </div>
  );
};
