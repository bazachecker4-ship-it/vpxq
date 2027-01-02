import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowUpDown,
  Bot,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Download,
  ExternalLink,
  Eye,
  Gauge,
  Globe,
  MousePointer2,
  Radio,
  RefreshCw,
  Search,
  Send,
  Server,
  Share2,
  SlidersHorizontal,
  Sparkles,
  Users,
  Zap,
} from 'lucide-react';
import {
  AntennaSchematic,
  CompassRose,
  HandDrawnArrow,
  InkStampSeal,
  NotebookRuleDivider,
  PaperClipCorner,
  RuShieldSketch,
} from './NotebookSketch';
import { useToast } from './ToastContext';
import { HandNotation } from './HandNotation';
import { NodeLatencySparkline } from './NodeLatencySparkline';
import { LazyOnView } from './LazyOnView';
import { lazyWithRetry } from '../lib/lazyPreload';
import { formatRuCount } from '../utils/ruFormat';
import type { CatalogSourceEntry } from '../data/realSourcesCatalog';

const BandwidthProbePanel = lazyWithRetry(() =>
  import('./BandwidthProbePanel').then((m) => ({ default: m.BandwidthProbePanel }))
);
const AgentChatWidget = lazyWithRetry(() =>
  import('./AgentChatWidget').then((m) => ({ default: m.AgentChatWidget }))
);
const WorkerGovernorPanel = lazyWithRetry(() =>
  import('./WorkerGovernorPanel').then((m) => ({ default: m.WorkerGovernorPanel }))
);
const MarginScratchpad = lazyWithRetry(() =>
  import('./MarginScratchpad').then((m) => ({ default: m.MarginScratchpad }))
);
import type {
  AgentChatMessage,
  AgentStreamEntry,
  AiNodeRecommendation,
  ChatTrialAction,
  CurationPolicy,
  LivePresenceUser,
  PublicServerItem,
  PublicTunnelStatus,
  SchedulerStatus,
  TelegramStatus,
  TrialInfo,
  TrialPreviewResponse,
} from '../types';

interface Props {
  country: { countryCode: string; countryName: string; detectedFrom: string } | null;
  selectedCountry?: string;
  onSelectCountry?: (code: string) => void;
  trial: TrialInfo | null;
  liveSubUrl?: string;
  curationPolicy?: CurationPolicy | null;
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
  tunnelStatus?: PublicTunnelStatus | null;
  tunnelBusy?: boolean;
  onRestartTunnel?: (provider?: 'localtunnel' | 'localhost.run') => Promise<void>;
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
  cursorsEnabled?: boolean;
  onToggleCursors?: () => void;
  onSendCursorWave?: () => void;
  onOpenAiChat?: () => void;
  onOpenTelegram: () => void;
  onOpenCabinet: () => void;
  onOpenMiniBrowser?: (url?: string) => void;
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
  { id: 'auto', label: 'Авто (User-Agent)' },
  { id: 'v2rayng', label: 'v2rayNG' },
  { id: 'hiddify', label: 'Hiddify' },
  { id: 'clash', label: 'Clash Meta' },
  { id: 'sing-box', label: 'sing-box' },
  { id: 'shadowrocket', label: 'Shadowrocket' },
] as const;

const POOL_MODES = [
  { id: 'smart_country', label: 'По стране + TLS OK' },
  { id: 'smart_ru', label: 'Умный РФ + WL' },
  { id: 'ru', label: 'Только РФ / WL' },
  { id: 'tls_only', label: 'Только TLS OK' },
  { id: 'all', label: 'Весь пул' },
] as const;

const COUNTRY_OPTIONS = [
  { code: 'AUTO', label: 'Авто' },
  { code: 'RU', label: 'RU' },
  { code: 'DE', label: 'DE' },
  { code: 'NL', label: 'NL' },
  { code: 'FI', label: 'FI' },
  { code: 'KZ', label: 'KZ' },
  { code: 'TR', label: 'TR' },
  { code: 'US', label: 'US' },
  { code: 'GB', label: 'GB' },
  { code: 'FR', label: 'FR' },
  { code: 'PL', label: 'PL' },
  { code: 'UA', label: 'UA' },
  { code: 'JP', label: 'JP' },
  { code: 'SG', label: 'SG' },
  { code: 'ALL', label: 'Все' },
] as const;

