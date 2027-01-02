/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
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
import { apiFetch, registerAuthTokenGetter } from './lib/api';
import { lazyWithRetry, prefetchModule, startBackgroundPreload } from './lib/lazyPreload';
import { useRealtime } from './hooks/useRealtime';
import { useTelegramMiniApp } from './hooks/useTelegramMiniApp';
import { useAgentChat } from './hooks/useAgentChat';
import { ErrorBoundary } from './components/ErrorBoundary';
import { MiniLoadProgress } from './components/MiniLoadProgress';
import { ToastProvider, useToast } from './components/ToastContext';
import { RefreshAuthMenu } from './components/RefreshAuthMenu';
import { AntennaSchematic, NotebookInkFilter } from './components/NotebookSketch';
import type {
  Agent,
  AiNodeRecommendation,
  AuditLog,
  ChatTrialAction,
  CurationPolicy,
  MonitoringEvent,
  PublicServerItem,
  PublicTunnelStatus,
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

import { PublicHomeView } from './components/PublicHomeView';

const loadLiveCursors = () => import('./components/LiveCursors');
const loadTelegramView = () => import('./components/TelegramView');
const loadCommandPalette = () => import('./components/CommandPalette');
const loadMiniBrowserModal = () => import('./components/MiniBrowserModal');
const loadAgentChatWidget = () => import('./components/AgentChatWidget');
const loadDashboardView = () => import('./components/DashboardView');
const loadSourcesView = () => import('./components/SourcesView');
const loadNodesView = () => import('./components/NodesView');
const loadSecondaryViews = () => import('./components/SecondaryViews');
const loadBandwidthProbe = () => import('./components/BandwidthProbePanel');
const loadFirebaseLib = () => import('./lib/firebase');
const loadFirestoreStore = () => import('./lib/firestoreStore');

const LiveCursors = lazyWithRetry(() => loadLiveCursors().then((m) => ({ default: m.LiveCursors })));
const TelegramView = lazyWithRetry(() => loadTelegramView().then((m) => ({ default: m.TelegramView })));
const CommandPalette = lazyWithRetry(() => loadCommandPalette().then((m) => ({ default: m.CommandPalette })));
const MiniBrowserModal = lazyWithRetry(() => loadMiniBrowserModal().then((m) => ({ default: m.MiniBrowserModal })));
const AgentChatWidget = lazyWithRetry(() => loadAgentChatWidget().then((m) => ({ default: m.AgentChatWidget })));
const DashboardView = lazyWithRetry(() => loadDashboardView().then((m) => ({ default: m.DashboardView })));
const SourcesView = lazyWithRetry(() => loadSourcesView().then((m) => ({ default: m.SourcesView })));
const NodesView = lazyWithRetry(() => loadNodesView().then((m) => ({ default: m.NodesView })));
const AgentsView = lazyWithRetry(() => loadSecondaryViews().then((m) => ({ default: m.AgentsView })));
const AiControlView = lazyWithRetry(() => loadSecondaryViews().then((m) => ({ default: m.AiControlView })));
const MonitoringView = lazyWithRetry(() => loadSecondaryViews().then((m) => ({ default: m.MonitoringView })));
const SettingsView = lazyWithRetry(() => loadSecondaryViews().then((m) => ({ default: m.SettingsView })));
const NotImplementedView = lazyWithRetry(() => loadSecondaryViews().then((m) => ({ default: m.NotImplementedView })));

const ADMIN_EMAIL = 'bazachecker@gmail.com';
function isVerifiedAdminUser(u: User | null): boolean {
  return Boolean(u && u.emailVerified && u.email?.toLowerCase() === ADMIN_EMAIL);
}

const SheetFallback: React.FC<{ label?: string }> = ({ label }) => (
  <div className="notebook-card-dashed p-6 my-2 flex items-center justify-center gap-2 font-notes text-sm text-[#174A83]/80">
    <RefreshCw className="w-4 h-4 animate-spin shrink-0" />
    <span>{label || 'Открываем лист тетради…'}</span>
  </div>
);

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
  tunnel?: PublicTunnelStatus;
}

interface CountryInfo {
  countryCode: string;
  countryName: string;
  detectedFrom: string;
}

const TG_STORAGE_KEY = 'nexus_tg_user';
const TG_TOKEN_KEY = 'nexus_tg_session_token';
const COUNTRY_STORAGE_KEY = 'nexus_user_country';

