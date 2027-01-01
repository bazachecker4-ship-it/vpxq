/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  Activity,
  BookOpen,
  Bot,
  ChevronDown,
  ChevronUp,
  Database,
  FlaskConical,
  Globe,
  Home,
  LayoutDashboard,
  Link2,
  LogOut,
  Map as MapIcon,
  MessageSquare,
  MousePointer2,
  RefreshCw,
  Search,
  Send,
  Server,
  Settings,
  Sparkles,
  Users,
  X,
} from 'lucide-react';
import { auth, loginWithGoogle, logoutUser, testConnection } from './lib/firebase';
import { apiFetch } from './lib/api';
import {
  ensureUserRecord,
  fetchAuditLogs,
  fetchGlobalSettings,
  fetchMonitoringEvents,
  fetchNodes,
  fetchQuarantineItems,
  fetchSourceRuns,
  fetchSources,
  isVerifiedAdmin,
} from './lib/firestoreStore';
import { useRealtime } from './hooks/useRealtime';
import { useTelegramMiniApp } from './hooks/useTelegramMiniApp';
import { useAgentChat } from './hooks/useAgentChat';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LiveCursors } from './components/LiveCursors';
import { ToastProvider, useToast } from './components/ToastContext';
import { CommandPalette } from './components/CommandPalette';
import { AgentChatWidget } from './components/AgentChatWidget';
import { PublicHomeView } from './components/PublicHomeView';
import { TelegramView } from './components/TelegramView';
import { DashboardView } from './components/DashboardView';
import { SourcesView } from './components/SourcesView';
import { NodesView } from './components/NodesView';
import {
  AgentsView,
  AiControlView,
  MonitoringView,
  NotImplementedView,
  SettingsView,
} from './components/SecondaryViews';
import { AntennaSchematic, NotebookInkFilter } from './components/NotebookSketch';
import type {
  Agent,
  AiNodeRecommendation,
  AuditLog,
  ChatTrialAction,
  MonitoringEvent,
  PublicServerItem,
  QuarantineItem,
  SchedulerStatus,
  Source,
  SourceRun,
  SystemSettings,
  TelegramSessionUser,
  TelegramStatus,
  TrialInfo,
  VpnNode,
} from './types';

type TabId =
  | 'home'
  | 'ai_chat'
  | 'telegram'
  | 'dashboard'
  | 'sources'
  | 'nodes'
  | 'agents'
  | 'ai'
  | 'monitoring'
  | 'settings'
  | 'map'
  | 'subscriptions'
  | 'family'
  | 'lab';

interface NavItem {
  id: TabId;
  label: string;
  phase?: string;
  icon: React.FC<{ className?: string }>;
}

const PUBLIC_NAV: NavItem[] = [
  { id: 'home', label: 'Главная', icon: Home },
  { id: 'ai_chat', label: 'ИИ-Чат', icon: MessageSquare },
  { id: 'telegram', label: 'Telegram', icon: Send },
];

const CABINET_NAV: NavItem[] = [
  { id: 'dashboard', label: 'Обзор', icon: LayoutDashboard },
  { id: 'sources', label: 'Источники', phase: 'P2', icon: Database },
  { id: 'nodes', label: 'Узлы', icon: Server },
  { id: 'agents', label: 'Агенты', icon: Bot },
  { id: 'ai', label: 'Gemini AI', icon: Sparkles },
  { id: 'monitoring', label: 'Мониторинг', icon: Activity },
  { id: 'settings', label: 'Настройки', icon: Settings },
];

const PLANNED_NAV: NavItem[] = [
  { id: 'subscriptions', label: 'Подписки', phase: 'P5', icon: Link2 },
  { id: 'family', label: 'Профили', phase: 'P5', icon: Users },
  { id: 'map', label: 'Карта сети', phase: 'P6', icon: MapIcon },
  { id: 'lab', label: 'Лаборатория', phase: 'P6', icon: FlaskConical },
];

interface HealthStatus {
  status: string;
  uptimeSeconds?: number;
  geminiConfigured?: boolean;
  backgroundWorkersConfigured?: boolean;
  scheduler?: SchedulerStatus;
}

interface CountryInfo {
  countryCode: string;
  countryName: string;
  detectedFrom: string;
}

const TG_STORAGE_KEY = 'nexus_tg_user';
const TG_TOKEN_KEY = 'nexus_tg_session_token';

