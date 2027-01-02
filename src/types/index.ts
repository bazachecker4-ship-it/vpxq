export type ProtocolType =
  | 'vless'
  | 'vmess'
  | 'trojan'
  | 'shadowsocks'
  | 'socks5'
  | 'http'
  | 'wireguard'
  | 'hysteria2';

export type ValidationStatus = 'valid' | 'quarantine' | 'invalid';

export type ProbeStatus =
  | 'untested'
  | 'reachable'
  | 'handshake_ok'
  | 'tunnel_ok'
  | 'offline';

export type GeoConfidence = 'verified' | 'inferred_label' | 'unknown';

export interface LatencyPoint {
  ts: string;
  latencyMs: number;
  status: ProbeStatus;
}

export interface VpnNode {
  id: string;
  sourceId: string;
  sourceIds?: string[];
  sourceName?: string;
  protocol: ProtocolType;
  hostname: string;
  port: number;
  label?: string;
  country: string;
  countryCode: string;
  geoConfidence?: GeoConfidence;
  city?: string;
  asn?: string;
  configurationHash: string;
  validationStatus: ValidationStatus;
  probeStatus: ProbeStatus;
  latencyMs: number;
  latencyHistory?: LatencyPoint[];
  stabilityScore: number; // 0 - 100
  overallScore: number;   // 0 - 100
  speedMetrics?: {
    downloadSpeedMbps?: number;
    packetLossPct?: number;
    jitterMs?: number;
  };
  compatibility: {
    clash: boolean;
    singBox: boolean;
    v2ray: boolean;
    shadowrocket: boolean;
    hiddify: boolean;
    nekobox: boolean;
  };
  firstSeen: string;
  lastSeen: string;
  lastChecked: string;
  rawConfig?: string;
  configPreview?: string;
  quarantineReason?: string;
  probeNote?: string;
}

export interface QuarantineItem {
  id: string;
  sourceId: string;
  sourceName?: string;
  reason: string;
  rawPreview: string;
  detectedScheme?: string;
  timestamp: string;
}

export type SourceType =
  | 'github'
  | 'raw_url'
  | 'subscription'
  | 'git_repo'
  | 'rss';

export type SourceStatus = 'active' | 'inactive' | 'error' | 'pending';

export interface Source {
  id: string;
  name: string;
  url: string;
  type: SourceType;
  status: SourceStatus;
  totalNodes: number;
  workingNodes: number;
  quarantinedNodes?: number;
  duplicateNodes?: number;
  lastCheckedAt: string;
  reputationScore: number; // 0 - 100
  updateFrequencyHours: number;
  createdAt: string;
  lastError?: string;
  notes?: string;
  category?: 'global' | 'russia_whitelist';
}

export interface SourceRun {
  id: string;
  sourceId: string;
  sourceName?: string;
  status: 'completed' | 'partial' | 'error';
  detectedFormat?: string;
  bytesFetched?: number;
  httpStatus?: number;
  totalFound: number;
  importedCount: number;
  duplicateCount: number;
  quarantinedCount: number;
  errorMessage?: string;
  timestamp: string;
}

export type AgentStatus = 'idle' | 'running' | 'completed' | 'error' | 'not_implemented';

export interface Agent {
  id: string;
  name: string;
  code: string;
  description: string;
  task: string;
  status: AgentStatus;
  lastRunAt: string;
  processedCount: number;
  errorCount: number;
  phase?: string;
  settings?: Record<string, unknown>;
  logs: Array<{
    timestamp: string;
    level: 'info' | 'warn' | 'error';
    message: string;
  }>;
}

export type ClientFormat =
  | 'auto'
  | 'clash'
  | 'sing-box'
  | 'v2ray'
  | 'raw'
  | 'shadowrocket'
  | 'hiddify';