function loadStoredCountry(): string {
  try {
    const raw = (localStorage.getItem(COUNTRY_STORAGE_KEY) || 'AUTO').trim().toUpperCase();
    if (raw === 'AUTO' || raw === 'ALL' || /^[A-Z]{2}$/.test(raw)) return raw;
    return 'AUTO';
  } catch {
    return 'AUTO';
  }
}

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
  const [miniBrowserOpen, setMiniBrowserOpen] = useState(false);
  const [miniBrowserUrl, setMiniBrowserUrl] = useState('');

  const openMiniBrowser = useCallback((url?: string) => {
    if (url) setMiniBrowserUrl(url);
    setMiniBrowserOpen(true);
  }, []);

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
  const [selectedCountry, setSelectedCountry] = useState<string>(() => loadStoredCountry());
  const [trial, setTrial] = useState<TrialInfo | null>(null);
  const [liveSubUrl, setLiveSubUrl] = useState<string>('');
  const [curationPolicy, setCurationPolicy] = useState<CurationPolicy | null>(null);
  const [publicServers, setPublicServers] = useState<PublicServerItem[]>([]);
  const [scheduler, setScheduler] = useState<SchedulerStatus | null>(null);
  const [geminiConfigured, setGeminiConfigured] = useState(false);
  const [telegramStatus, setTelegramStatus] = useState<TelegramStatus | null>(null);
  const [tunnelStatus, setTunnelStatus] = useState<PublicTunnelStatus | null>(null);
  const [tunnelBusy, setTunnelBusy] = useState(false);
  const [aiRecommendation, setAiRecommendation] = useState<AiNodeRecommendation | null>(null);
  const [pendingTrialFilter, setPendingTrialFilter] = useState<ChatTrialAction | null>(null);

  const handleSelectCountry = useCallback((code: string) => {
    const normalized = (code || 'AUTO').trim().toUpperCase();
    const safe = normalized === 'AUTO' || normalized === 'ALL' || /^[A-Z]{2}$/.test(normalized) ? normalized : 'AUTO';
    setSelectedCountry(safe);
    try {
      localStorage.setItem(COUNTRY_STORAGE_KEY, safe);
    } catch {
      // ignore storage quota errors
    }
  }, []);

  const effectiveCountryCode =
    selectedCountry !== 'AUTO'
      ? selectedCountry
      : country?.countryCode && country.countryCode !== 'UNK'
      ? country.countryCode
      : 'ALL';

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

  const isAdmin = isVerifiedAdminUser(user) && userRole === 'admin';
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
      visitorCountry: effectiveCountryCode,
      selectedCountry,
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

  const tunnelRetryTimerRef = useRef<number | null>(null);

  const loadPublicOverview = useCallback(async () => {
    try {
      const data = await apiFetch<{
        country: CountryInfo;
        trial: TrialInfo;
        liveSubUrl?: string;
        curationPolicy?: CurationPolicy;
        servers: PublicServerItem[];
        scheduler?: SchedulerStatus;
        geminiConfigured: boolean;
        telegram: TelegramStatus;
        tunnel?: PublicTunnelStatus;
      }>('/api/public/overview', {}, false);
      setCountry(data.country);
      setTrial(data.trial);
      if (data.liveSubUrl) setLiveSubUrl(data.liveSubUrl);
      if (data.curationPolicy) setCurationPolicy(data.curationPolicy);
      setPublicServers(data.servers || []);
      if (data.scheduler) setScheduler(data.scheduler);
      setGeminiConfigured(Boolean(data.geminiConfigured));
      setTelegramStatus(data.telegram);
      if (data.tunnel) {
        setTunnelStatus(data.tunnel);
        if (data.tunnel.connecting && !data.tunnel.active && tunnelRetryTimerRef.current === null) {
          tunnelRetryTimerRef.current = window.setTimeout(() => {
            tunnelRetryTimerRef.current = null;
            void loadPublicOverview();
          }, 2800);
        }
      }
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

  const handleRestartTunnel = useCallback(async (provider?: 'localtunnel' | 'localhost.run') => {
    if (tunnelBusy) return;
    setTunnelBusy(true);
    try {
      const res = await apiFetch<{
        tunnel: PublicTunnelStatus;
        trial?: TrialInfo;
        liveSubUrl?: string;
        telegram?: TelegramStatus;
      }>(
        '/api/public/tunnel/restart',
        {
          method: 'POST',
          body: provider ? JSON.stringify({ provider }) : undefined,
        },
        false
      );
      setTunnelStatus(res.tunnel);
      if (res.trial) setTrial(res.trial);
      if (res.liveSubUrl) setLiveSubUrl(res.liveSubUrl);
      if (res.telegram) setTelegramStatus(res.telegram);
      if (res.tunnel?.active && res.tunnel.url) {
        miniApp.haptic('success');
        pushToast(`Проверенный домен готов: ${res.tunnel.url.replace(/^https:\/\//, '')}`, 'ok');
      } else {
        pushToast(
          provider === 'localhost.run'
            ? 'Переключаю и проверяю localhost.run (без пароля в браузере)…'
            : 'Подключаю и проверяю проверенный домен LocalTunnel…',
          'info'
        );
      }
    } catch (err: any) {
      miniApp.haptic('error');
      pushToast(err?.message || 'Не удалось обновить внешний домен.', 'err');
    } finally {
      setTunnelBusy(false);
    }
  }, [tunnelBusy, miniApp, pushToast]);

  const lastIdentifyKeyRef = useRef<string>('');
  const tgAutoAuthAttemptedRef = useRef(false);

  // Sync cursor & chat display identity (and user country) over WebSocket without duplicate emits
  useEffect(() => {
    const countryParam =
      effectiveCountryCode && effectiveCountryCode !== 'ALL' ? effectiveCountryCode : undefined;
    let nextName = realtime.selfUser?.displayName || 'Гость';
    let nextType: 'google' | 'telegram' | 'guest' = 'guest';
    if (user) {
      nextName = user.displayName || user.email?.split('@')[0] || 'Admin';
      nextType = 'google';
    } else if (tgUser) {
      nextName = tgUser.username ? `@${tgUser.username}` : tgUser.displayName;
      nextType = 'telegram';
    }
    const key = `${nextName}|${nextType}|${countryParam || ''}`;
    if (lastIdentifyKeyRef.current === key) return;
    if (nextType === 'guest' && !countryParam) return;
    lastIdentifyKeyRef.current = key;
    realtime.identify(nextName, nextType, countryParam);
  }, [user, tgUser, effectiveCountryCode, realtime.identify, realtime.selfUser?.displayName]);

  const firebaseUnsubRef = useRef<(() => void) | null>(null);

  const ensureFirebaseAuthInit = useCallback(async () => {
    if (firebaseUnsubRef.current) return;
    try {
      const [{ onAuthStateChanged }, fb] = await Promise.all([
        import('firebase/auth'),
        loadFirebaseLib(),
      ]);
      registerAuthTokenGetter(async () => {
        const cur = fb.auth.currentUser;
        return cur ? cur.getIdToken() : null;
      });
      if (!firebaseUnsubRef.current) {
        firebaseUnsubRef.current = onAuthStateChanged(fb.auth, (currentUser) => {
          setUser(currentUser);
          setAuthReady(true);
          if (currentUser) {
            try {
              localStorage.setItem('nexus_fb_hint', '1');
            } catch {
              // ignore storage errors
            }
            void fb.testConnection();
          } else {
            try {
              localStorage.removeItem('nexus_fb_hint');
            } catch {
              // ignore storage errors
            }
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
      }
    } catch (err) {
      console.warn('Deferred Firebase init failed:', err);
      setAuthReady(true);
    }
  }, []);

  // Initial fast public load + deferred background preloading of lightweight modules
  useEffect(() => {
    void loadPublicOverview();

    let cancelled = false;

    // Preload only 3 tiny public interactive chunks gently after load (heavy admin views load on hover/navigation)
    startBackgroundPreload([
      { id: 'cmd', label: 'Поиск', load: loadCommandPalette },
      { id: 'tg', label: 'Telegram', load: loadTelegramView },
      { id: 'browser', label: 'Мини-браузер', load: loadMiniBrowserModal },
    ]);

    // Only auto-load heavy Firebase SDK for returning Google users; guests stay 100% Firebase-free until Sign-In
    const initTimer = window.setTimeout(async () => {
      let shouldAutoInit = false;
      try {
        if (localStorage.getItem('nexus_fb_hint') === '1') {
          shouldAutoInit = true;
        } else if (typeof indexedDB !== 'undefined' && typeof indexedDB.databases === 'function') {
          const dbs = await indexedDB.databases();
          shouldAutoInit = dbs.some((d) => d.name === 'firebaseLocalStorageDb');
        }
      } catch {
        shouldAutoInit = false;
      }

      if (cancelled) return;
      if (shouldAutoInit) {
        void ensureFirebaseAuthInit();
      } else {
        setAuthReady(true);
      }
    }, 2600);

    return () => {
      cancelled = true;
      window.clearTimeout(initTimer);
      if (tunnelRetryTimerRef.current !== null) {
        window.clearTimeout(tunnelRetryTimerRef.current);
        tunnelRetryTimerRef.current = null;
      }
      firebaseUnsubRef.current?.();
      firebaseUnsubRef.current = null;
    };
  }, [loadPublicOverview, ensureFirebaseAuthInit]);

  // Refresh public links immediately when the verified tunnel connects, changes URL, or disconnects
  const lastSeenTunnelUrlRef = useRef<string | null>(null);
  useEffect(() => {
    const incoming = realtime.tunnelStatus;
    if (!incoming) return;
    setTunnelStatus(incoming);
    if (incoming.active && incoming.url && incoming.url !== lastSeenTunnelUrlRef.current) {
      lastSeenTunnelUrlRef.current = incoming.url;
      void loadPublicOverview();
    } else if (!incoming.active && lastSeenTunnelUrlRef.current !== null) {
      lastSeenTunnelUrlRef.current = null;
      void loadPublicOverview();
    }
  }, [realtime.tunnelStatus, loadPublicOverview]);

  // Auto-authenticate when Telegram Mini App initData becomes available (handles deferred script)
  useEffect(() => {
    if (!miniApp.initData || tgAutoAuthAttemptedRef.current || tgUser) return;
    tgAutoAuthAttemptedRef.current = true;
    apiFetch<{ user: TelegramSessionUser }>(
      '/api/auth/telegram',
      { method: 'POST', body: JSON.stringify({ initData: miniApp.initData }) },
      false
    )
      .then((res) => {
        localStorage.setItem(TG_STORAGE_KEY, JSON.stringify(res.user));
        localStorage.setItem(TG_TOKEN_KEY, res.user.sessionToken);
        setTgUser(res.user);
      })
      .catch((err) => console.warn('Telegram WebApp auth skipped:', err));
  }, [miniApp.initData, tgUser]);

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
      if (h.tunnel) setTunnelStatus(h.tunnel);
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
    const fb = await loadFirebaseLib();
    const currentUser = fb.auth.currentUser;
    if (!currentUser) {
      await loadHealth();
      if (tgUser) await loadAgents();
      return;
    }
    setLoadingData(true);
    setLoadError(null);
    try {
      const store = await loadFirestoreStore();
      const role = await store.ensureUserRecord(currentUser);
      setUserRole(role);
      const adminNow = store.isVerifiedAdmin(currentUser) && role === 'admin';

      const [srcRes, runsRes, nodesRes, quarRes, eventsRes, settingsRes, auditRes] = await Promise.all([
        store.fetchSources().catch(() => null),
        store.fetchSourceRuns().catch(() => null),
        store.fetchNodes().catch(() => null),
        store.fetchQuarantineItems().catch(() => null),
        store.fetchMonitoringEvents().catch(() => null),
        store.fetchGlobalSettings().catch(() => null),
        adminNow ? store.fetchAuditLogs().catch(() => null) : Promise.resolve([]),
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
      await ensureFirebaseAuthInit();
      const fb = await loadFirebaseLib();
      await fb.loginWithGoogle();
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
      if (user) {
        const fb = await loadFirebaseLib();
        await fb.logoutUser();
      }
      if (tgUser) handleTelegramLogout();
    } catch (err: any) {
      setLoadError(err?.message || 'Ошибка выхода из аккаунта.');
    }
  };

  const prefetchTab = useCallback((tab: string) => {
    if (tab === 'ai_chat') prefetchModule('ai_chat', loadAgentChatWidget);
    else if (tab === 'telegram') prefetchModule('tg', loadTelegramView);
    else if (tab === 'dashboard') prefetchModule('dashboard', loadDashboardView);
    else if (tab === 'sources') prefetchModule('sources', loadSourcesView);
    else if (tab === 'nodes') prefetchModule('nodes', loadNodesView);
    else if (tab === 'agents' || tab === 'ai_control' || tab === 'monitoring' || tab === 'settings') {
      prefetchModule('secondary', loadSecondaryViews);
    }
  }, []);

  const handleNavigate = (tab: string) => {
    prefetchTab(tab);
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

  const activeRemoteCursorCount = realtime.users.filter(
    (u) =>
      u.id !== realtime.selfId &&
      (!realtime.selfClientId || u.clientId !== realtime.selfClientId) &&
      u.cursorVisible &&
      u.isActive !== false &&
      u.hasMoved !== false
  ).length;

  return (
    <div className={`min-h-screen tg-viewport-root flex flex-col${miniApp.isMiniApp ? ' tg-miniapp-active' : ''}`}>
      <MiniLoadProgress />
      <NotebookInkFilter />
      {/* Real-time multiplayer pen cursors (lazy-loaded only when connected/enabled) */}
      {cursorsEnabled && realtime.connected && (
        <Suspense fallback={null}>
          <LiveCursors
            users={realtime.users}
            selfId={realtime.selfId}
            selfClientId={realtime.selfClientId}
            ripples={realtime.ripples}
            trails={realtime.trails}
            enabled={cursorsEnabled}
          />
        </Suspense>
      )}

      {/* Unified Notebook Sheet (no left sidebar — menu lives inside the notebook) */}
      <div className="notebook-page-shell flex-1 w-full max-w-none px-2 sm:px-4 md:px-6 lg:pl-11 lg:pr-6 pt-2.5 sm:pt-4 pb-24 lg:pb-12 flex flex-col gap-4">
        {/* Compact inner notebook header */}
        <header className="pt-1 pt-safe-top pb-2.5 border-b border-dashed border-[#174A83]/40 flex flex-col gap-2.5 shrink-0">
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
                <span className="font-mono text-[10px] tabular-nums">{activeRemoteCursorCount}</span>
              </button>

              <button
                onClick={() => openMiniBrowser(trial?.url)}
                className="inline-flex items-center gap-1 px-2 py-1 text-xs font-notes border border-dashed border-[#174A83]/45 text-[#174A83] rounded hover:border-[#174A83] hover:bg-[#174A83]/5 cursor-pointer whitespace-nowrap shrink-0"
                title="Открыть встроенный мини-браузер"
                aria-label="Мини-браузер"
              >
                <Globe className="w-3.5 h-3.5 shrink-0" />
                <span className="hidden md:inline">Браузер</span>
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

              <RefreshAuthMenu
                loadingData={loadingData}
                telegramStatus={telegramStatus}
                telegramUser={tgUser}
                tunnelStatus={tunnelStatus}
                tunnelBusy={tunnelBusy}
                onRefresh={() => void (user ? loadCabinetData() : loadPublicOverview())}
                onRestartTunnel={handleRestartTunnel}
                onTelegramLogin={handleTelegramLogin}
                onTelegramLogout={handleTelegramLogout}
                onOpenTelegramTab={() => handleNavigate('telegram')}
                onOpenBotLink={miniApp.openBotLink}
                onHaptic={miniApp.haptic}
              />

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
                    onMouseEnter={() => prefetchTab(item.id)}
                    onFocus={() => prefetchTab(item.id)}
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
              selectedCountry={selectedCountry}
              onSelectCountry={handleSelectCountry}
              trial={trial}
              liveSubUrl={liveSubUrl}
              curationPolicy={curationPolicy}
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
              tunnelStatus={tunnelStatus}
              tunnelBusy={tunnelBusy}
              onRestartTunnel={handleRestartTunnel}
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
              onOpenMiniBrowser={openMiniBrowser}
            />
          )}

          {activeTab === 'ai_chat' && (
            <div className="max-w-3xl mx-auto">
              <Suspense fallback={<SheetFallback label="Открываем чат с ИИ-агентом…" />}>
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
              </Suspense>
            </div>
          )}

          {activeTab === 'telegram' && (
            <Suspense fallback={<SheetFallback label="Загружаем лист Telegram…" />}>
              <TelegramView
                telegramStatus={telegramStatus}
                telegramUser={tgUser}
                tunnelStatus={tunnelStatus}
                tunnelBusy={tunnelBusy}
                onRestartTunnel={handleRestartTunnel}
                isAdmin={isAdmin}
                isMiniApp={miniApp.isMiniApp}
                miniAppPlatform={miniApp.platform}
                onHaptic={miniApp.haptic}
                onOpenBotLink={miniApp.openBotLink}
                onTelegramLogin={handleTelegramLogin}
                onTelegramLogout={handleTelegramLogout}
                onRefreshOverview={loadPublicOverview}
              />
            </Suspense>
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
            <Suspense fallback={<SheetFallback label="Загружаем обзор и графики…" />}>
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
            </Suspense>
          )}

          {activeTab === 'sources' && user && (
            <Suspense fallback={<SheetFallback label="Загружаем каталог источников…" />}>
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
            </Suspense>
          )}

          {activeTab === 'nodes' && user && (
            <Suspense fallback={<SheetFallback label="Загружаем список узлов…" />}>
              <NodesView nodes={nodes} isAdmin={isAdmin} onDataChanged={loadCabinetData} />
            </Suspense>
          )}

          {activeTab === 'agents' && user && (
            <Suspense fallback={<SheetFallback label="Загружаем агентов…" />}>
              <AgentsView agents={agents} isAdmin={isAdmin} onRefreshAgents={loadAgents} />
            </Suspense>
          )}

          {activeTab === 'ai' && user && (
            <Suspense fallback={<SheetFallback label="Загружаем панель Gemini AI…" />}>
              <AiControlView sources={sources} nodes={nodes} isAdmin={isAdmin} />
            </Suspense>
          )}

          {activeTab === 'monitoring' && user && (
            <Suspense fallback={<SheetFallback label="Загружаем мониторинг…" />}>
              <MonitoringView events={events} auditLogs={auditLogs} isAdmin={isAdmin} />
            </Suspense>
          )}

          {activeTab === 'settings' && user && (
            <Suspense fallback={<SheetFallback label="Загружаем настройки…" />}>
              <SettingsView
                settings={settings}
                scheduler={scheduler}
                isAdmin={isAdmin}
                actorEmail={user.email || 'unknown'}
                actorUid={user.uid}
                onSaved={loadCabinetData}
              />
            </Suspense>
          )}

          {activeTab === 'subscriptions' && (
            <Suspense fallback={<SheetFallback />}>
              <NotImplementedView
                title="Individual Subscriptions & Exporters"
                phase="PHASE 5"
                description="Синхронизация персональных подписок и постоянных токенов запланирована на фазу 5. Временная 30-минутная пробная ссылка уже работает на Главной странице."
              />
            </Suspense>
          )}

          {activeTab === 'family' && (
            <Suspense fallback={<SheetFallback />}>
              <NotImplementedView
                title="Family & Device Profiles"
                phase="PHASE 5"
                description="Управление семейными профилями, политиками выбора узлов, квотами и изоляцией клиентских токенов запланировано на фазу 5."
              />
            </Suspense>
          )}

          {activeTab === 'map' && (
            <Suspense fallback={<SheetFallback />}>
              <NotImplementedView
                title="Global Network Map"
                phase="PHASE 6"
                description="Интерактивная карта маршрутизации на базе MapLibre GL и внешнего GeoIP/ASN-провайдера появится на фазе 6."
              />
            </Suspense>
          )}

          {activeTab === 'lab' && (
            <Suspense fallback={<SheetFallback />}>
              <NotImplementedView
                title="Tunnel Probe Laboratory"
                phase="PHASE 6"
                description="Глубокие проверки реальных VPN-туннелей (xray / sing-box) и измерение пропускной способности требуют отдельного Cloud Run worker-сервиса."
              />
            </Suspense>
          )}
        </main>
      </div>

      {cmdPaletteOpen && (
        <Suspense fallback={null}>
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
        </Suspense>
      )}

      {miniBrowserOpen && (
        <Suspense fallback={null}>
          <MiniBrowserModal
            isOpen={miniBrowserOpen}
            initialUrl={miniBrowserUrl}
            defaultTrialUrl={liveSubUrl || trial?.url || ''}
            onClose={() => setMiniBrowserOpen(false)}
          />
        </Suspense>
      )}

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