function loadStoredTelegramUser(): TelegramSessionUser | null {
  try {
    const raw = localStorage.getItem(TG_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as TelegramSessionUser;
    if (!parsed?.uid || !parsed?.sessionToken) return null;
    return parsed;
  } catch {
    return null;
  }
}

function NexusApp() {
  const realtime = useRealtime();
  const { pushToast } = useToast();

  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [userRole, setUserRole] = useState<'admin' | 'operator' | 'viewer'>('viewer');
  const [tgUser, setTgUser] = useState<TelegramSessionUser | null>(() => loadStoredTelegramUser());
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);

  const [activeTab, setActiveTab] = useState<TabId>('home');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [showMoreTabs, setShowMoreTabs] = useState(false);
  const [cursorsEnabled, setCursorsEnabled] = useState(true);
  const [cmdPaletteOpen, setCmdPaletteOpen] = useState(false);

  const handleMiniAppBack = useCallback(() => {
    if (cmdPaletteOpen) {
      setCmdPaletteOpen(false);
      return;
    }
    if (mobileMenuOpen) {
      setMobileMenuOpen(false);
      return;
    }
    if (activeTab !== 'home') {
      setActiveTab('home');
    }
  }, [cmdPaletteOpen, mobileMenuOpen, activeTab]);

  const miniApp = useTelegramMiniApp({
    canGoBack: cmdPaletteOpen || mobileMenuOpen || activeTab !== 'home',
    onBack: handleMiniAppBack,
  });

  // Public overview state (works without login!)
  const [country, setCountry] = useState<CountryInfo | null>(null);
  const [trial, setTrial] = useState<TrialInfo | null>(null);
  const [publicServers, setPublicServers] = useState<PublicServerItem[]>([]);
  const [scheduler, setScheduler] = useState<SchedulerStatus | null>(null);
  const [geminiConfigured, setGeminiConfigured] = useState(false);
  const [telegramStatus, setTelegramStatus] = useState<TelegramStatus | null>(null);
  const [aiRecommendation, setAiRecommendation] = useState<AiNodeRecommendation | null>(null);
  const [pendingTrialFilter, setPendingTrialFilter] = useState<ChatTrialAction | null>(null);

  // Optional cabinet state
  const [loadingData, setLoadingData] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [healthStatus, setHealthStatus] = useState<HealthStatus | null>(null);
  const [sources, setSources] = useState<Source[]>([]);
  const [sourceRuns, setSourceRuns] = useState<SourceRun[]>([]);
  const [nodes, setNodes] = useState<VpnNode[]>([]);
  const [quarantineItems, setQuarantineItems] = useState<QuarantineItem[]>([]);
  const [events, setEvents] = useState<MonitoringEvent[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [settings, setSettings] = useState<SystemSettings | null>(null);

  const isAdmin = isVerifiedAdmin(user) && userRole === 'admin';
  const isSignedInAny = Boolean(user || tgUser);

  const displayName = user
    ? user.displayName || user.email?.split('@')[0] || 'Google User'
    : tgUser
    ? tgUser.username
      ? `@${tgUser.username}`
      : tgUser.displayName
    : realtime.selfUser?.displayName || 'Гость';

  const agentChat = useAgentChat({
    authorName: displayName,
    getContext: () => ({
      visitorCountry: country?.countryCode || 'UNK',
      onlineCount: realtime.onlineCount,
      visibleServers: publicServers.length,
      schedulerActive: scheduler?.active ?? false,
      isMiniApp: miniApp.isMiniApp,
      miniAppPlatform: miniApp.platform,
    }),
    onServersUpdated: setPublicServers,
    onRecommendationUpdated: setAiRecommendation,
    onHaptic: miniApp.haptic,
  });

  const handleCopyFromChat = useCallback(
    async (_key: string, value: string, label?: string) => {
      if (!value) return;
      try {
        await navigator.clipboard.writeText(value);
        miniApp.haptic('success');
        pushToast(label || 'Скопировано в буфер обмена.', 'ok');
      } catch {
        miniApp.haptic('error');
        pushToast('Не удалось скопировать в буфер обмена.', 'err');
      }
    },
    [miniApp, pushToast]
  );

  const handleApplyTrialAction = useCallback((action: ChatTrialAction) => {
    setPendingTrialFilter(action);
    setActiveTab('home');
    setMobileMenuOpen(false);
  }, []);

  const loadPublicOverview = useCallback(async () => {
    try {
      const data = await apiFetch<{
        country: CountryInfo;
        trial: TrialInfo;
        servers: PublicServerItem[];
        scheduler?: SchedulerStatus;
        geminiConfigured: boolean;
        telegram: TelegramStatus;
      }>('/api/public/overview', {}, false);
      setCountry(data.country);
      setTrial(data.trial);
      setPublicServers(data.servers || []);
      if (data.scheduler) setScheduler(data.scheduler);
      setGeminiConfigured(Boolean(data.geminiConfigured));
      setTelegramStatus(data.telegram);
    } catch (err) {
      console.warn('Public overview load failed:', err);
    }
  }, []);

  const refreshTrialOnly = useCallback(async () => {
    try {
      const data = await apiFetch<TrialInfo>('/api/public/trial', {}, false);
      setTrial(data);
    } catch (err) {
      console.warn('Trial refresh failed:', err);
    }
  }, []);

  // Sync cursor & chat display identity over WebSocket
  useEffect(() => {
    if (user) {
      realtime.identify(user.displayName || user.email?.split('@')[0] || 'Admin', 'google');
    } else if (tgUser) {
      realtime.identify(tgUser.username ? `@${tgUser.username}` : tgUser.displayName, 'telegram');
    }
  }, [user, tgUser, realtime.identify]);

  // Initial public load + Firebase Auth listener + Telegram WebApp auto-auth
  useEffect(() => {
    void loadPublicOverview();
    void testConnection();

    // Auto-authenticate if opened inside Telegram Mini App
    const tgWebApp = window.Telegram?.WebApp;
    if (tgWebApp?.initData) {
      tgWebApp.ready?.();
      apiFetch<{ user: TelegramSessionUser }>(
        '/api/auth/telegram',
        { method: 'POST', body: JSON.stringify({ initData: tgWebApp.initData }) },
        false
      )
        .then((res) => {
          localStorage.setItem(TG_STORAGE_KEY, JSON.stringify(res.user));
          localStorage.setItem(TG_TOKEN_KEY, res.user.sessionToken);
          setTgUser(res.user);
        })
        .catch((err) => console.warn('Telegram WebApp auth skipped:', err));
    }

    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthReady(true);
      if (!currentUser) {
        setUserRole('viewer');
        setSources([]);
        setSourceRuns([]);
        setNodes([]);
        setQuarantineItems([]);
        setEvents([]);
        setAuditLogs([]);
        setSettings(null);
      }
    });
    return () => unsubscribe();
  }, [loadPublicOverview]);

  // Global Ctrl+K / Cmd+K shortcut for Command Palette
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCmdPaletteOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const loadHealth = useCallback(async () => {
    try {
      const h = await apiFetch<HealthStatus>('/api/health', {}, false);
      setHealthStatus(h);
      if (h.scheduler) setScheduler(h.scheduler);
    } catch {
      setHealthStatus(null);
    }
  }, []);

  const loadAgents = useCallback(async () => {
    try {
      const res = await apiFetch<{ agents?: Agent[] } | Agent[]>('/api/agents');
      const list = Array.isArray(res) ? res : res.agents || [];
      setAgents(list);
    } catch (err: any) {
      console.warn('Could not load agents:', err?.message || err);
    }
  }, []);

  const loadCabinetData = useCallback(async () => {
    if (!auth.currentUser) {
      await loadHealth();
      if (tgUser) await loadAgents();
      return;
    }
    setLoadingData(true);
    setLoadError(null);
    const currentUser = auth.currentUser;
    try {
      const role = await ensureUserRecord(currentUser);
      setUserRole(role);
      const adminNow = isVerifiedAdmin(currentUser) && role === 'admin';

      const [srcRes, runsRes, nodesRes, quarRes, eventsRes, settingsRes, auditRes] = await Promise.all([
        fetchSources().catch(() => null),
        fetchSourceRuns().catch(() => null),
        fetchNodes().catch(() => null),
        fetchQuarantineItems().catch(() => null),
        fetchMonitoringEvents().catch(() => null),
        fetchGlobalSettings().catch(() => null),
        adminNow ? fetchAuditLogs().catch(() => null) : Promise.resolve([]),
      ]);

      if (srcRes) setSources(srcRes);
      if (runsRes) setSourceRuns(runsRes);
      if (nodesRes) setNodes(nodesRes);
      if (quarRes) setQuarantineItems(quarRes);
      if (eventsRes) setEvents(eventsRes);
      if (settingsRes !== null) setSettings(settingsRes);
      if (auditRes) setAuditLogs(auditRes);

      await Promise.all([loadHealth(), loadAgents(), loadPublicOverview()]);
    } catch (err: any) {
      setLoadError(err?.message || 'Ошибка загрузки данных из Firestore.');
    } finally {
      setLoadingData(false);
    }
  }, [loadAgents, loadHealth, loadPublicOverview, tgUser]);

  useEffect(() => {
    if (authReady && (user || tgUser)) {
      void loadCabinetData();
    }
  }, [authReady, user, tgUser, loadCabinetData]);

  const handleGoogleSignIn = async () => {
    setAuthError(null);
    setSigningIn(true);
    try {
      await loginWithGoogle();
    } catch (err: any) {
      setAuthError(err?.message || 'Не удалось выполнить вход через Google.');
    } finally {
      setSigningIn(false);
    }
  };

  const handleTelegramLogin = useCallback((sessionUser: TelegramSessionUser) => {
    localStorage.setItem(TG_STORAGE_KEY, JSON.stringify(sessionUser));
    localStorage.setItem(TG_TOKEN_KEY, sessionUser.sessionToken);
    setTgUser(sessionUser);
  }, []);

  const handleTelegramLogout = useCallback(() => {
    localStorage.removeItem(TG_STORAGE_KEY);
    localStorage.removeItem(TG_TOKEN_KEY);
    setTgUser(null);
    realtime.identify('Гость', 'guest');
  }, [realtime]);

  const handleSignOutAll = async () => {
    try {
      if (user) await logoutUser();
      if (tgUser) handleTelegramLogout();
    } catch (err: any) {
      setLoadError(err?.message || 'Ошибка выхода из аккаунта.');
    }
  };

  const handleNavigate = (tab: string) => {
    setActiveTab(tab as TabId);
    setMobileMenuOpen(false);
  };

  const handleSchedulerAction = async (action: 'start' | 'stop' | 'run-now') => {
    try {
      const status = await apiFetch<SchedulerStatus>(`/api/scheduler/${action}`, {
        method: 'POST',
      });
      setScheduler(status);
      if (action === 'run-now') {
        pushToast(`Цикл планировщика завершён: ${status.lastSummary || 'Источники и узлы обновлены'}`, 'ok');
        await loadPublicOverview();
      } else if (action === 'start') {
        pushToast(`Планировщик запущен (интервал: ${status.intervalMinutes} мин)`, 'ok');
      } else {
        pushToast('Планировщик поставлен на паузу', 'info');
      }
    } catch (err: any) {
      pushToast(err?.message || 'Ошибка планировщика', 'err');
    }
  };

  const handleWorkerPoolAction = async (
    action: 'pause-queue' | 'resume-queue' | 'drain-queue' | 'concurrency',
    limit?: number
  ) => {
    try {
      if (action === 'drain-queue') {
        const res = await apiFetch<{ dropped: number; status: SchedulerStatus }>('/api/scheduler/drain-queue', {
          method: 'POST',
        });
        setScheduler(res.status);
        pushToast(`Фоновая очередь очищена (снято задач: ${res.dropped}).`, 'info');
        return;
      }
      const status = await apiFetch<SchedulerStatus>(`/api/scheduler/${action}`, {
        method: 'POST',
        body: action === 'concurrency' ? JSON.stringify({ limit }) : undefined,
      });
      setScheduler(status);
      if (action === 'pause-queue') pushToast('Фоновая очередь потоков приостановлена (High-priority активен).', 'info');
      else if (action === 'resume-queue') pushToast('Фоновая очередь потоков возобновлена.', 'ok');
      else if (action === 'concurrency') pushToast(`Лимит пула потоков установлен: ${limit}.`, 'ok');
    } catch (err: any) {
      pushToast(err?.message || 'Ошибка управления очередью потоков', 'err');
    }
  };

  const handleQuickProbeSample = async () => {
    try {
      pushToast('Параллельно проверяю до 8 узлов (DNS / TCP / TLS)…', 'info');
      const res = await apiFetch<{
        probed: number;
        summary?: { tlsOk: number; tcpOk: number; offline: number };
        servers: PublicServerItem[];
      }>('/api/public/probe-sample', { method: 'POST' }, false);
      if (res.servers?.length) setPublicServers(res.servers);
      const s = res.summary;
      pushToast(
        s
          ? `Проверено ${res.probed} узлов · TLS OK: ${s.tlsOk} · TCP OK: ${s.tcpOk} · Offline: ${s.offline}`
          : `Проверено узлов: ${res.probed}`,
        'ok'
      );
    } catch (err: any) {
      pushToast(err?.message || 'Не удалось проверить узлы', 'err');
    }
  };

  const isCabinetTab = CABINET_NAV.some((item) => item.id === activeTab);
  const activeNavMeta =
    [...PUBLIC_NAV, ...CABINET_NAV, ...PLANNED_NAV].find((item) => item.id === activeTab) || PUBLIC_NAV[0];

  // Combine public server pool with Firestore nodes when admin is signed in
  const displayedServers: PublicServerItem[] =
    publicServers.length > 0
      ? publicServers
      : nodes.slice(0, 40).map((n) => ({
          id: n.id,
          protocol: n.protocol,
          hostname: n.hostname,
          port: n.port,
          label: n.label,
          country: n.country,
          countryCode: n.countryCode,
          geoConfidence: n.geoConfidence,
          probeStatus: n.probeStatus,
          latencyMs: n.latencyMs,
          lastChecked: n.lastChecked,
        }));

  return (
    <div className="min-h-screen tg-viewport-root flex flex-col">
      <NotebookInkFilter />
      {/* Real-time multiplayer pen cursors, ink trails & click ripples */}
      <LiveCursors
        users={realtime.users}
        selfId={realtime.selfId}
        ripples={realtime.ripples}
        trails={realtime.trails}
        enabled={cursorsEnabled}
      />

      {/* Unified Notebook Sheet (no left sidebar — menu lives inside the notebook) */}
      <div className="notebook-page-shell flex-1 w-full max-w-5xl mx-auto px-3 sm:px-6 lg:pl-12 lg:pr-8 pt-2.5 sm:pt-4 pb-24 lg:pb-12 flex flex-col gap-4">
        {/* Compact inner notebook header */}
        <header className="pt-1 pb-2.5 border-b border-dashed border-[#174A83]/40 flex flex-col gap-2.5 shrink-0">
          <div className="flex items-center justify-between gap-2">
            {/* Brand + active sheet title + live online count */}
            <button
              onClick={() => handleNavigate('home')}
              className="flex items-center gap-2 min-w-0 text-left cursor-pointer group"
              title="На главную страницу тетради"
            >
              <AntennaSchematic className="w-7 h-7 sm:w-8 sm:h-8 shrink-0" />
              <div className="min-w-0 flex items-baseline gap-2">
                <span className="font-handwriting text-2xl sm:text-3xl font-bold text-[#174A83] leading-none whitespace-nowrap paper-halo group-hover:wavy-ink-underline">
                  NEXUS VPN
                </span>
                <span className="hidden sm:inline font-mono text-[10px] text-[#252525]/60 whitespace-nowrap">
                  онлайн: {realtime.onlineCount}
                </span>
              </div>
            </button>

            {/* Right controls — transparent ink outlined, handwritten text */}
            <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
              <button
                onClick={() => {
                  miniApp.haptic('light');
                  setCursorsEnabled((v) => !v);
                }}
                className={`inline-flex items-center gap-1 px-2 py-1 text-xs font-notes rounded cursor-pointer whitespace-nowrap shrink-0 transition-colors border ${
                  cursorsEnabled
                    ? 'border-[#174A83]/55 text-[#174A83] wavy-ink-underline'
                    : 'border-dashed border-[#174A83]/30 text-[#252525]/55'
                }`}
                title={cursorsEnabled ? 'Скрыть курсоры других пользователей' : 'Показать курсоры других пользователей'}
              >
                <MousePointer2 className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden sm:inline">Курсоры</span>
                <span className="font-mono text-[10px] tabular-nums">{Math.max(0, realtime.onlineCount - 1)}</span>
              </button>

              <button
                onClick={() => setCmdPaletteOpen(true)}
                className="inline-flex items-center gap-1.5 px-2 py-1 text-xs font-notes border border-dashed border-[#174A83]/45 text-[#174A83] rounded hover:border-[#174A83] hover:bg-[#174A83]/5 cursor-pointer whitespace-nowrap shrink-0"
                title="Быстрый поиск (Ctrl+K)"
                aria-label="Быстрый поиск"
              >
                <Search className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden md:inline">Поиск</span>
                <kbd className="hidden lg:inline font-mono text-[10px] text-[#174A83]/70">⌘K</kbd>
              </button>

              <button
                onClick={() => void (user ? loadCabinetData() : loadPublicOverview())}
                disabled={loadingData}
                className="inline-flex items-center gap-1 px-2 py-1 text-xs font-notes border border-dashed border-[#174A83]/45 text-[#174A83] rounded hover:border-[#174A83] hover:bg-[#174A83]/5 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
                title="Обновить"
                aria-label="Обновить данные"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loadingData ? 'animate-spin' : ''}`} />
                <span className="hidden sm:inline">Обновить</span>
              </button>

              {isSignedInAny ? (
                <button
                  onClick={handleSignOutAll}
                  className="inline-flex items-center gap-1 px-2 py-1 text-xs font-notes border border-dashed border-[#C34438]/55 text-[#C34438] rounded hover:bg-[#C34438]/5 cursor-pointer whitespace-nowrap shrink-0"
                  title="Выйти"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Выйти</span>
                </button>
              ) : (
                <button
                  onClick={() => handleNavigate('telegram')}
                  className="ink-btn-primary inline-flex items-center gap-1 px-2.5 py-1 text-xs sm:text-sm cursor-pointer whitespace-nowrap shrink-0"
                >
                  <Send className="w-3.5 h-3.5 shrink-0" />
                  <span className="hidden sm:inline">Войти</span>
                </button>
              )}
            </div>
          </div>

          {/* Inner Notebook Index Menu (horizontal scrollable tabs directly on grid paper) */}
          <nav aria-label="Разделы тетради" className="space-y-1.5">
            <div className="flex items-center gap-1.5 sm:gap-2 overflow-x-auto no-scrollbar pb-0.5">
              {[...PUBLIC_NAV, ...CABINET_NAV].map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => {
                      miniApp.haptic('light');
                      handleNavigate(item.id);
                    }}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-sm font-notes whitespace-nowrap shrink-0 cursor-pointer transition-colors border ${
                      active
                        ? 'border-[#174A83] text-[#174A83] font-semibold pen-underline wavy-ink-underline'
                        : 'border-transparent text-[#252525]/80 hover:text-[#174A83] hover:border-dashed hover:border-[#174A83]/40'
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5 shrink-0" />
                    <span>{item.label}</span>
                  </button>
                );
              })}

              <button
                onClick={() => setShowMoreTabs((v) => !v)}
                className="inline-flex items-center gap-1 px-2 py-1 text-xs font-notes text-[#174A83]/80 border border-dashed border-[#174A83]/35 rounded hover:border-[#174A83] hover:text-[#174A83] whitespace-nowrap shrink-0 cursor-pointer ml-auto"
                aria-expanded={showMoreTabs}
              >
                <BookOpen className="w-3.5 h-3.5 shrink-0" />
                <span>Ещё листы</span>
                {showMoreTabs ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
              </button>
            </div>

            {showMoreTabs && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-dotted border-[#174A83]/30">
                <span className="font-script text-xs text-[#252525]/60 mr-1">Черновики фаз:</span>
                {PLANNED_NAV.map((item) => {
                  const Icon = item.icon;
                  const active = activeTab === item.id;
                  return (
                    <button
                      key={item.id}
                      onClick={() => {
                        miniApp.haptic('light');
                        handleNavigate(item.id);
                      }}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 text-xs font-notes rounded border cursor-pointer whitespace-nowrap ${
                        active
                          ? 'border-[#174A83] text-[#174A83] pen-underline'
                          : 'border-dashed border-[#174A83]/30 text-[#252525]/70 hover:text-[#174A83]'
                      }`}
                    >
                      <Icon className="w-3 h-3 shrink-0" />
                      <span>{item.label}</span>
                      {item.phase && <span className="font-mono text-[9px] text-[#C34438]/80">{item.phase}</span>}
                    </button>
                  );
                })}
                <span className="ml-auto font-notes text-xs text-[#174A83]/75 truncate max-w-[200px]">
                  {displayName} · {user ? `Google (${userRole})` : tgUser ? 'Telegram' : 'Гость'} · {country?.countryCode || '—'}
                </span>
              </div>
            )}
          </nav>

          {/* Compact mobile/Mini App status whisper */}
          <div className="flex sm:hidden items-center justify-between text-[11px] font-notes text-[#252525]/65">
            <span className="truncate">
              Лист: <strong className="text-[#174A83]">{activeNavMeta.label}</strong>
              {miniApp.isMiniApp ? ' · Mini App' : ''}
            </span>
            <span className="font-mono text-[10px] tabular-nums">
              Онлайн: {realtime.onlineCount} · {country?.countryCode || '—'}
            </span>
          </div>
        </header>

        <main className="flex-1 space-y-5 min-w-0">
          {loadError && (
            <div className="border border-dashed border-[#C34438] p-3 rounded font-notes text-sm text-[#C34438] flex items-center justify-between gap-3">
              <span>{loadError}</span>
              <button onClick={() => setLoadError(null)} className="underline cursor-pointer shrink-0 font-notes">
                Закрыть
              </button>
            </div>
          )}

          {activeTab === 'home' && (
            <PublicHomeView
              country={country}
              trial={trial}
              servers={displayedServers}
              scheduler={scheduler}
              onlineCount={realtime.onlineCount}
              presenceUsers={realtime.users}
              selfId={realtime.selfId}
              wsConnected={realtime.connected}
              wsRttMs={realtime.wsRttMs}
              agentEntries={realtime.agentEntries}
              geminiConfigured={geminiConfigured}
              telegramStatus={telegramStatus}
              authorName={displayName}
              chatMessages={agentChat.messages}
              chatBusy={agentChat.busy}
              onSendChat={agentChat.sendMessage}
              onResetChat={agentChat.resetConversation}
              recommendation={aiRecommendation}
              onRecommendationUpdated={setAiRecommendation}
              pendingTrialFilter={pendingTrialFilter}
              onClearPendingTrialFilter={() => setPendingTrialFilter(null)}
              isMiniApp={miniApp.isMiniApp}
              miniAppPlatform={miniApp.platform}
              onHaptic={miniApp.haptic}
              onShareUrl={miniApp.shareUrl}
              onRefreshTrial={refreshTrialOnly}
              onRefreshOverview={loadPublicOverview}
              onServersUpdated={setPublicServers}
              onSendWsPing={realtime.sendPing}
              cursorsEnabled={cursorsEnabled}
              onToggleCursors={() => setCursorsEnabled((v) => !v)}
              onSendCursorWave={realtime.sendCursorWave}
              onOpenAiChat={() => handleNavigate('ai_chat')}
              onOpenTelegram={() => handleNavigate('telegram')}
              onOpenCabinet={() => handleNavigate('dashboard')}
            />
          )}

          {activeTab === 'ai_chat' && (
            <div className="max-w-3xl mx-auto">
              <AgentChatWidget
                messages={agentChat.messages}
                busy={agentChat.busy}
                geminiConfigured={geminiConfigured}
                authorName={displayName}
                isMiniApp={miniApp.isMiniApp}
                mode="fullscreen"
                onSend={agentChat.sendMessage}
                onReset={agentChat.resetConversation}
                onCopyText={handleCopyFromChat}
                onShareUrl={(url, text) => void miniApp.shareUrl(url, text)}
                onApplyTrialAction={handleApplyTrialAction}
                onHaptic={miniApp.haptic}
              />
            </div>
          )}

          {activeTab === 'telegram' && (
            <TelegramView
              telegramStatus={telegramStatus}
              telegramUser={tgUser}
              isAdmin={isAdmin}
              isMiniApp={miniApp.isMiniApp}
              miniAppPlatform={miniApp.platform}
              onHaptic={miniApp.haptic}
              onTelegramLogin={handleTelegramLogin}
              onTelegramLogout={handleTelegramLogout}
              onRefreshOverview={loadPublicOverview}
            />
          )}

          {/* Optional Cabinet gate only when opening private admin/Firestore sections */}
          {isCabinetTab && !user && (
            <div className="notebook-card max-w-xl mx-auto p-6 sm:p-8 space-y-4 text-center">
              <p className="font-script text-sm text-[#174A83]">Личный кабинет необязателен</p>
              <h2 className="font-handwriting text-3xl font-bold text-[#174A83]">
                Вход в кабинет управления
              </h2>
              <p className="font-notes text-base text-[#252525]/85">
                Главная страница, пробная подписка, чат с ИИ-агентом и Telegram доступны без входа. Для управления источниками и Firestore-базой войдите через Google.
              </p>
              {authError && (
                <div className="border border-dashed border-[#C34438] p-2.5 rounded font-notes text-sm text-[#C34438]">
                  {authError}
                </div>
              )}
              <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                <button
                  onClick={handleGoogleSignIn}
                  disabled={signingIn}
                  className="ink-btn-primary inline-flex items-center gap-2 px-5 py-2 text-sm disabled:opacity-50 cursor-pointer"
                >
                  {signingIn ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Globe className="w-4 h-4" />}
                  Войти через Google
                </button>
                <button
                  onClick={() => handleNavigate('telegram')}
                  className="ink-btn-secondary inline-flex items-center gap-2 px-5 py-2 text-sm cursor-pointer"
                >
                  <Send className="w-4 h-4" />
                  Войти через Telegram
                </button>
              </div>
            </div>
          )}

          {isCabinetTab && user && !isAdmin && (
            <div className="border border-[#E89A36] bg-[#E89A36]/10 p-3 rounded font-mono text-xs text-[#252525]">
              Режим только чтения (роль: <strong>{userRole}</strong>). Управление источниками, импортом, пробами и настройками доступно верифицированному администратору.
            </div>
          )}

          {activeTab === 'dashboard' && user && (
            <DashboardView
              sources={sources}
              nodes={nodes}
              quarantineItems={quarantineItems}
              events={events}
              scheduler={scheduler}
              healthStatus={healthStatus}
              isAdmin={isAdmin}
              onRefresh={() => void loadCabinetData()}
              onNavigate={handleNavigate}
              onSchedulerAction={handleSchedulerAction}
              onWorkerPoolAction={handleWorkerPoolAction}
            />
          )}

          {activeTab === 'sources' && user && (
            <SourcesView
              sources={sources}
              sourceRuns={sourceRuns}
              nodes={nodes}
              quarantineItems={quarantineItems}
              isAdmin={isAdmin}
              actorEmail={user.email || 'unknown'}
              actorUid={user.uid}
              onDataChanged={loadCabinetData}
            />
          )}

          {activeTab === 'nodes' && user && (
            <NodesView nodes={nodes} isAdmin={isAdmin} onDataChanged={loadCabinetData} />
          )}

          {activeTab === 'agents' && user && (
            <AgentsView agents={agents} isAdmin={isAdmin} onRefreshAgents={loadAgents} />
          )}

          {activeTab === 'ai' && user && (
            <AiControlView sources={sources} nodes={nodes} isAdmin={isAdmin} />
          )}

          {activeTab === 'monitoring' && user && (
            <MonitoringView events={events} auditLogs={auditLogs} isAdmin={isAdmin} />
          )}

          {activeTab === 'settings' && user && (
            <SettingsView
              settings={settings}
              scheduler={scheduler}
              isAdmin={isAdmin}
              actorEmail={user.email || 'unknown'}
              actorUid={user.uid}
              onSaved={loadCabinetData}
            />
          )}

          {activeTab === 'subscriptions' && (
            <NotImplementedView
              title="Individual Subscriptions & Exporters"
              phase="PHASE 5"
              description="Синхронизация персональных подписок и постоянных токенов запланирована на фазу 5. Временная 30-минутная пробная ссылка уже работает на Главной странице."
            />
          )}

          {activeTab === 'family' && (
            <NotImplementedView
              title="Family & Device Profiles"
              phase="PHASE 5"
              description="Управление семейными профилями, политиками выбора узлов, квотами и изоляцией клиентских токенов запланировано на фазу 5."
            />
          )}

          {activeTab === 'map' && (
            <NotImplementedView
              title="Global Network Map"
              phase="PHASE 6"
              description="Интерактивная карта маршрутизации на базе MapLibre GL и внешнего GeoIP/ASN-провайдера появится на фазе 6."
            />
          )}

          {activeTab === 'lab' && (
            <NotImplementedView
              title="Tunnel Probe Laboratory"
              phase="PHASE 6"
              description="Глубокие проверки реальных VPN-туннелей (xray / sing-box) и измерение пропускной способности требуют отдельного Cloud Run worker-сервиса."
            />
          )}
        </main>
      </div>

      <CommandPalette
        open={cmdPaletteOpen}
        onClose={() => setCmdPaletteOpen(false)}
        navItems={[...PUBLIC_NAV, ...CABINET_NAV, ...PLANNED_NAV].map((n) => ({ id: n.id, label: n.label }))}
        servers={displayedServers}
        onNavigate={handleNavigate}
        onRefresh={() => {
          void (user ? loadCabinetData() : loadPublicOverview());
          pushToast('Обновление данных…', 'info');
        }}
        onRunProbeSample={() => void handleQuickProbeSample()}
        onMeasurePing={() => {
          realtime.sendPing();
          pushToast('Запрос пинга отправлен через WebSocket', 'info');
        }}
      />

      {/* Inline notebook sheet switcher popup for mobile / Telegram Mini App */}
      {mobileMenuOpen && (
        <div
          className="lg:hidden fixed inset-0 z-50 flex flex-col justify-end"
          onClick={() => setMobileMenuOpen(false)}
        >
          <div className="mx-3 mb-16 notebook-card p-4 space-y-3 bg-[#F4EBD8]/92 backdrop-blur-[2px]" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between border-b border-dashed border-[#174A83]/35 pb-2">
              <span className="font-handwriting text-2xl font-bold text-[#174A83]">Оглавление тетради</span>
              <button
                onClick={() => setMobileMenuOpen(false)}
                className="p-1 text-[#174A83] cursor-pointer"
                aria-label="Закрыть оглавление"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {[...PUBLIC_NAV, ...CABINET_NAV, ...PLANNED_NAV].map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => {
                      miniApp.haptic('light');
                      handleNavigate(item.id);
                    }}
                    className={`flex items-center gap-2 px-2.5 py-2 rounded text-left text-sm font-notes cursor-pointer border ${
                      active
                        ? 'border-[#174A83] text-[#174A83] font-semibold pen-underline'
                        : 'border-dashed border-[#174A83]/30 text-[#252525]/85 hover:border-[#174A83]'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </div>
            <div className="flex items-center justify-between pt-2 border-t border-dotted border-[#174A83]/30 text-xs font-notes text-[#174A83]">
              <button
                onClick={() => setCursorsEnabled((v) => !v)}
                className="inline-flex items-center gap-1 underline cursor-pointer"
              >
                <MousePointer2 className="w-3.5 h-3.5" />
                {cursorsEnabled ? 'Скрыть курсоры' : 'Показать курсоры'}
              </button>
              <span className="truncate">{displayName}</span>
            </div>
          </div>
        </div>
      )}

      {/* Sticky Mobile / Telegram Mini App Bottom Thumb Bar (transparent over paper) */}
      <nav
        aria-label="Быстрая навигация Mini App"
        className="lg:hidden fixed bottom-0 inset-x-0 z-40 pb-safe-bottom bg-[#F4EBD8]/78 backdrop-blur-[3px] border-t border-dashed border-[#174A83]/40"
      >
        <div className="grid grid-cols-5 h-14 font-notes text-[12px]">
          {(
            [
              { id: 'home', label: 'Главная', icon: Home },
              { id: 'ai_chat', label: 'ИИ-Чат', icon: MessageSquare },
              { id: 'telegram', label: 'Бот', icon: Send },
              { id: 'dashboard', label: 'Обзор', icon: LayoutDashboard },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => {
                  miniApp.haptic('light');
                  handleNavigate(item.id);
                }}
                className={`flex flex-col items-center justify-center gap-0.5 px-1 transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'text-[#174A83] font-semibold pen-underline'
                    : 'text-[#252525]/70 hover:text-[#174A83]'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            );
          })}
          <button
            onClick={() => {
              miniApp.haptic('light');
              setMobileMenuOpen((v) => !v);
            }}
            className={`flex flex-col items-center justify-center gap-0.5 px-1 transition-colors cursor-pointer whitespace-nowrap ${
              mobileMenuOpen ? 'text-[#174A83] font-semibold' : 'text-[#252525]/70 hover:text-[#174A83]'
            }`}
          >
            <BookOpen className="w-4 h-4 shrink-0" />
            <span>Листы</span>
          </button>
        </div>
      </nav>
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <ToastProvider>
        <NexusApp />
      </ToastProvider>
    </ErrorBoundary>
  );
}