const FORMAT_MODES = [
  { id: 'auto', label: 'Авто' },
  { id: 'base64', label: 'Base64' },
  { id: 'clash', label: 'Clash YAML' },
  { id: 'sing-box', label: 'sing-box JSON' },
  { id: 'raw', label: 'Raw URI' },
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
  selectedCountry = 'AUTO',
  onSelectCountry,
  trial,
  liveSubUrl = '',
  curationPolicy = null,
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
  tunnelStatus = null,
  tunnelBusy = false,
  onRestartTunnel,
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
  cursorsEnabled = true,
  onToggleCursors,
  onSendCursorWave,
  onOpenAiChat,
  onOpenTelegram,
  onOpenCabinet,
  onOpenMiniBrowser,
}) => {
  const { pushToast } = useToast();

  // Filtered & Country-Aware Live / 30-min Subscription state
  const [linkMode, setLinkMode] = useState<'live' | 'trial'>('live');
  const [clientPreset, setClientPreset] = useState<string>('auto');
  const [formatOverride, setFormatOverride] = useState<string>('auto');
  const [trialProto, setTrialProto] = useState<string>('all');
  const [poolMode, setPoolMode] = useState<'smart_country' | 'smart_ru' | 'ru' | 'tls_only' | 'all'>('smart_country');
  const [subLimit, setSubLimit] = useState<number>(30);
  const [customSubName, setCustomSubName] = useState<string>('');
  const [dynamicQr, setDynamicQr] = useState<string | null>(null);
  const [previewOpen, setPreviewOpen] = useState<boolean>(false);
  const [previewData, setPreviewData] = useState<TrialPreviewResponse | null>(null);
  const [previewBusy, setPreviewBusy] = useState<boolean>(false);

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

  // Bandwidth Probe state
  const [bwNodeId, setBwNodeId] = useState<string>('');
  const [bwNonce, setBwNonce] = useState<number>(0);
  const [bwForceMount, setBwForceMount] = useState(false);
  const bwSectionRef = useRef<HTMLElement | null>(null);

  // Lazily loaded GitHub sources catalog (keeps 56 KB off initial boot path)
  const [catalogData, setCatalogData] = useState<{
    all: CatalogSourceEntry[];
    global: CatalogSourceEntry[];
    russia: CatalogSourceEntry[];
  } | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);

  const ensureCatalogLoaded = useCallback(() => {
    if (catalogData || catalogLoading) return;
    setCatalogLoading(true);
    import('../data/realSourcesCatalog')
      .then((m) => {
        setCatalogData({
          all: m.ALL_REAL_SOURCES,
          global: m.GLOBAL_GITHUB_SOURCES,
          russia: m.RUSSIA_WHITELIST_SOURCES,
        });
      })
      .catch(() => {})
      .finally(() => setCatalogLoading(false));
  }, [catalogData, catalogLoading]);

  const launchBandwidthProbeFor = useCallback((nodeId: string) => {
    setBwForceMount(true);
    setBwNodeId(nodeId);
    setBwNonce((n) => n + 1);
    onHaptic?.('light');
    window.setTimeout(() => {
      bwSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 50);
  }, [onHaptic]);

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
      if (action.format && ['auto', 'base64', 'clash', 'sing-box', 'raw'].includes(action.format)) {
        setFormatOverride(action.format);
      } else {
        setFormatOverride('auto');
      }
      setTrialProto(action.proto || 'all');
      if (action.pool === 'ru') setPoolMode('ru');
      else if (action.pool === 'all') setPoolMode('all');
      else if (action.pool === 'tls_only') setPoolMode('tls_only');
      else if (action.pool === 'smart_ru') setPoolMode('smart_ru');
      else setPoolMode('smart_country');

      pushToast('Фильтры из чата применены к подписке и QR.', 'ok');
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

  // Initial RTT is already measured over the open WebSocket; skip extra startup HTTP ping burst.
  useEffect(() => {
    if (wsRttMs !== null && httpRttMs === null) {
      setHttpRttMs(wsRttMs);
    }
  }, [wsRttMs, httpRttMs]);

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

  const effectiveCountryParam = useMemo(() => {
    if (selectedCountry && selectedCountry !== 'AUTO') return selectedCountry;
    if (country?.countryCode && country.countryCode !== 'UNK') return country.countryCode;
    return '';
  }, [selectedCountry, country?.countryCode]);

  const effectiveTrialUrl = useMemo(() => {
    const baseTarget = linkMode === 'live'
      ? liveSubUrl || (typeof window !== 'undefined' ? `${window.location.origin}/sub/live` : '')
      : trial?.url || '';
    if (!baseTarget) return '';
    const params = new URLSearchParams();
    if (effectiveCountryParam && effectiveCountryParam !== 'ALL') params.set('country', effectiveCountryParam);
    if (clientPreset !== 'auto') params.set('client', clientPreset);
    if (formatOverride !== 'auto') params.set('format', formatOverride);
    if (trialProto !== 'all') params.set('proto', trialProto);
    if (poolMode !== 'smart_country') params.set('pool', poolMode);
    if (subLimit !== 30) params.set('limit', String(subLimit));
    if (customSubName.trim()) params.set('name', customSubName.trim());
    const qs = params.toString();
    return qs ? `${baseTarget}?${qs}` : baseTarget;
  }, [linkMode, liveSubUrl, trial?.url, effectiveCountryParam, clientPreset, formatOverride, trialProto, poolMode, subLimit, customSubName]);

  const isPreviewProxyHost = useMemo(() => {
    try {
      const host = new URL(effectiveTrialUrl).hostname;
      return host.startsWith('ais-dev-') || host.startsWith('ais-pre-');
    } catch {
      return false;
    }
  }, [effectiveTrialUrl]);

  const isTunnelDomain = useMemo(() => {
    try {
      const host = new URL(effectiveTrialUrl).hostname.toLowerCase();
      return (
        host.endsWith('.loca.lt') ||
        host.endsWith('.localtunnel.me') ||
        host.endsWith('.lhr.life') ||
        host.endsWith('.localhost.run')
      );
    } catch {
      return false;
    }
  }, [effectiveTrialUrl]);

  const fetchDirectSubContent = useCallback(async () => {
    const params = new URLSearchParams();
    if (effectiveCountryParam) params.set('country', effectiveCountryParam);
    if (linkMode === 'live') params.set('mode', 'live');
    if (clientPreset !== 'auto') params.set('client', clientPreset);
    if (formatOverride !== 'auto') params.set('format', formatOverride);
    if (trialProto !== 'all') params.set('proto', trialProto);
    params.set('pool', poolMode);
    params.set('limit', String(subLimit));
    if (customSubName.trim()) params.set('name', customSubName.trim());
    const res = await fetch(`/api/public/trial/content?${params.toString()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await res.json()) as {
      data: string;
      decodedText: string;
      contentType: string;
      resolvedFormat: string;
      countryCode?: string;
      filename: string;
      nodeCount: number;
      tlsOkCount: number;
      ruPoolCount: number;
      fallbackApplied: string | null;
    };
  }, [effectiveCountryParam, linkMode, clientPreset, formatOverride, trialProto, poolMode, subLimit, customSubName]);

  const handleCopyDirectConfigs = useCallback(async () => {
    try {
      const payload = await fetchDirectSubContent();
      if (!payload.nodeCount) {
        pushToast('В пуле пока нет активных узлов для экспорта.', 'err');
        return;
      }
      const textToCopy =
        payload.resolvedFormat === 'clash' || payload.resolvedFormat === 'sing-box'
          ? payload.data
          : payload.decodedText;
      await navigator.clipboard.writeText(textToCopy);
      setCopiedKey('direct_configs');
      onHaptic?.('success');
      pushToast(
        `Скопировано конфигов: ${payload.nodeCount} (${payload.resolvedFormat}). Можно импортировать из буфера обмена!`,
        'ok'
      );
      window.setTimeout(() => setCopiedKey(null), 2000);
    } catch {
      onHaptic?.('error');
      pushToast('Не удалось получить конфигурации для копирования.', 'err');
    }
  }, [fetchDirectSubContent, onHaptic, pushToast]);

  const handleDownloadSubFile = useCallback(async () => {
    try {
      const payload = await fetchDirectSubContent();
      if (!payload.nodeCount) {
        pushToast('В пуле пока нет активных узлов для скачивания.', 'err');
        return;
      }
      const blob = new Blob([payload.data], { type: payload.contentType || 'text/plain;charset=utf-8' });
      const blobUrl = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = blobUrl;
      a.download = payload.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(blobUrl);
      onHaptic?.('success');
      pushToast(`Файл ${payload.filename} сохранён (${payload.nodeCount} узлов).`, 'ok');
    } catch {
      onHaptic?.('error');
      pushToast('Не удалось скачать файл подписки.', 'err');
    }
  }, [fetchDirectSubContent, onHaptic, pushToast]);

  const loadSubscriptionPreview = useCallback(async () => {
    setPreviewBusy(true);
    try {
      const params = new URLSearchParams();
      if (effectiveCountryParam) params.set('country', effectiveCountryParam);
      if (linkMode === 'live') params.set('mode', 'live');
      if (clientPreset !== 'auto') params.set('client', clientPreset);
      if (formatOverride !== 'auto') params.set('format', formatOverride);
      if (trialProto !== 'all') params.set('proto', trialProto);
      params.set('pool', poolMode);
      params.set('limit', String(subLimit));
      if (customSubName.trim()) params.set('name', customSubName.trim());
      const res = await fetch(`/api/public/trial/preview?${params.toString()}`, { cache: 'no-store' });
      if (res.ok) {
        const data = (await res.json()) as TrialPreviewResponse;
        setPreviewData(data);
      }
    } catch {
      // keep existing preview state on network glitch
    } finally {
      setPreviewBusy(false);
    }
  }, [effectiveCountryParam, linkMode, clientPreset, formatOverride, trialProto, poolMode, subLimit, customSubName]);

  useEffect(() => {
    if (!previewOpen) return;
    void loadSubscriptionPreview();
  }, [previewOpen, loadSubscriptionPreview]);

  // Regenerate QR dynamically when filtered URL differs from default (debounced)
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
    const timer = window.setTimeout(() => {
      fetch(`/api/public/qr?text=${encodeURIComponent(effectiveTrialUrl)}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((data) => {
          if (!cancelled && data?.qrDataUrl) setDynamicQr(data.qrDataUrl);
        })
        .catch(() => {});
    }, 300);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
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
          ? `Проверено ${formatRuCount(data.probed, 'узел', 'узла', 'узлов')}: TLS OK ${s.tlsOk}, TCP OK ${s.tcpOk}, Offline ${s.offline}.`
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
      const ruFocus = poolMode === 'smart_ru' || poolMode === 'ru';
      const res = await fetch('/api/public/ai/recommend', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          goal: ruFocus ? 'Устойчивое подключение и обход белых списков' : 'Минимальный пинг и стабильный TLS',
          protocol: trialProto,
          russiaFocused: ruFocus,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error || 'Не удалось подобрать узлы');
      onRecommendationUpdated(data as AiNodeRecommendation);
      onHaptic?.('success');
      const recLen = (data.recommendations || []).length;
      pushToast(`Gemini подобрал ${formatRuCount(recLen, 'узел', 'узла', 'узлов')} из реального пула.`, 'ok');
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
        if (effectiveCountryParam && effectiveCountryParam !== 'ALL' && srvSortAsc) {
          const matchA = a.countryCode.toUpperCase() === effectiveCountryParam || (effectiveCountryParam === 'RU' && a.isRuPool) ? 1 : 0;
          const matchB = b.countryCode.toUpperCase() === effectiveCountryParam || (effectiveCountryParam === 'RU' && b.isRuPool) ? 1 : 0;
          if (matchB !== matchA) return matchB - matchA;
        }
        const la = a.latencyMs > 0 ? a.latencyMs : 99999;
        const lb = b.latencyMs > 0 ? b.latencyMs : 99999;
        return srvSortAsc ? la - lb : lb - la;
      });
  }, [servers, srvSearch, srvProto, srvStatus, srvRuOnly, srvSortAsc, effectiveCountryParam]);

  const filteredEntries = useMemo(() => {
    if (streamFilter === 'all') return agentEntries;
    if (streamFilter === 'thought') return agentEntries.filter((e) => e.kind === 'thought');
    if (streamFilter === 'action') return agentEntries.filter((e) => e.kind === 'action' || e.kind === 'result' || e.kind === 'error' || e.kind === 'telegram');
    return agentEntries.filter((e) => e.kind === 'chat_user' || e.kind === 'chat_ai');
  }, [agentEntries, streamFilter]);

  return (
    <div className="space-y-5 sm:space-y-6">
      {/* Mobile / Telegram Mini App Quick-Jump Strip (transparent directly on grid paper) */}
      <div className="lg:hidden flex items-center gap-1.5 overflow-x-auto no-scrollbar pb-1 border-b border-dashed border-[#174A83]/30 font-notes text-sm">
        <button
          onClick={() => scrollToSection('sec-trial')}
          className="ink-btn-secondary px-2.5 py-1 whitespace-nowrap shrink-0 cursor-pointer"
        >
          Подписка
        </button>
        <button
          onClick={() => scrollToSection('sec-agent')}
          className="ink-btn-secondary px-2.5 py-1 whitespace-nowrap shrink-0 cursor-pointer"
        >
          ИИ-агент
        </button>
        <button
          onClick={() => scrollToSection('sec-servers')}
          className="ink-btn-secondary px-2.5 py-1 whitespace-nowrap shrink-0 cursor-pointer"
        >
          Серверы ({servers.length})
        </button>
        <button
          onClick={() => {
            ensureCatalogLoaded();
            scrollToSection('sec-catalog');
          }}
          className="ink-btn-secondary px-2.5 py-1 whitespace-nowrap shrink-0 cursor-pointer"
        >
          Источники{catalogData ? ` (${catalogData.all.length})` : ''}
        </button>
      </div>

      {/* Telegram Mini App Instant Action Strip */}
      {isMiniApp && (
        <section className="notebook-card-dashed px-4 py-3 flex flex-wrap items-center justify-between gap-2 font-notes text-sm">
          <div className="flex items-center gap-2 min-w-0">
            <Send className="w-3.5 h-3.5 text-[#174A83] shrink-0" />
            <span className="font-semibold text-[#174A83] truncate">
              Telegram Mini App · {authorName}
            </span>
            <span className="font-mono text-[10px] text-[#252525]/60 shrink-0">({miniAppPlatform || 'tg'})</span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {onOpenAiChat && (
              <button
                onClick={() => {
                  onHaptic?.('light');
                  onOpenAiChat();
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1 border border-[#397A55] text-[#397A55] rounded font-notes text-sm hover:bg-[#397A55]/10 cursor-pointer whitespace-nowrap"
              >
                <Sparkles className="w-3.5 h-3.5" />
                ИИ-Чат
              </button>
            )}
            <button
              onClick={() => void copyText('mini_url', effectiveTrialUrl, 'Ссылка подписки скопирована.')}
              disabled={!effectiveTrialUrl}
              className="ink-btn-primary inline-flex items-center gap-1 px-2.5 py-1 text-sm cursor-pointer whitespace-nowrap disabled:opacity-40"
            >
              <Copy className="w-3.5 h-3.5" />
              Ключ
            </button>
            <button
              onClick={() => void handleShareTrial()}
              disabled={!effectiveTrialUrl}
              className="ink-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 text-sm cursor-pointer whitespace-nowrap disabled:opacity-40"
            >
              <Share2 className="w-3.5 h-3.5" />
              Поделиться
            </button>
          </div>
        </section>
      )}

      {/* Hero & Live Telemetry Header */}
      <section className="notebook-card p-5 sm:p-6 space-y-5 relative overflow-hidden">
        <PaperClipCorner className="hidden sm:block w-7 h-10 absolute top-1 right-4 opacity-75 pointer-events-none" />
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 border-b border-[#174A83]/20 pb-4">
          <div className="space-y-1.5 max-w-2xl">
            <div className="flex flex-wrap items-center gap-2">
              <p className="font-cursive text-base text-[#174A83]">Открытый диспетчерский лист · Кабинет необязателен</p>
              <InkStampSeal label={`${scheduler?.workerPool?.concurrencyLimit ?? 8}-поточный пул · Топ-30`} tone="blue" />
            </div>
            <h2 className="font-handwriting text-4xl sm:text-5xl font-bold text-[#174A83] leading-none">
              <HandNotation type="highlight" color="rgba(232, 154, 54, 0.32)" strokeWidth={2} padding={[2, 6]}>
                NEXUS VPN Intelligence
              </HandNotation>
            </h2>
            <p className="font-notes text-sm text-[#252525]/85">
              Умная 30-минутная подписка для РФ с приоритетом{' '}
              <HandNotation type="underline" color="#397A55" strokeWidth={1.6} delayMs={350}>
                TLS OK
              </HandNotation>
              , живые мысли ИИ-агента, реальные TCP/TLS пинги и совместные курсоры всех гостей онлайн.
            </p>
          </div>
          <div className="hidden sm:flex items-center gap-2.5 shrink-0 pr-5">
            <RuShieldSketch className="w-8 h-8" />
            <AntennaSchematic className="w-14 h-14" />
            <CompassRose className="w-11 h-11" />
          </div>
        </div>

        {/* Crisp horizontal telemetry strip (zero pills) */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 font-mono text-xs">
          <div className="space-y-1">
            <div className="text-[#252525]/55 flex items-center gap-1.5">
              <Globe className="w-3.5 h-3.5 text-[#174A83]" />
              Ваша страна
            </div>
            <div className="text-sm font-semibold text-[#174A83]">
              {selectedCountry !== 'AUTO'
                ? selectedCountry === 'ALL'
                  ? 'Все страны'
                  : `Выбрано: ${selectedCountry}`
                : country
                ? `${country.countryName}${country.countryCode !== 'UNK' ? ` (${country.countryCode})` : ''}`
                : '—'}
            </div>
            {onSelectCountry ? (
              <select
                value={selectedCountry}
                onChange={(e) => {
                  onSelectCountry(e.target.value);
                  onHaptic?.('light');
                }}
                aria-label="Выбор страны для подбора серверов"
                className="bg-transparent border border-dashed border-[#174A83]/45 rounded px-1.5 py-0.5 text-[11px] font-mono text-[#174A83] cursor-pointer"
              >
                {COUNTRY_OPTIONS.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.code === 'AUTO'
                      ? `Авто${country?.countryCode && country.countryCode !== 'UNK' ? ` (${country.countryCode})` : ''}`
                      : c.code === 'ALL'
                      ? 'Все страны'
                      : c.label}
                  </option>
                ))}
              </select>
            ) : (
              <div className="text-[10px] text-[#252525]/55">
                {country?.detectedFrom === 'unavailable' ? 'Прокси не передал geo-заголовок' : `Заголовок: ${country?.detectedFrom || '—'}`}
              </div>
            )}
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
              {formatRuCount(onlineCount, 'человек', 'человека', 'человек')}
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
              <span>
                Фон: {scheduler?.active ? `${scheduler.intervalMinutes}м · ${scheduler.workerPool?.concurrencyLimit ?? 8}п` : 'пауза'}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* Interactive Concurrency Governor & Parallel Background Tasks (lazy on scroll) */}
      <LazyOnView
        fallback={
          <div className="notebook-card-dashed p-4 font-notes text-sm text-[#174A83]/75 flex items-center gap-2">
            <Activity className="w-4 h-4 shrink-0 animate-pulse" />
            <span>Панель фоновых потоков подгружается по мере прокрутки…</span>
          </div>
        }
      >
        <Suspense
          fallback={
            <div className="notebook-card-dashed p-4 font-notes text-sm text-[#174A83]/75 flex items-center gap-2">
              <RefreshCw className="w-4 h-4 shrink-0 animate-spin" />
              <span>Загрузка панели фоновых потоков…</span>
            </div>
          }
        >
          <WorkerGovernorPanel
            schedulerStatus={scheduler}
            onRefreshScheduler={onRefreshOverview}
            onOpenMiniBrowser={onOpenMiniBrowser}
          />
        </Suspense>
      </LazyOnView>

      {/* 30-Minute Rotating Smart Universal Trial Subscription + Dynamic QR Code + Live Preview */}
      <section id="sec-trial" className="notebook-card p-5 sm:p-6 scroll-mt-28 lg:scroll-mt-20">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-start">
          <div className="md:col-span-8 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-script text-sm text-[#174A83]">
                    {linkMode === 'live'
                      ? 'Постоянная ссылка /sub/live — сразу отдаёт конфиги под вашу страну'
                      : 'Ротация каждые 30 мин (+5 мин окно совместимости)'}
                  </p>
                  <InkStampSeal
                    label={effectiveCountryParam && effectiveCountryParam !== 'ALL' ? `Страна: ${effectiveCountryParam} + TLS` : 'Умный подбор + TLS'}
                    tone="green"
                  />
                </div>
                <h3 className="font-handwriting text-3xl font-bold text-[#174A83] flex items-center gap-2">
                  Универсальная ссылка подписки
                  <HandDrawnArrow className="hidden lg:inline-block w-9 h-5 opacity-75" />
                </h3>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex items-center border border-dashed border-[#174A83]/45 rounded overflow-hidden font-notes text-xs">
                  <button
                    type="button"
                    onClick={() => setLinkMode('live')}
                    className={`px-2.5 py-1 cursor-pointer transition-colors ${
                      linkMode === 'live' ? 'bg-[#174A83] text-[#F4EBD8] font-semibold' : 'text-[#174A83] hover:bg-[#174A83]/10'
                    }`}
                  >
                    Постоянная (/sub/live)
                  </button>
                  <button
                    type="button"
                    onClick={() => setLinkMode('trial')}
                    className={`px-2.5 py-1 cursor-pointer transition-colors ${
                      linkMode === 'trial' ? 'bg-[#174A83] text-[#F4EBD8] font-semibold' : 'text-[#174A83] hover:bg-[#174A83]/10'
                    }`}
                  >
                    Временная (30 мин)
                  </button>
                </div>
                {linkMode === 'trial' && (
                  <div className="flex items-center gap-1.5 font-mono text-xs text-[#C34438] font-semibold tabular-nums">
                    <Clock className="w-3.5 h-3.5" />
                    <span>{formatCountdown(secondsLeft)}</span>
                  </div>
                )}
              </div>
            </div>

            {curationPolicy && (
              <div className="border border-dashed border-[#397A55]/45 rounded px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-[#252525]/80">
                <span>
                  ИИ-куратор: пинг ≤ <strong className="text-[#397A55]">{curationPolicy.maxLatencyMs ?? '∞'} ms</strong> · автоочистка offline: <strong>{curationPolicy.autoPruneOffline ? 'вкл' : 'выкл'}</strong> · удалено: <strong>{curationPolicy.removedCountTotal}</strong> · добавлено: <strong>{curationPolicy.addedCountTotal}</strong>
                </span>
                {curationPolicy.lastCuratedSummary && (
                  <span className="text-[#174A83] truncate max-w-full" title={curationPolicy.lastCuratedSummary}>
                    {curationPolicy.lastCuratedSummary}
                  </span>
                )}
              </div>
            )}

            <div className="flex flex-col sm:flex-row gap-3">
              <div className="border border-dashed border-[#174A83]/50 px-4 py-2.5 rounded flex items-center justify-between gap-3 sm:w-52 shrink-0">
                <div>
                  <div className="font-notes text-xs text-[#252525]/65">Код доступа</div>
                  <div className="font-mono text-xl font-bold tracking-widest text-[#174A83] tabular-nums">
                    <HandNotation type="circle" color="#C34438" strokeWidth={1.5} padding={[3, 8]} delayMs={450}>
                      {linkMode === 'live' ? 'LIVE' : trial?.shortCode || '—'}
                    </HandNotation>
                  </div>
                </div>
                <button
                  onClick={() => void copyText('code', linkMode === 'live' ? effectiveTrialUrl : trial?.shortCode || '', linkMode === 'live' ? 'Постоянная ссылка скопирована.' : 'Код подписки скопирован.')}
                  className="p-2 text-[#174A83] hover:bg-[#174A83]/10 rounded cursor-pointer"
                  title="Скопировать"
                >
                  {copiedKey === 'code' ? <Check className="w-4 h-4 text-[#397A55]" /> : <Copy className="w-4 h-4" />}
                </button>
              </div>

              <div className="flex-1 min-w-0 border border-dashed border-[#174A83]/50 px-3 py-2.5 rounded flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-notes text-xs text-[#252525]/65">
                    {linkMode === 'live' ? 'Прямая ссылка для клиентов (без ротации)' : 'Временная 30-мин ссылка'}
                  </div>
                  <div className="font-mono text-xs text-[#252525] truncate" title={effectiveTrialUrl}>
                    {effectiveTrialUrl || 'Генерация ссылки…'}
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    onClick={() => void copyText('url', effectiveTrialUrl, 'Ссылка подписки скопирована.')}
                    className="inline-flex items-center gap-1 px-3 py-1.5 text-sm ink-btn-primary cursor-pointer shrink-0 whitespace-nowrap"
                  >
                    {copiedKey === 'url' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedKey === 'url' ? 'Скопировано' : 'Копировать'}
                  </button>
                  <button
                    onClick={() => void handleShareTrial()}
                    disabled={!effectiveTrialUrl}
                    className="p-2 ink-btn-secondary cursor-pointer shrink-0 disabled:opacity-40"
                    title="Поделиться ссылкой"
                    aria-label="Поделиться ссылкой"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            </div>

            {isPreviewProxyHost && (
              <div className="border border-dashed border-[#C34438]/60 bg-[#C34438]/5 rounded px-3 py-2 font-notes text-xs sm:text-sm text-[#252525] space-y-1.5">
                <p className="text-[#C34438] font-semibold">
                  Превью-домен защищён авторизацией (302 → /__cookie_check.html)
                </p>
                <p className="text-[#252525]/80">
                  Внешние VPN-клиенты (Happ, v2rayNG, Hiddify, Clash, sing-box) при открытии этой ссылки получают HTML-страницу входа вместо конфигов.{' '}
                  {tunnelStatus?.connecting || tunnelBusy
                    ? 'Подключаем и проверяем домен LocalTunnel — ссылка обновится автоматически…'
                    : 'Подключите проверенный домен LocalTunnel или импортируйте конфиги прямо сейчас:'}
                </p>
                {tunnelStatus?.lastError && (
                  <p className="text-[11px] font-mono text-[#C34438]">
                    {tunnelStatus.lastError}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  {onRestartTunnel && (
                    <button
                      type="button"
                      disabled={tunnelBusy}
                      onClick={() => void onRestartTunnel()}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 ink-btn-primary text-xs sm:text-sm cursor-pointer whitespace-nowrap disabled:opacity-55"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${tunnelStatus?.connecting || tunnelBusy ? 'animate-spin' : ''}`} />
                      <span>
                        {tunnelStatus?.connecting || tunnelBusy
                          ? 'Проверяем LocalTunnel…'
                          : 'Подключить проверенный туннель'}
                      </span>
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleCopyDirectConfigs()}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 ink-btn-secondary text-xs sm:text-sm cursor-pointer whitespace-nowrap"
                  >
                    {copiedKey === 'direct_configs' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                    {copiedKey === 'direct_configs' ? 'Ключи скопированы' : 'Скопировать ключи (из буфера)'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDownloadSubFile()}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 ink-btn-secondary text-xs sm:text-sm cursor-pointer whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Скачать файл подписки</span>
                  </button>
                </div>
              </div>
            )}

            {!isPreviewProxyHost && (
              <div
                className={
                  isTunnelDomain && tunnelStatus?.active && tunnelStatus.url
                    ? 'border border-dashed border-[#397A55]/60 bg-[#397A55]/5 rounded px-3 py-2 font-notes text-xs sm:text-sm text-[#252525] space-y-1.5'
                    : 'space-y-2'
                }
              >
                {isTunnelDomain && tunnelStatus?.active && tunnelStatus.url && (
                  <>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[#397A55] font-semibold inline-flex items-center gap-1.5">
                        <Globe className="w-3.5 h-3.5 shrink-0" />
                        {tunnelStatus.provider === 'localtunnel' ? 'LocalTunnel' : 'Резервный туннель'} активен и проверен (HTTP 200)
                      </span>
                      <span className="font-mono text-[11px] text-[#174A83]">
                        {tunnelStatus.url.replace(/^https:\/\//, '')}
                      </span>
                    </div>
                    <p className="text-[#252525]/80">
                      Ссылка проверена и отдаёт конфиги напрямую (Happ, v2rayNG, Hiddify, Clash, sing-box) без авторизации прокси.
                      {tunnelStatus.provider === 'localtunnel' &&
                        !tunnelStatus.exactSubdomain &&
                        tunnelStatus.requestedSubdomain && (
                          <span className="block text-[11px] text-[#174A83]/80 mt-0.5">
                            Примечание: субдомен <code>{tunnelStatus.requestedSubdomain}</code> на публичном loca.lt был занят, поэтому выдан свободный рабочий адрес.
                          </span>
                        )}
                      {tunnelStatus.provider === 'localtunnel' && (
                        <span className="block text-[11px] text-[#252525]/75 mt-1">
                          <strong>VPN-клиенты</strong> (Happ, v2rayNG, Hiddify, Clash, sing-box) обходят экран <code>loca.lt</code> автоматически без пароля. Если браузер показал «Are you the tunnel host?» (1 раз в 7 дней на IP), вставьте пароль туннеля
                          {tunnelStatus.tunnelPassword ? (
                            <>
                              {' '}
                              <code className="font-mono text-[#174A83] font-semibold">{tunnelStatus.tunnelPassword}</code>
                            </>
                          ) : null}{' '}
                          или переключитесь на <code>localhost.run</code> (открывается в браузере без пароля).
                        </span>
                      )}
                    </p>
                  </>
                )}
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <button
                    type="button"
                    onClick={() => void handleCopyDirectConfigs()}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 ink-btn-secondary text-xs sm:text-sm cursor-pointer whitespace-nowrap"
                  >
                    {copiedKey === 'direct_configs' ? <Check className="w-3.5 h-3.5 text-[#397A55]" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedKey === 'direct_configs' ? 'Ключи скопированы' : 'Скопировать ключи'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleDownloadSubFile()}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1 ink-btn-secondary text-xs sm:text-sm cursor-pointer whitespace-nowrap"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>Скачать файл</span>
                  </button>
                  {tunnelStatus?.provider === 'localtunnel' && tunnelStatus.tunnelPassword && (
                    <button
                      type="button"
                      onClick={() => void copyText('tunnel_pass', tunnelStatus.tunnelPassword!, 'Пароль туннеля скопирован.')}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 border border-dashed border-[#174A83]/55 text-[#174A83] rounded hover:bg-[#174A83]/5 text-xs cursor-pointer whitespace-nowrap"
                      title="Пароль для экрана «Are you the tunnel host?» при открытии в браузере"
                    >
                      {copiedKey === 'tunnel_pass' ? <Check className="w-3.5 h-3.5 text-[#397A55]" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>Пароль: {tunnelStatus.tunnelPassword}</span>
                    </button>
                  )}
                  {tunnelStatus?.active && tunnelStatus.url && (
                    <a
                      href={tunnelStatus.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 ink-btn-secondary text-xs sm:text-sm whitespace-nowrap"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Открыть сайт / вход по домену</span>
                    </a>
                  )}
                  {onRestartTunnel && (
                    <button
                      type="button"
                      disabled={tunnelBusy}
                      onClick={() => void onRestartTunnel()}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 border border-dashed border-[#174A83]/45 text-[#174A83] rounded hover:bg-[#174A83]/5 text-xs cursor-pointer whitespace-nowrap disabled:opacity-50"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${tunnelBusy ? 'animate-spin' : ''}`} />
                      <span>Обновить домен</span>
                    </button>
                  )}
                  {onRestartTunnel && (
                    <button
                      type="button"
                      disabled={tunnelBusy}
                      onClick={() =>
                        void onRestartTunnel(tunnelStatus?.provider === 'localtunnel' ? 'localhost.run' : 'localtunnel')
                      }
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 border border-dashed border-[#6B4C9A]/50 text-[#6B4C9A] rounded hover:bg-[#6B4C9A]/5 text-xs cursor-pointer whitespace-nowrap disabled:opacity-50"
                      title="Переключить внешний провайдер туннеля"
                    >
                      <Globe className="w-3.5 h-3.5" />
                      <span>
                        {tunnelStatus?.provider === 'localtunnel'
                          ? 'Без пароля в браузере (localhost.run)'
                          : 'Вернуть LocalTunnel'}
                      </span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {/* Smart Pool + Country + Client Preset + Format + Protocol controls */}
            <div className="space-y-2.5 pt-1 font-notes text-sm">
              {onSelectCountry && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[#252525]/70 mr-1">Страна:</span>
                  {COUNTRY_OPTIONS.slice(0, 10).map((c) => (
                    <button
                      key={c.code}
                      type="button"
                      onClick={() => {
                        onSelectCountry(c.code);
                        onHaptic?.('light');
                      }}
                      className={`px-2 py-0.5 rounded border cursor-pointer whitespace-nowrap font-mono text-xs transition-colors ${
                        selectedCountry === c.code
                          ? 'border-[#C34438] text-[#C34438] font-bold pen-underline'
                          : 'border-dashed border-[#C34438]/35 text-[#252525]/80 hover:border-[#C34438]'
                      }`}
                    >
                      {c.code === 'AUTO'
                        ? `Авто${country?.countryCode && country.countryCode !== 'UNK' ? ` (${country.countryCode})` : ''}`
                        : c.label}
                    </button>
                  ))}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[#252525]/70 mr-1">Режим пула:</span>
                {POOL_MODES.map((m) => (
                  <button
                    key={m.id}
                    onClick={() => setPoolMode(m.id)}
                    className={`px-2.5 py-0.5 rounded border cursor-pointer whitespace-nowrap transition-colors ${
                      poolMode === m.id
                        ? 'border-[#397A55] text-[#397A55] font-semibold pen-underline'
                        : 'border-dashed border-[#397A55]/45 text-[#397A55]/85 hover:border-[#397A55]'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[#252525]/70 mr-1">Клиент:</span>
                {CLIENT_PRESETS.map((c) => (
                  <button
                    key={c.id}
                    onClick={() => setClientPreset(c.id)}
                    className={`px-2.5 py-0.5 rounded border cursor-pointer whitespace-nowrap transition-colors ${
                      clientPreset === c.id
                        ? 'border-[#174A83] text-[#174A83] font-semibold wavy-ink-underline'
                        : 'border-dashed border-[#174A83]/35 text-[#174A83]/85 hover:border-[#174A83]'
                    }`}
                  >
                    {c.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[#252525]/70 mr-1">Формат:</span>
                {FORMAT_MODES.map((f) => (
                  <button
                    key={f.id}
                    onClick={() => setFormatOverride(f.id)}
                    className={`px-2 py-0.5 rounded border cursor-pointer whitespace-nowrap ${
                      formatOverride === f.id
                        ? 'border-[#174A83] text-[#174A83] font-semibold pen-underline'
                        : 'border-dashed border-[#174A83]/35 text-[#174A83]/85 hover:border-[#174A83]'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
                <span className="text-[#252525]/70 ml-2 mr-1">Лимит:</span>
                {[15, 30, 60].map((lim) => (
                  <button
                    key={lim}
                    onClick={() => setSubLimit(lim)}
                    className={`px-2 py-0.5 rounded border cursor-pointer font-mono text-xs tabular-nums ${
                      subLimit === lim
                        ? 'border-[#174A83] text-[#174A83] font-bold pen-underline'
                        : 'border-dashed border-[#174A83]/35 text-[#174A83]/85 hover:border-[#174A83]'
                    }`}
                  >
                    {lim}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[#252525]/70 mr-1">Протокол:</span>
                  {TRIAL_PROTOS.map((p) => (
                    <button
                      key={p.id}
                      onClick={() => setTrialProto(p.id)}
                      className={`px-2 py-0.5 rounded border cursor-pointer whitespace-nowrap ${
                        trialProto === p.id
                          ? 'border-[#174A83] text-[#174A83] font-semibold pen-underline'
                          : 'border-dashed border-[#174A83]/35 text-[#174A83]/85 hover:border-[#174A83]'
                      }`}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-3">
                  <div className="text-[#252525]/70">
                    {trial && trial.availableNodeCount > 0 ? (
                      <span>
                        Пул: {formatRuCount(trial.availableNodeCount, 'узел', 'узла', 'узлов')} · TLS/TCP:{' '}
                        {trial.verifiedNodeCount}
                      </span>
                    ) : (
                      <span className="text-[#C34438]">
                        Пул пуст —{' '}
                        <button onClick={onOpenCabinet} className="underline cursor-pointer">
                          собрать в кабинете
                        </button>
                      </span>
                    )}
                  </div>
                  <button
                    onClick={() => setPreviewOpen((v) => !v)}
                    className="inline-flex items-center gap-1 px-2.5 py-1 ink-btn-secondary rounded cursor-pointer whitespace-nowrap"
                  >
                    <Eye className="w-3.5 h-3.5" />
                    <span>Предпросмотр</span>
                    {previewOpen ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                  </button>
                  {onOpenMiniBrowser && (
                    <button
                      type="button"
                      onClick={() => onOpenMiniBrowser(effectiveTrialUrl)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 border border-[#174A83]/50 text-[#174A83] rounded hover:bg-[#174A83]/10 font-notes text-sm cursor-pointer whitespace-nowrap"
                      title="Проверить универсальную ссылку во встроенном мини-браузере"
                    >
                      <Globe className="w-3.5 h-3.5" />
                      <span>Тест в браузере</span>
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Live Universal Subscription Preview & Headers Diagnostics Drawer */}
            {previewOpen && (
              <div className="border border-dashed border-[#174A83]/45 rounded p-3.5 space-y-2.5 font-mono text-[11px]">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-dashed border-[#174A83]/25 pb-2">
                  <div className="flex items-center gap-2 text-[#174A83] font-notes text-sm font-semibold">
                    <SlidersHorizontal className="w-3.5 h-3.5" />
                    <span>Диагностика выдачи подписки</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      value={customSubName}
                      onChange={(e) => setCustomSubName(e.target.value)}
                      placeholder="Своё имя профиля…"
                      className="px-2 py-0.5 border border-dashed border-[#174A83]/45 rounded font-notes text-sm w-40"
                    />
                    <button
                      onClick={() => void loadSubscriptionPreview()}
                      disabled={previewBusy}
                      className="font-notes text-sm text-[#174A83] underline cursor-pointer disabled:opacity-50"
                    >
                      {previewBusy ? 'Обновляю…' : 'Обновить'}
                    </button>
                  </div>
                </div>

                {previewData ? (
                  <>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10px]">
                      <div>Формат: <strong className="text-[#174A83]">{previewData.resolvedFormat}</strong></div>
                      <div>Страна: <strong className="text-[#C34438]">{previewData.countryCode || previewData.headersPreview['X-Nexus-Country'] || 'ALL'}</strong></div>
                      <div>Узлов: <strong>{previewData.nodeCount}</strong> (TLS: {previewData.tlsOkCount}, РФ: {previewData.ruPoolCount})</div>
                      <div>Кэш: <strong className={previewData.cacheHit ? 'text-[#397A55]' : 'text-[#174A83]'}>{previewData.cacheHit ? 'HIT' : 'FRESH'}</strong></div>
                    </div>
                    {previewData.headersPreview['X-Nexus-Fallback-Applied'] && (
                      <div className="text-[10px] text-[#C34438] font-notes">
                        Применён резервный подбор ({previewData.headersPreview['X-Nexus-Fallback-Applied']}), чтобы подписка не была пустой.
                      </div>
                    )}
                    <div className="text-[10px] text-[#252525]/70 space-y-0.5">
                      <div>
                        Заголовки: <code>Profile-Update-Interval: {previewData.headersPreview['Profile-Update-Interval']}</code> ·{' '}
                        <code>Content-Disposition: {previewData.headersPreview['Content-Disposition']}</code>
                      </div>
                      <div className="truncate">
                        <code>Subscription-Userinfo: {previewData.headersPreview['Subscription-Userinfo']}</code>
                      </div>
                    </div>
                    <pre className="p-2 border border-dashed border-[#174A83]/30 rounded text-[10px] overflow-x-auto max-h-36 whitespace-pre-wrap break-all">
                      {previewData.sampleLines.join('\n') || 'Нет строк для предпросмотра.'}
                    </pre>
                  </>
                ) : (
                  <div className="font-notes text-sm text-[#252525]/60">Загрузка предпросмотра…</div>
                )}
              </div>
            )}
          </div>

          <div className="md:col-span-4 flex flex-col items-center justify-center gap-2 border-t md:border-t-0 md:border-l border-dashed border-[#174A83]/25 pt-4 md:pt-0 md:pl-6">
            {dynamicQr || trial?.qrDataUrl ? (
              <img
                src={dynamicQr || trial?.qrDataUrl}
                alt="QR-код пробной подписки"
                className="w-40 h-40 border border-dashed border-[#174A83]/45 p-1.5 rounded mix-blend-multiply"
              />
            ) : (
              <div className="w-40 h-40 border border-dashed border-[#174A83]/35 flex items-center justify-center font-notes text-sm text-[#252525]/55">
                QR…
              </div>
            )}
            <span className="font-notes text-xs text-[#252525]/70 text-center">
              QR синхронизирован с режимом пула и форматом клиента
            </span>
          </div>
        </div>
      </section>

      <NotebookRuleDivider />

      {/* AI Smart Node Advisor Panel (Improvement #7) */}
      <section className="notebook-card p-5 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="font-handwriting text-2xl font-bold text-[#174A83] flex items-center gap-2">
              <Sparkles className="w-4 h-4 text-[#174A83]" />
              Умный подбор лучших узлов (Gemini)
            </h3>
            <p className="font-notes text-sm text-[#252525]/75">
              Анализирует только реальные активные узлы из текущего пула (без вымышленных адресов) с учётом фильтров пробной подписки.
            </p>
          </div>
          <button
            onClick={() => void handleRunAdvisor()}
            disabled={advisorBusy || !geminiConfigured}
            className="ink-btn-primary inline-flex items-center gap-2 px-4 py-1.5 text-sm disabled:opacity-40 cursor-pointer whitespace-nowrap shrink-0"
          >
            {advisorBusy ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
            {advisorBusy ? 'Анализирую пул…' : 'Подобрать топ-3 узла'}
          </button>
        </div>

        {!geminiConfigured && (
          <div className="font-notes text-xs text-[#C34438]">
            Для запуска AI-подбора добавьте GEMINI_API_KEY в Settings &gt; Secrets.
          </div>
        )}

        {recommendation && (
          <div className="border-t border-dashed border-[#174A83]/25 pt-3 space-y-3">
            <p className="font-notes text-base text-[#252525]">{recommendation.summary}</p>
            {recommendation.caveat && (
              <p className="font-notes text-xs text-[#C34438]">{recommendation.caveat}</p>
            )}
            {recommendation.recommendations.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {recommendation.recommendations.map((rec, idx) => (
                  <div
                    key={rec.nodeId}
                    className="border border-dashed border-[#174A83]/45 p-3 rounded space-y-1.5"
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
                    <NodeLatencySparkline
                      variant="card"
                      latencyMs={rec.node.latencyMs}
                      probeStatus={rec.node.probeStatus}
                      lastChecked={rec.node.lastChecked}
                      history={rec.node.latencyHistory}
                    />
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
            <div className="flex items-center gap-1 font-notes text-sm">
              {([
                { id: 'all', label: 'Все' },
                { id: 'thought', label: 'Мысли' },
                { id: 'action', label: 'Действия' },
                { id: 'chat', label: 'Диалог' },
              ] as const).map((tab) => (
                <button
                  key={tab.id}
                  onClick={() => setStreamFilter(tab.id)}
                  className={`px-2 py-0.5 rounded cursor-pointer border ${
                    streamFilter === tab.id
                      ? 'border-[#174A83] text-[#174A83] font-semibold pen-underline'
                      : 'border-transparent text-[#174A83]/80 hover:border-dashed hover:border-[#174A83]/40'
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

        {/* Interactive Conversational AI Agent Chat (lazy on scroll) */}
        <div className="lg:col-span-5">
          <LazyOnView
            fallback={
              <div className="notebook-card-dashed p-5 font-notes text-sm text-[#174A83]/75 flex items-center gap-2">
                <Bot className="w-4 h-4 shrink-0 animate-pulse" />
                <span>Чат с ИИ-агентом дозагружается по мере работы…</span>
              </div>
            }
          >
            <Suspense
              fallback={
                <div className="notebook-card-dashed p-5 font-notes text-sm text-[#174A83]/75 flex items-center gap-2">
                  <RefreshCw className="w-4 h-4 shrink-0 animate-spin" />
                  <span>Открываем чат с ИИ-агентом…</span>
                </div>
              }
            >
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
            </Suspense>
          </LazyOnView>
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
                className="inline-flex items-center gap-1.5 px-2.5 py-1 text-sm font-notes border border-[#397A55] text-[#397A55] rounded hover:bg-[#397A55]/10 disabled:opacity-40 cursor-pointer whitespace-nowrap"
              >
                <Zap className={`w-3.5 h-3.5 ${probingSample ? 'animate-pulse' : ''}`} />
                {probingSample ? 'Проверяю…' : 'Проверить 8 узлов'}
              </button>
              <button
                onClick={() => {
                  void onRefreshOverview();
                  void measurePing();
                }}
                className="inline-flex items-center gap-1 text-sm font-notes text-[#174A83] underline cursor-pointer"
              >
                <RefreshCw className="w-3 h-3" />
                Обновить
              </button>
            </div>
          </div>

          {/* Search & Filter Toolbar */}
          <div className="flex flex-col sm:flex-row gap-2 font-notes text-sm">
            <div className="relative flex-1 min-w-0">
              <Search className="w-3.5 h-3.5 text-[#174A83]/60 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                value={srvSearch}
                onChange={(e) => setSrvSearch(e.target.value)}
                placeholder="Поиск по хосту, стране, метке…"
                className="w-full pl-8 pr-3 py-1.5 border border-dashed border-[#174A83]/45 rounded focus:outline-none focus:border-[#174A83]"
              />
            </div>
            <select
              value={srvProto}
              onChange={(e) => setSrvProto(e.target.value)}
              className="px-2.5 py-1.5 border border-dashed border-[#174A83]/45 rounded"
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
              className="px-2.5 py-1.5 border border-dashed border-[#174A83]/45 rounded"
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
                  ? 'border-[#C34438] text-[#C34438] font-semibold wavy-ink-underline-red'
                  : 'border-dashed border-[#C34438]/45 text-[#C34438]/85 hover:border-[#C34438]'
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
                  <th className="py-2 px-2 hidden sm:table-cell">График RTT</th>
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
                  <td className="py-2 px-2 hidden sm:table-cell">
                    <NodeLatencySparkline
                      variant="compact"
                      latencyMs={httpRttMs || 0}
                      probeStatus={httpRttMs !== null ? 'handshake_ok' : 'untested'}
                    />
                  </td>
                  <td className="py-2 px-2 text-right tabular-nums font-semibold">
                    {httpRttMs !== null ? `${httpRttMs} ms` : '—'}
                  </td>
                  <td className="py-2 px-1" />
                </tr>
                {filteredServers.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-6 px-2 text-center font-notes text-sm text-[#252525]/60">
                      {servers.length === 0
                        ? 'VPN-узлы пока не добавлены в серверный пул. Реальные серверы появятся после сбора источников.'
                        : 'По заданным фильтрам серверы не найдены.'}
                    </td>
                  </tr>
                ) : (
                  filteredServers.map((srv) => (
                    <tr
                      key={srv.id}
                      className={`hover:bg-[#E89A36]/10 ${srv.probeStatus === 'offline' ? 'opacity-70' : ''}`}
                    >
                      <td className="py-2 px-2 uppercase font-semibold">{srv.protocol}</td>
                      <td
                        className={`py-2 px-2 truncate max-w-[200px] ${
                          srv.probeStatus === 'offline' ? 'ink-strike-red' : ''
                        }`}
                        title={`${srv.hostname}:${srv.port}`}
                      >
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
                      <td className="py-2 px-2 hidden sm:table-cell">
                        <NodeLatencySparkline
                          variant="compact"
                          latencyMs={srv.latencyMs}
                          probeStatus={srv.probeStatus}
                          lastChecked={srv.lastChecked}
                          history={srv.latencyHistory}
                        />
                      </td>
                      <td className="py-2 px-2 text-right tabular-nums">
                        {srv.latencyMs > 0 ? `${srv.latencyMs} ms` : '—'}
                      </td>
                      <td className="py-2 px-1 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-0.5">
                          <button
                            type="button"
                            onClick={() => launchBandwidthProbeFor(srv.id)}
                            className={`p-1 rounded cursor-pointer ${
                              bwNodeId === srv.id
                                ? 'bg-[#C34438]/15 text-[#C34438]'
                                : 'text-[#C34438]/80 hover:bg-[#C34438]/10 hover:text-[#C34438]'
                            }`}
                            title="Запустить Bandwidth Probe (график пиковой скорости)"
                          >
                            <Gauge className="w-3.5 h-3.5" />
                          </button>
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
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Online visitors & real-time cursors controls */}
        <div className="lg:col-span-4 notebook-card p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-handwriting text-2xl font-bold text-[#174A83] flex items-center gap-2">
              <Users className="w-4 h-4" />
              Гости онлайн ({onlineCount})
            </h3>
            <span className="font-mono text-[10px] text-[#252525]/60">
              {wsConnected ? 'WS OK' : 'WS…'}
            </span>
          </div>
          <p className="font-notes text-sm text-[#252525]/75 leading-snug">
            Двигайте курсор или нажимайте на экран — все гости видят перья, чернильные следы и круги кликов в реальном времени.
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {onToggleCursors && (
              <button
                onClick={() => {
                  onHaptic?.('light');
                  onToggleCursors();
                }}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-sm font-notes rounded border cursor-pointer ${
                  cursorsEnabled
                    ? 'border-[#174A83] text-[#174A83] pen-underline'
                    : 'border-dashed border-[#174A83]/35 text-[#252525]/65'
                }`}
              >
                <MousePointer2 className="w-3.5 h-3.5" />
                {cursorsEnabled ? 'Курсоры вкл' : 'Курсоры выкл'}
              </button>
            )}
            {onSendCursorWave && (
              <button
                onClick={() => {
                  onHaptic?.('light');
                  onSendCursorWave();
                  pushToast('Отправлен чернильный отклик всем гостям онлайн.', 'info');
                }}
                disabled={!wsConnected}
                className="ink-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 text-sm disabled:opacity-40 cursor-pointer"
              >
                <Radio className="w-3.5 h-3.5" />
                Подать сигнал
              </button>
            )}
          </div>
          <div className="divide-y divide-dashed divide-[#174A83]/20 max-h-[260px] overflow-y-auto font-notes text-sm">
            {presenceUsers.map((u) => (
              <div key={u.id} className="py-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0 ring-1 ring-offset-1 ring-[#F4EBD8]"
                    style={{ backgroundColor: u.color }}
                    aria-hidden="true"
                  />
                  <span className="truncate text-[#252525]" style={{ color: u.id === selfId ? '#174A83' : undefined }}>
                    {u.displayName}
                    {u.id === selfId ? ' (вы)' : ''}
                  </span>
                </div>
                <span className="font-mono text-[10px] text-[#252525]/60 shrink-0">
                  {u.countryCode !== 'UNK' ? u.countryCode : '—'}
                  {u.authType === 'telegram' ? ' · TG' : u.authType === 'google' ? ' · G' : ''}
                </span>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Bandwidth Probe Module (lazy-loaded on scroll/demand so recharts stays off startup critical path) */}
      <section id="sec-bandwidth-probe" ref={bwSectionRef} className="scroll-mt-28 lg:scroll-mt-20">
        <LazyOnView
          forceMount={bwForceMount}
          fallback={
            <div className="notebook-card-dashed p-5 font-notes text-sm text-[#174A83]/75 flex items-center justify-between gap-2">
              <span className="flex items-center gap-2">
                <Gauge className="w-4 h-4 shrink-0" />
                <span>Замер скорости (Bandwidth Probe) загрузится при прокрутке</span>
              </span>
              <button
                type="button"
                onClick={() => setBwForceMount(true)}
                className="ink-btn-secondary px-2.5 py-1 text-xs cursor-pointer"
              >
                Открыть
              </button>
            </div>
          }
        >
          <Suspense
            fallback={
              <div className="notebook-card-dashed p-5 font-notes text-sm text-[#174A83]/75 flex items-center gap-2">
                <Gauge className="w-4 h-4 animate-pulse shrink-0" />
                <span>Дозагрузка модуля замера скорости (Bandwidth Probe)…</span>
              </div>
            }
          >
            <BandwidthProbePanel
              nodes={servers}
              selectedNodeId={bwNodeId || servers[0]?.id || ''}
              onSelectNodeId={setBwNodeId}
              autoRunNonce={bwNonce}
              onTestCompleted={() => void onRefreshOverview()}
            />
          </Suspense>
        </LazyOnView>
      </section>

      {/* Verified Real GitHub Sources Catalog (Public Preview — lazily imported on view) */}
      <section id="sec-catalog" className="notebook-card p-5 space-y-4 scroll-mt-28 lg:scroll-mt-20">
        <LazyOnView
          forceMount={Boolean(catalogData || catalogLoading)}
          fallback={
            <div className="flex flex-wrap items-center justify-between gap-2 font-notes text-sm text-[#174A83]/80">
              <span>Каталог реальных источников GitHub загрузится при прокрутке</span>
              <button
                type="button"
                onClick={ensureCatalogLoaded}
                className="ink-btn-secondary px-2.5 py-1 text-xs cursor-pointer"
              >
                Показать каталог
              </button>
            </div>
          }
        >
          <CatalogAutoLoader
            catalogData={catalogData}
            catalogLoading={catalogLoading}
            ensureCatalogLoaded={ensureCatalogLoaded}
            catalogFilter={catalogFilter}
            setCatalogFilter={setCatalogFilter}
            catalogExpanded={catalogExpanded}
            setCatalogExpanded={setCatalogExpanded}
            onOpenCabinet={onOpenCabinet}
          />
        </LazyOnView>
      </section>

      {/* Interactive Handwritten Margin Scratchpad (lazy-loaded on scroll) */}
      <section aria-label="Поля тетради для рукописных заметок">
        <LazyOnView
          fallback={
            <div className="notebook-card-dashed p-4 font-notes text-sm text-[#174A83]/70">
              Поля для рукописных заметок дозагружаются при прокрутке…
            </div>
          }
        >
          <Suspense
            fallback={
              <div className="notebook-card-dashed p-4 font-notes text-sm text-[#174A83]/70">
                Загрузка полотна заметок…
              </div>
            }
          >
            <MarginScratchpad />
          </Suspense>
        </LazyOnView>
      </section>
    </div>
  );
};

interface CatalogAutoLoaderProps {
  catalogData: {
    all: CatalogSourceEntry[];
    global: CatalogSourceEntry[];
    russia: CatalogSourceEntry[];
  } | null;
  catalogLoading: boolean;
  ensureCatalogLoaded: () => void;
  catalogFilter: 'russia_whitelist' | 'global';
  setCatalogFilter: (v: 'russia_whitelist' | 'global') => void;
  catalogExpanded: boolean;
  setCatalogExpanded: React.Dispatch<React.SetStateAction<boolean>>;
  onOpenCabinet: () => void;
}

const CatalogAutoLoader: React.FC<CatalogAutoLoaderProps> = ({
  catalogData,
  catalogLoading,
  ensureCatalogLoaded,
  catalogFilter,
  setCatalogFilter,
  catalogExpanded,
  setCatalogExpanded,
  onOpenCabinet,
}) => {
  useEffect(() => {
    if (!catalogData && !catalogLoading) {
      ensureCatalogLoaded();
    }
  }, [catalogData, catalogLoading, ensureCatalogLoaded]);

  if (!catalogData) {
    return (
      <div className="flex items-center gap-2 font-notes text-sm text-[#174A83]/80">
        <RefreshCw className="w-4 h-4 animate-spin shrink-0" />
        <span>Подгружаем каталог проверенных источников GitHub…</span>
      </div>
    );
  }

  const list = catalogFilter === 'russia_whitelist' ? catalogData.russia : catalogData.global;

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <p className="font-script text-sm text-[#174A83]">Открытые списки (HTTP 200 проверены)</p>
          <h3 className="font-handwriting text-2xl font-bold text-[#174A83]">
            Каталог реальных источников GitHub ({catalogData.all.length})
          </h3>
          <p className="font-notes text-sm text-[#252525]/70">
            {catalogData.russia.length} для РФ и обхода белых списков · {catalogData.global.length} глобальных
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 font-notes text-sm">
          <button
            onClick={() => setCatalogFilter('russia_whitelist')}
            className={`px-3 py-1 rounded border cursor-pointer ${
              catalogFilter === 'russia_whitelist'
                ? 'border-[#C34438] text-[#C34438] font-semibold wavy-ink-underline-red'
                : 'border-dashed border-[#C34438]/45 text-[#C34438]/85 hover:border-[#C34438]'
            }`}
          >
            РФ / Белые списки ({catalogData.russia.length})
          </button>
          <button
            onClick={() => setCatalogFilter('global')}
            className={`px-3 py-1 rounded border cursor-pointer ${
              catalogFilter === 'global'
                ? 'border-[#174A83] text-[#174A83] font-semibold wavy-ink-underline'
                : 'border-dashed border-[#174A83]/40 text-[#174A83]/85 hover:border-[#174A83]'
            }`}
          >
            Global ({catalogData.global.length})
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 font-notes text-sm">
        {list.slice(0, catalogExpanded ? 50 : 9).map((entry) => (
          <a
            key={entry.id}
            href={entry.url}
            target="_blank"
            rel="noopener noreferrer"
            className="border border-dashed border-[#174A83]/40 p-3 rounded hover:border-[#174A83] hover:border-solid transition-colors space-y-1 block"
          >
            <div className="font-semibold text-[#174A83] truncate">{entry.name}</div>
            <div className="font-notes text-sm text-[#252525]/80 line-clamp-2">{entry.description}</div>
            <div className="font-mono text-[10px] text-[#252525]/55 truncate">{entry.repo}</div>
          </a>
        ))}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 font-mono text-xs">
        <button
          onClick={() => setCatalogExpanded((prev) => !prev)}
          className="text-[#174A83] underline cursor-pointer"
        >
          {catalogExpanded ? 'Свернуть список' : `Показать все ${list.length} источников`}
        </button>
        <button
          onClick={onOpenCabinet}
          className="text-[#174A83] underline cursor-pointer"
        >
          Импортировать и собрать в кабинете →
        </button>
      </div>
    </div>
  );
};