export interface FamilyProfile {
  id: string;
  userId?: string;
  subscriptionId: string;
  name: string;
  status: 'active' | 'disabled';
  deviceLimit: number;
  activeDevices: number;
  token: string;
  clientFormat: ClientFormat;
  allowedProtocols: ProtocolType[];
  preferredRegions: string[];
  lastAccessedAt: string;
  createdAt: string;
}

export type RoutingMode =
  | 'auto'
  | 'speed'
  | 'stability'
  | 'low_latency'
  | 'manual';

export interface Subscription {
  id: string;
  userId: string;
  name: string;
  token: string;
  maxProfiles: number;
  activeProfilesCount: number;
  routingMode: RoutingMode;
  selectedNodeIds: string[];
  lastRefreshedAt: string;
  createdAt: string;
}

export type EventSeverity = 'info' | 'warning' | 'error' | 'critical';
export type EventType =
  | 'source'
  | 'node'
  | 'agent'
  | 'subscription'
  | 'security'
  | 'healing'
  | 'system';

export interface MonitoringEvent {
  id: string;
  type: EventType;
  severity: EventSeverity;
  message: string;
  details?: string;
  timestamp: string;
}

export interface AuditLog {
  id: string;
  actor: string;
  actorUid?: string;
  action: string;
  target: string;
  details?: string;
  timestamp: string;
}

export interface SystemSettings {
  id: string;
  autoHealEnabled: boolean;
  probeIntervalMinutes: number;
  maxNodesPerSubscription: number;
  maxFetchBytes: number;
  rankingWeights: {
    connectionSuccess: number; // 25
    stability: number;         // 20
    speed: number;             // 20
    latency: number;           // 15
    regionalAvailability: number; // 10
    freshness: number;         // 5
    sourceReputation: number;  // 5
  };
  updatedAt: string;
}

export interface DashboardMetrics {
  totalNodes: number;
  onlineNodes: number;
  reachableOnlyNodes: number;
  untestedNodes: number;
  offlineNodes: number;
  quarantinedCount: number;
  activeSources: number;
  activeSubscriptions: number;
  activeProbes: number;
  averageLatencyMs: number | null;
  networkHealthPct: number | null;
}

export interface TrialInfo {
  token: string;
  shortCode: string;
  bucket: number;
  validFrom: string;
  expiresAt: string;
  secondsRemaining: number;
  rotationMinutes: number;
  url: string;
  qrDataUrl: string;
  availableNodeCount: number;
  verifiedNodeCount: number;
}

export interface PublicServerItem {
  id: string;
  protocol: ProtocolType;
  hostname: string;
  port: number;
  label?: string;
  country: string;
  countryCode: string;
  geoConfidence?: GeoConfidence;
  probeStatus: ProbeStatus;
  latencyMs: number;
  latencyHistory?: LatencyPoint[];
  lastChecked: string;
  isRuPool?: boolean;
  sourcesCount?: number;
  speedMetrics?: VpnNode['speedMetrics'];
}

export type BandwidthLoadProfile = 'burst' | 'sustained' | 'stress';

export interface BandwidthProbeSample {
  step: number;
  elapsedSec: number;
  label: string;
  phase: 'warmup' | 'ramp' | 'peak' | 'sustain' | 'cooldown';
  downloadMbps: number;
  uploadMbps: number;
  rttMs: number;
  jitterMs: number;
  lossPct: number;
}

export interface BandwidthProbeResult {
  nodeId: string;
  hostname: string;
  port: number;
  protocol: ProtocolType;
  label?: string;
  countryCode: string;
  profile: BandwidthLoadProfile;
  streams: number;
  simulated: true;
  methodology: string;
  probeStatus: ProbeStatus;
  baseLatencyMs: number;
  peakDownloadMbps: number;
  avgDownloadMbps: number;
  peakUploadMbps: number;
  avgUploadMbps: number;
  peakStepIndex: number;
  underLoadLatencyMs: number;
  jitterMs: number;
  packetLossPct: number;
  checkedAt: string;
  samples: BandwidthProbeSample[];
}

