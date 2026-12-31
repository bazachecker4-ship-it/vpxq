/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  Activity,
  Bot,
  Database,
  FlaskConical,
  Globe,
  Home,
  LayoutDashboard,
  Link2,
  LogOut,
  Map as MapIcon,
  Menu,
  MessageSquare,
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
import { AntennaSchematic } from './components/NotebookSketch';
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

  const handleQuickProbeSample = async () => {
    try {
      pushToast('Проверяю 5 узлов (DNS / TCP / TLS)…', 'info');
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
    <div className="min-h-screen tg-viewport-root flex flex-col lg:flex-row">
      {/* Real-time multiplayer cursors overlay */}
      <LiveCursors users={realtime.users} selfId={realtime.selfId} />

      {/* Mobile drawer backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 bg-[#252525]/40 z-40 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Sidebar */}
      <aside
        className={`fixed lg:sticky top-0 left-0 z-50 h-screen w-60 shrink-0 bg-[#EFE4CC] border-r border-[#174A83]/25 flex flex-col transition-transform duration-200 lg:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="h-14 px-4 border-b border-[#174A83]/25 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <AntennaSchematic className="w-8 h-8 shrink-0" />
            <div className="min-w-0">
              <div className="font-handwriting text-2xl font-bold text-[#174A83] leading-none truncate">
                NEXUS VPN
              </div>
              <div className="font-mono text-[10px] text-[#252525]/60 truncate">
                Онлайн: {realtime.onlineCount}
              </div>
            </div>
          </div>
          <button
            onClick={() => setMobileMenuOpen(false)}
            className="lg:hidden p-1 text-[#174A83] hover:bg-[#174A83]/10 rounded cursor-pointer"
            aria-label="Закрыть меню"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <nav className="flex-1 overflow-y-auto p-3 space-y-4">
          <div className="space-y-1">
            <div className="px-2 pb-1 font-mono text-[10px] uppercase tracking-wider text-[#252525]/55">
              Открытый доступ
            </div>
            {PUBLIC_NAV.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => handleNavigate(item.id)}
                  className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded text-left text-sm transition-colors cursor-pointer whitespace-nowrap ${
                    active ? 'bg-[#174A83] text-[#F4EBD8] font-medium' : 'text-[#252525] hover:bg-[#174A83]/10'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate font-notes">{item.label}</span>
                  </span>
                </button>
              );
            })}
          </div>

          <div className="space-y-1 pt-3 border-t border-[#174A83]/20">
            <div className="px-2 pb-1 font-mono text-[10px] uppercase tracking-wider text-[#252525]/55">
              Кабинет (опционально)
            </div>
            {CABINET_NAV.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => handleNavigate(item.id)}
                  className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded text-left text-sm transition-colors cursor-pointer whitespace-nowrap ${
                    active ? 'bg-[#174A83] text-[#F4EBD8] font-medium' : 'text-[#252525] hover:bg-[#174A83]/10'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate font-notes">{item.label}</span>
                  </span>
                  {item.phase && (
                    <span className={`font-mono text-[10px] shrink-0 ${active ? 'text-[#F4EBD8]/80' : 'text-[#174A83]/70'}`}>
                      {item.phase}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="space-y-1 pt-3 border-t border-[#174A83]/20">
            <div className="px-2 pb-1 font-mono text-[10px] uppercase tracking-wider text-[#252525]/55">
              Будущие фазы
            </div>
            {PLANNED_NAV.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  onClick={() => handleNavigate(item.id)}
                  className={`w-full flex items-center justify-between gap-2 px-3 py-2 rounded text-left text-sm transition-colors cursor-pointer whitespace-nowrap ${
                    active ? 'bg-[#174A83] text-[#F4EBD8] font-medium' : 'text-[#252525]/70 hover:bg-[#174A83]/10'
                  }`}
                >
                  <span className="flex items-center gap-2.5 min-w-0">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate font-notes">{item.label}</span>
                  </span>
                  {item.phase && (
                    <span className={`font-mono text-[10px] shrink-0 ${active ? 'text-[#F4EBD8]/80' : 'text-[#C34438]/80'}`}>
                      {item.phase}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </nav>

        <div className="p-3 border-t border-[#174A83]/25 font-mono text-[11px] space-y-1 shrink-0">
          <div className="text-[#174A83] font-semibold truncate">{displayName}</div>
          <div className="flex items-center justify-between text-[#252525]/65">
            <span>{user ? `Google · ${userRole}` : tgUser ? 'Telegram' : 'Гость'}</span>
            <span>{country?.countryCode || '—'}</span>
          </div>
        </div>
      </aside>

      {/* Main workspace */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="sticky top-0 z-30 h-14 px-4 sm:px-6 bg-[#F4EBD8]/95 backdrop-blur-sm border-b border-[#174A83]/25 flex items-center justify-between gap-3 shrink-0">
          {/* Zone 1: Mobile drawer + Breadcrumb title */}
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-1.5 text-[#174A83] hover:bg-[#174A83]/10 rounded cursor-pointer shrink-0"
              aria-label="Открыть меню"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-baseline gap-2 min-w-0">
              <span className="font-mono text-xs text-[#252525]/55 hidden sm:inline whitespace-nowrap">
                NEXUS VPN /
              </span>
              <h1 className="font-handwriting text-2xl font-bold text-[#174A83] truncate whitespace-nowrap">
                {activeNavMeta.label}
              </h1>
            </div>
          </div>

          {/* Zone 2: Global Command Palette trigger (Ctrl+K) */}
          <button
            onClick={() => setCmdPaletteOpen(true)}
            className="hidden md:flex items-center justify-between gap-4 w-72 px-3 py-1.5 rounded border border-[#174A83]/30 bg-[#F8F3E9] hover:border-[#174A83] text-xs font-mono text-[#252525]/65 transition-colors cursor-pointer shrink-0"
            title="Быстрый поиск (Ctrl+K)"
          >
            <span className="flex items-center gap-2 truncate">
              <Search className="w-3.5 h-3.5 text-[#174A83] shrink-0" />
              <span className="truncate">Поиск: серверы, 66 списков…</span>
            </span>
            <kbd className="px-1.5 py-0.5 text-[10px] border border-[#174A83]/25 rounded bg-[#F4EBD8] text-[#174A83] shrink-0">
              Ctrl+K
            </kbd>
          </button>

          {/* Zone 3: Refresh + Primary Auth CTA */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={() => setCmdPaletteOpen(true)}
              className="md:hidden p-1.5 border border-[#174A83]/35 text-[#174A83] rounded hover:bg-[#174A83]/10 cursor-pointer shrink-0"
              aria-label="Быстрый поиск"
            >
              <Search className="w-4 h-4" />
            </button>

            <button
              onClick={() => void (user ? loadCabinetData() : loadPublicOverview())}
              disabled={loadingData}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-mono border border-[#174A83]/40 text-[#174A83] rounded hover:bg-[#174A83]/10 disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
              title="Обновить"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingData ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">Обновить</span>
            </button>

            {isSignedInAny ? (
              <button
                onClick={handleSignOutAll}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-mono border border-[#C34438]/40 text-[#C34438] rounded hover:bg-[#C34438]/10 cursor-pointer whitespace-nowrap shrink-0"
                title="Выйти"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Выйти</span>
              </button>
            ) : (
              <button
                onClick={() => handleNavigate('telegram')}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono bg-[#174A83] text-[#F4EBD8] rounded hover:bg-[#174A83]/90 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Send className="w-3.5 h-3.5" />
                <span className="hidden sm:inline">Войти (TG / Кабинет)</span>
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 p-4 pb-24 sm:p-6 sm:pb-24 lg:p-8 lg:pb-8 max-w-7xl w-full mx-auto space-y-5">
          {loadError && (
            <div className="border border-[#C34438] bg-[#C34438]/5 p-3 rounded font-mono text-xs text-[#C34438] flex items-center justify-between gap-3">
              <span>{loadError}</span>
              <button onClick={() => setLoadError(null)} className="underline cursor-pointer shrink-0">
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
              <p className="font-notes text-sm text-[#252525]/80">
                Главная страница, пробная подписка, чат с ИИ-агентом и Telegram доступны без входа. Для управления источниками и Firestore-базой войдите через Google.
              </p>
              {authError && (
                <div className="border border-[#C34438] bg-[#C34438]/5 p-2.5 rounded font-mono text-xs text-[#C34438]">
                  {authError}
                </div>
              )}
              <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                <button
                  onClick={handleGoogleSignIn}
                  disabled={signingIn}
                  className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#174A83] text-[#F4EBD8] font-mono text-xs rounded hover:bg-[#174A83]/90 disabled:opacity-50 cursor-pointer"
                >
                  {signingIn ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Globe className="w-4 h-4" />}
                  Войти через Google
                </button>
                <button
                  onClick={() => handleNavigate('telegram')}
                  className="inline-flex items-center gap-2 px-5 py-2.5 border border-[#174A83] text-[#174A83] font-mono text-xs rounded hover:bg-[#174A83]/10 cursor-pointer"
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

      {/* Sticky Mobile / Telegram Mini App Bottom Navigation Bar */}
      <nav
        aria-label="Быстрая навигация Mini App"
        className="lg:hidden fixed bottom-0 inset-x-0 z-40 pb-safe-bottom bg-[#F4EBD8]/95 backdrop-blur-sm border-t border-[#174A83]/25"
      >
        <div className="grid grid-cols-5 h-14 font-mono text-[10px]">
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
                    ? 'text-[#174A83] font-semibold bg-[#174A83]/10'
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
              setMobileMenuOpen(true);
            }}
            className="flex flex-col items-center justify-center gap-0.5 px-1 text-[#252525]/70 hover:text-[#174A83] transition-colors cursor-pointer whitespace-nowrap"
          >
            <Menu className="w-4 h-4 shrink-0" />
            <span>Меню</span>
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