export interface WorkerPoolStatus {
  concurrencyLimit: number;
  activeWorkers: number;
  highPriorityQueue: number;
  backgroundQueue: number;
  completedTasks: number;
  failedTasks: number;
  etagCacheHits: number;
  averageTaskMs: number;
  paused: boolean;
  throughputPerMin?: number;
  memoryRssMb?: number;
  adaptiveGovernorMode?: 'balanced' | 'turbo' | 'power_save';
  activeHostLocks?: number;
}

export interface MiniBrowserProbeRequest {
  url: string;
  userAgentPreset?:
    | 'nexus'
    | 'clash'
    | 'shadowrocket'
    | 'singbox'
    | 'v2rayn'
    | 'chrome_android'
    | 'safari_ios'
    | 'telegram_bot'
    | 'curl';
  customUserAgent?: string;
  customHeaders?: Record<string, string>;
}

export interface MiniBrowserProbeResult {
  url: string;
  finalUrl: string;
  httpStatus: number;
  statusText: string;
  ok: boolean;
  contentType: string;
  contentLength: number;
  etag?: string;
  lastModified?: string;
  cacheControl?: string;
  cacheHit?: boolean;
  waterfallMs: {
    dns: number;
    tcp: number;
    tls: number;
    ttfb: number;
    download: number;
    total: number;
  };
  headers: Record<string, string>;
  bodyPreview: string;
  bodySnippetType: 'html' | 'json' | 'yaml' | 'subscription_uris' | 'base64' | 'plain';
  parsedNodesFound?: number;
  security: {
    isHttps: boolean;
    ipAddress: string;
    protocolVersion: string;
    tlsCipher?: string;
  };
  curlCommand: string;
  timestamp: string;
}

export interface SchedulerStatus {
  mode: 'in-container';
  active: boolean;
  runningNow: boolean;
  intervalMinutes: number;
  lastRunAt: string | null;
  nextRunAt: string | null;
  runsCount: number;
  sourceCursor: number;
  totalCatalogSources: number;
  lastSummary: string | null;
  lastError: string | null;
  workerPool?: WorkerPoolStatus;
  topPoolSize?: number;
}

export interface CurationPolicy {
  maxLatencyMs: number | null;
  autoPruneOffline: boolean;
  autoPruneSlow: boolean;
  preferredCountries: string[];
  lastCuratedAt: string | null;
  lastCuratedSummary: string | null;
  removedCountTotal: number;
  addedCountTotal: number;
}

export interface TrialPreviewResponse {
  url: string;
  resolvedFormat: string;
  contentType: string;
  nodeCount: number;
  tlsOkCount: number;
  ruPoolCount: number;
  countryCode?: string;
  etag: string;
  cacheHit: boolean;
  rotationState: 'active' | 'grace-window';
  headersPreview: Record<string, string>;
  sampleLines: string[];
}

export interface AiNodeRecommendation {
  summary: string;
  caveat?: string;
  recommendations: Array<{
    nodeId: string;
    reason: string;
    node: PublicServerItem;
  }>;
  generatedAt: string;
  model: string;
}

export interface AgentStreamEntry {
  id: string;
  timestamp: string;
  kind: 'thought' | 'action' | 'result' | 'error' | 'chat_user' | 'chat_ai' | 'telegram';
  agent: string;
  title: string;
  message: string;
  meta?: Record<string, string | number | boolean | null>;
}

export interface ChatTrialAction {
  format: string;
  pool: string;
  proto: string;
  client: string;
  url: string;
  shortCode: string;
}

export interface ChatToolActivity {
  name: string;
  label: string;
  status: 'running' | 'done' | 'error';
}

export interface AgentChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'error';
  text: string;
  thought?: string;
  progress?: number;
  progressStage?: string;
  tools?: ChatToolActivity[];
  trialAction?: ChatTrialAction;
  recommendation?: AiNodeRecommendation;
  suggestions?: string[];
  createdAt?: string;
}

export interface LivePresenceUser {
  id: string;
  clientId?: string;
  displayName: string;
  authType: 'guest' | 'telegram' | 'google';
  countryCode: string;
  countryName: string;
  color: string;
  cursorX: number;
  cursorY: number;
  cursorVisible: boolean;
  hasMoved?: boolean;
  isActive?: boolean;
  lastMoveAt?: number;
  lastSeen: number;
}

export interface TelegramPollingStatus {
  mode: 'polling';
  configured: boolean;
  active: boolean;
  starting: boolean;
  botUsername: string | null;
  startedAt: string | null;
  lastPollAt: string | null;
  lastUpdateId: number;
  updatesProcessed: number;
  errorsCount: number;
  lastError: string | null;
  lastErrorCode?: number | null;
  tokenHint?: string | null;
  autoStart?: boolean;
  desiredActive?: boolean;
  watchdogActive?: boolean;
  independentMode?: boolean;
  nextRetryAt?: string | null;
  retryAttempts?: number;
}

export interface TelegramStatus {
  mode: 'polling';
  configured: boolean;
  botUsername: string | null;
  botUrl: string | null;
  authEnabled: boolean;
  deepLinkAuthEnabled?: boolean;
  menuButtonSynced?: boolean;
  polling: TelegramPollingStatus;
  siteUrl: string;
  commands: Array<{ command: string; description: string }>;
}

export interface PublicTunnelStatus {
  provider: 'localtunnel' | 'localhost.run' | 'native-fallback';
  requestedSubdomain?: string;
  exactSubdomain?: boolean;
  verified?: boolean;
  verifiedAt?: string | null;
  tunnelPassword?: string | null;
  active: boolean;
  connecting: boolean;
  url: string | null;
  startedAt: string | null;
  lastConnectedAt: string | null;
  reconnectCount: number;
  lastError: string | null;
  localPort: number;
}

export interface TelegramSessionUser {
  uid: string;
  tgId: number;
  displayName: string;
  username: string;
  photoUrl: string;
  sessionToken: string;
}

export interface TelegramWebApp {
  initData?: string;
  initDataUnsafe?: {
    user?: {
      id: number;
      first_name: string;
      last_name?: string;
      username?: string;
      language_code?: string;
    };
  };
  platform?: string;
  version?: string;
  colorScheme?: 'light' | 'dark';
  isExpanded?: boolean;
  viewportHeight?: number;
  viewportStableHeight?: number;
  safeAreaInset?: { top?: number; bottom?: number; left?: number; right?: number };
  contentSafeAreaInset?: { top?: number; bottom?: number; left?: number; right?: number };
  ready?: () => void;
  expand?: () => void;
  close?: () => void;
  setHeaderColor?: (color: string) => void;
  setBackgroundColor?: (color: string) => void;
  setBottomBarColor?: (color: string) => void;
  disableVerticalSwipes?: () => void;
  enableClosingConfirmation?: () => void;
  onEvent?: (event: string, cb: () => void) => void;
  offEvent?: (event: string, cb: () => void) => void;
  openTelegramLink?: (url: string) => void;
  BackButton?: {
    isVisible?: boolean;
    show?: () => void;
    hide?: () => void;
    onClick?: (cb: () => void) => void;
    offClick?: (cb: () => void) => void;
  };
  HapticFeedback?: {
    impactOccurred?: (style: 'light' | 'medium' | 'heavy' | 'rigid' | 'soft') => void;
    notificationOccurred?: (type: 'error' | 'success' | 'warning') => void;
    selectionChanged?: () => void;
  };
}

declare global {
  interface Window {
    onNexusTelegramAuth?: (user: Record<string, unknown>) => void;
    Telegram?: {
      WebApp?: TelegramWebApp;
    };
  }
}



