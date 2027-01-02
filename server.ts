import crypto from 'crypto';
import dotenv from 'dotenv';
import express, { type Request, type Response } from 'express';
import fs from 'fs';
import http from 'http';
import path from 'path';
import QRCode from 'qrcode';
import { fileURLToPath } from 'url';
import { z } from 'zod';
import { ALL_REAL_SOURCES, GLOBAL_GITHUB_SOURCES, RUSSIA_WHITELIST_SOURCES } from './src/data/realSourcesCatalog.ts';
import { AgentOrchestrator } from './src/server/agents.ts';
import { createRateLimiter, requireAdmin, requireAuth } from './src/server/auth.ts';
import { formatSubscriptionOutput } from './src/server/exporters.ts';
import { parseRawSubscriptionContent } from './src/server/parsers.ts';
import { probeNode, runSimulatedBandwidthProbe, updateNodeWithProbe } from './src/server/probers.ts';
import { detectClientCountryFromHeaders, realtimeHub } from './src/server/realtime.ts';
import { storage } from './src/server/storage.ts';
import {
  botManager,
  callTelegramApi,
  checkPendingBotLogin,
  createPendingBotLogin,
  getTelegramPublicStatus,
  isTelegramConfigured,
  issueTelegramSessionToken,
  redeemTelegramLinkCode,
  sendTelegramMessage,
  verifyTelegramLoginPayload,
  verifyTelegramWebAppInitData,
} from './src/server/telegram.ts';
import {
  buildTrialPreviewResponse,
  buildTrialSubscriptionPayload,
  generateQrDataUrl,
  getBaseUrlFromRequest,
  getCurrentTrialInfo,
  isRuWhitelistNode,
  registerTunnelUrlProvider,
  validateTrialToken,
} from './src/server/trial.ts';
import { backgroundScheduler } from './src/server/scheduler.ts';
import { tunnelManager } from './src/server/tunnel.ts';
import { workerPool } from './src/server/workerPool.ts';
import { executeMiniBrowserProbe } from './src/server/miniBrowserProber.ts';
import type { QuarantineItem, Source, SourceRun, VpnNode } from './src/types/index.ts';

dotenv.config();
registerTunnelUrlProvider(() => tunnelManager.getPublicUrl());

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = parseInt(process.env.PORT || '3000', 10);

app.set('trust proxy', 1);
app.use(express.json({ limit: '5mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

// Baseline security headers (without X-Frame-Options so AI Studio preview iframe works)
app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

const LIGHT_API_PATHS = new Set([
  '/health',
  '/public/ping',
  '/public/overview',
  '/public/telegram/status',
  '/public/curation-policy',
  '/public/trial',
  '/public/trial/preview',
  '/public/sources-catalog',
  '/public/worker-pool/telemetry',
  '/public/qr',
]);

const apiLimiter = createRateLimiter(600, 60_000, {
  skip: (req) =>
    LIGHT_API_PATHS.has(req.path) || req.path.startsWith('/auth/telegram/poll/'),
});
const expensiveLimiter = createRateLimiter(60, 60_000);
const subLimiter = createRateLimiter(300, 60_000);

app.use('/api', apiLimiter);

// ==========================================
// ZOD VALIDATION SCHEMAS
// ==========================================
const FetchSourceSchema = z.object({
  id: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_\-]+$/),
  name: z.string().min(1).max(128),
  url: z.string().url().max(1024).refine((u) => u.startsWith('http://') || u.startsWith('https://'), {
    message: 'Only HTTP/HTTPS URLs are permitted.',
  }),
  maxBytes: z.number().int().min(1024).max(5 * 1024 * 1024).optional(),
});

const ImportConfigSchema = z.object({
  sourceId: z.string().min(1).max(128).regex(/^[a-zA-Z0-9_\-]+$/).optional(),
  sourceName: z.string().min(1).max(128).optional(),
  rawContent: z.string().min(1).max(4 * 1024 * 1024),
});

const DiscoverSchema = z.object({
  query: z.string().min(2).max(120).optional(),
});

const ProbeNodeSchema = z.object({
  hostname: z.string().min(1).max(256),
  port: z.number().int().min(1).max(65535),
  protocol: z.enum(['vless', 'vmess', 'trojan', 'shadowsocks', 'socks5', 'http', 'wireguard', 'hysteria2']),
  id: z.string().min(1).max(128).optional(),
});

const BandwidthProbeSchema = z.object({
  nodeId: z.string().min(1).max(128),
  profile: z.enum(['burst', 'sustained', 'stress']).optional(),
  streams: z.number().int().min(1).max(16).optional(),
});

const MiniBrowserSchema = z.object({
  url: z.string().url().max(2048),
  userAgentPreset: z
    .enum([
      'nexus',
      'clash',
      'shadowrocket',
      'singbox',
      'v2rayn',
      'chrome_android',
      'safari_ios',
      'telegram_bot',
      'curl',
    ])
    .optional(),
  customUserAgent: z.string().max(300).optional(),
  customHeaders: z.record(z.string(), z.string()).optional(),
});

const WorkerPoolActionSchema = z.object({
  action: z.enum(['concurrency', 'governor', 'pause', 'resume', 'drain']),
  limit: z.number().int().min(1).max(8).optional(),
  mode: z.enum(['balanced', 'turbo', 'power_save']).optional(),
});

const AskAiSchema = z.object({
  prompt: z.string().min(1).max(2000),
  context: z.record(z.string(), z.unknown()).optional(),
});

const QrSchema = z.object({
  text: z.string().min(1).max(1024).refine((val) => val.startsWith('http://') || val.startsWith('https://'), {
    message: 'QR payload must be an HTTP/HTTPS URL.',
  }),
});

const UpdateSettingsSchema = z.object({
  autoHealEnabled: z.boolean().optional(),
  probeIntervalMinutes: z.number().int().min(1).max(1440).optional(),
  maxNodesPerSubscription: z.number().int().min(1).max(200).optional(),
  maxFetchBytes: z.number().int().min(1024).max(10 * 1024 * 1024).optional(),
});

// ==========================================
// PUBLIC ROUTES
// ==========================================

app.get('/api/health', (req: Request, res: Response) => {
  const sched = backgroundScheduler.getStatus();
  const tg = botManager.getStatus();
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.floor(process.uptime()),
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
    telegramConfigured: Boolean(process.env.TELEGRAM_BOT_TOKEN),
    onlineVisitors: realtimeHub.getOnlineCount(),
    runtimeMode: 'single-container-preview',
    backgroundWorkersConfigured: sched.active,
    daemon: {
      independentBackground: true,
      schedulerActive: sched.active,
      botAutoStart: Boolean(tg.autoStart),
      botDesiredActive: Boolean(tg.desiredActive),
      botWatchdogActive: Boolean(tg.watchdogActive),
      botActive: tg.active,
    },
    scheduler: sched,
    tunnel: tunnelManager.getStatus(),
    persistenceMode: 'firebase-firestore-client',
  });
});

// Public RTT ping endpoint for real browser-to-server latency measurement
app.get('/api/public/ping', (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    ts: Number(req.query.ts) || Date.now(),
    serverTime: Date.now(),
  });
});

function serializePublicServers(maxCount: number = 60) {
  return Array.from(storage.nodes.values())
    .map((n) => storage.stripNodeSecrets(n))
    .sort((a, b) => {
      const score = (s: VpnNode['probeStatus']) =>
        s === 'tunnel_ok' ? 4 : s === 'handshake_ok' ? 3 : s === 'reachable' ? 2 : s === 'untested' ? 1 : 0;
      const diff = score(b.probeStatus) - score(a.probeStatus);
      if (diff !== 0) return diff;
      return (a.latencyMs || 99999) - (b.latencyMs || 99999);
    })
    .slice(0, maxCount)
    .map((n) => ({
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
      latencyHistory: n.latencyHistory || [],
      lastChecked: n.lastChecked,
      isRuPool: isRuWhitelistNode(n),
      sourcesCount: n.sourceIds?.length || 1,
      speedMetrics: n.speedMetrics,
    }));
}

// Public overview for optional-cabinet home page
app.get('/api/public/overview', async (req: Request, res: Response) => {
  try {
    const baseUrl = getBaseUrlFromRequest(req.get('host'), req.protocol);
    const trial = await getCurrentTrialInfo(baseUrl);
    const geo = detectClientCountryFromHeaders(req.headers);
    const servers = serializePublicServers(60);

    res.json({
      country: geo,
      trial,
      liveSubUrl: `${baseUrl}/sub/live`,
      curationPolicy: storage.curationPolicy,
      servers,
      metrics: storage.getDashboardMetrics(),
      scheduler: backgroundScheduler.getStatus(),
      onlineVisitors: realtimeHub.getOnlineCount(),
      geminiConfigured: Boolean(process.env.GEMINI_API_KEY),
      telegram: getTelegramPublicStatus(baseUrl),
      tunnel: tunnelManager.getStatus(),
      catalogCounts: {
        total: ALL_REAL_SOURCES.length,
        global: GLOBAL_GITHUB_SOURCES.length,
        russiaWhitelist: RUSSIA_WHITELIST_SOURCES.length,
      },
      agentEntries: realtimeHub.getRecentAgentEntries(40),
      serverTime: new Date().toISOString(),
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to build public overview.' });
  }
});

// Public read-only AI curation policy & counters
app.get('/api/public/curation-policy', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    policy: storage.curationPolicy,
    metrics: storage.getDashboardMetrics(),
  });
});

// Public catalog of all 66 verified real GitHub sources (33 Global + 33 Russia/Whitelist)
app.get('/api/public/sources-catalog', (req: Request, res: Response) => {
  const enrich = (entry: (typeof ALL_REAL_SOURCES)[number]) => {
    const live = storage.sources.get(entry.id);
    return {
      ...entry,
      status: live?.status || 'active',
      totalNodes: live?.totalNodes || 0,
      quarantinedNodes: live?.quarantinedNodes || 0,
      lastCheckedAt: live?.lastCheckedAt || '',
      lastError: live?.lastError || null,
    };
  };
  res.json({
    total: ALL_REAL_SOURCES.length,
    globalCount: GLOBAL_GITHUB_SOURCES.length,
    russiaWhitelistCount: RUSSIA_WHITELIST_SOURCES.length,
    russiaWhitelist: RUSSIA_WHITELIST_SOURCES.map(enrich),
    global: GLOBAL_GITHUB_SOURCES.map(enrich),
  });
});

// Public rotating 30-min trial metadata
app.get('/api/public/trial', async (req: Request, res: Response) => {
  try {
    const baseUrl = getBaseUrlFromRequest(req.get('host'), req.protocol);
    const trial = await getCurrentTrialInfo(baseUrl);
    res.setHeader('Cache-Control', 'no-store');
    res.json(trial);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to generate trial subscription.' });
  }
});

// Dynamic QR generator scoped strictly to this server's subscription links
app.get('/api/public/qr', subLimiter, async (req: Request, res: Response) => {
  const text = String(req.query.text || '').trim();
  const allowedSubPath =
    text.includes('/sub/trial/') || text.includes('/sub/live') || text.includes('/sub/auto');
  if (!text || text.length > 1024 || !allowedSubPath) {
    res.status(400).json({ error: 'Only NEXUS subscription URLs are supported for public QR.' });
    return;
  }
  try {
    const qrDataUrl = await generateQrDataUrl(text);
    res.setHeader('Cache-Control', 'public, max-age=120');
    res.json({ qrDataUrl });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'QR generation failed.' });
  }
});

function resolveRequestCountry(req: Request): string {
  const explicit = String(req.query.country || '').trim().toUpperCase();
  if (explicit && explicit !== 'AUTO') {
    if (explicit === 'ALL') return 'ALL';
    if (/^[A-Z]{2}$/.test(explicit)) return explicit;
  }
  const geo = detectClientCountryFromHeaders(req.headers);
  return geo.countryCode && geo.countryCode !== 'UNK' ? geo.countryCode : 'ALL';
}

// Public trial/live subscription preview & header diagnostics endpoint
app.get('/api/public/trial/preview', subLimiter, async (req: Request, res: Response) => {
  try {
    const baseUrl = getBaseUrlFromRequest(req.get('host'), req.protocol);
    const maxMsRaw = Number(req.query.maxMs);
    const isLive = req.query.mode === 'live' || req.query.live === '1';
    const preview = await buildTrialPreviewResponse(baseUrl, String(req.get('user-agent') || ''), {
      format: String(req.query.format || 'auto'),
      pool: String(req.query.pool || 'smart_country'),
      country: resolveRequestCountry(req),
      proto: String(req.query.proto || 'all'),
      client: String(req.query.client || 'auto'),
      limit: Number(req.query.limit) || 30,
      maxMs: Number.isFinite(maxMsRaw) && maxMsRaw > 0 ? maxMsRaw : undefined,
      name: String(req.query.name || ''),
      isLive,
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json(preview);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to build subscription preview.' });
  }
});

// Direct subscription content for browser copy/download (works even behind cookie-gated preview proxies)
app.get('/api/public/trial/content', subLimiter, (req: Request, res: Response) => {
  try {
    const requestedFormat = String(req.query.format || 'auto');
    const ua = String(req.get('user-agent') || '');
    const pool = String(req.query.pool || 'smart_country');
    const country = resolveRequestCountry(req);
    const proto = String(req.query.proto || 'all');
    const client = String(req.query.client || 'auto');
    const limit = Number(req.query.limit) || 30;
    const maxMsRaw = Number(req.query.maxMs);
    const name = String(req.query.name || '');

    const result = buildTrialSubscriptionPayload(requestedFormat, ua, {
      pool,
      country,
      proto,
      client,
      limit,
      maxMs: Number.isFinite(maxMsRaw) && maxMsRaw > 0 ? maxMsRaw : undefined,
      name,
      isLive: req.query.mode === 'live' || req.query.live === '1',
    });
    const decodedText =
      result.resolvedFormat === 'base64' || result.resolvedFormat === 'shadowrocket'
        ? Buffer.from(result.data, 'base64').toString('utf8')
        : result.data;
    const ext =
      result.resolvedFormat === 'clash'
        ? 'yaml'
        : result.resolvedFormat === 'sing-box'
        ? 'json'
        : 'txt';

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      data: result.data,
      decodedText,
      contentType: result.contentType,
      resolvedFormat: result.resolvedFormat,
      countryCode: result.countryCode,
      filename: `nexus-sub-${result.countryCode.toLowerCase()}-${pool}.${ext}`,
      nodeCount: result.nodeCount,
      tlsOkCount: result.tlsOkCount,
      ruPoolCount: result.ruPoolCount,
      etag: result.etag,
      fallbackApplied: result.headers['X-Nexus-Fallback-Applied'] || null,
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to export subscription content.' });
  }
});

// Public live batch probe of up to 8 nodes in parallel (SSRF-guarded)
app.post('/api/public/probe-sample', expensiveLimiter, async (_req: Request, res: Response) => {
  try {
    const candidates = Array.from(storage.nodes.values())
      .sort((a, b) => {
        if (a.probeStatus === 'untested' && b.probeStatus !== 'untested') return -1;
        if (a.probeStatus !== 'untested' && b.probeStatus === 'untested') return 1;
        return (a.lastChecked || '').localeCompare(b.lastChecked || '');
      })
      .slice(0, 8);

    if (candidates.length === 0) {
      res.json({ probed: 0, servers: [] });
      return;
    }

    realtimeHub.pushAgentEntry({
      kind: 'action',
      agent: 'PROBE',
      title: `Параллельная проверка ${candidates.length} узлов (${workerPool.getLimit()} потоков)`,
      message: 'Выполняю DNS-резолвинг (с фильтром приватных подсетей), TCP connect и TLS handshake…',
    });

    let tlsOk = 0;
    let tcpOk = 0;
    let offCount = 0;

    const settled = await workerPool.mapConcurrent(
      candidates,
      async (node) => {
        const pr = await probeNode(node);
        const updated = updateNodeWithProbe(node, pr);
        storage.nodes.set(updated.id, updated);
        return updated;
      },
      {
        priority: 'high',
        labelPrefix: 'public-probe',
        getHostKey: (n) => n.hostname,
      }
    );

    for (const r of settled) {
      if (!r.ok) continue;
      if (r.value.probeStatus === 'handshake_ok' || r.value.probeStatus === 'tunnel_ok') tlsOk++;
      else if (r.value.probeStatus === 'reachable') tcpOk++;
      else if (r.value.probeStatus === 'offline') offCount++;
    }
    storage.markPoolMutated();

    realtimeHub.pushAgentEntry({
      kind: 'result',
      agent: 'PROBE',
      title: `Проверка ${candidates.length} узлов завершена`,
      message: `TLS OK: ${tlsOk} · TCP OK: ${tcpOk} · Offline: ${offCount}.`,
    });

    res.json({
      probed: candidates.length,
      summary: { tlsOk, tcpOk, offline: offCount },
      servers: serializePublicServers(60),
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Probe failed.' });
  }
});

// Public Bandwidth Probe (simulated throughput curve calibrated on real TCP/TLS RTT)
app.post('/api/public/bandwidth-probe', expensiveLimiter, async (req: Request, res: Response) => {
  const parsed = BandwidthProbeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid bandwidth probe parameters.', issues: parsed.error.issues });
    return;
  }

  const node = storage.nodes.get(parsed.data.nodeId);
  if (!node) {
    res.status(404).json({ error: 'Выбранный узел не найден в текущем пуле.' });
    return;
  }

  try {
    realtimeHub.pushAgentEntry({
      kind: 'action',
      agent: 'PROBE',
      title: `Bandwidth Probe: ${node.hostname}:${node.port}`,
      message: `Замер базового TCP/TLS RTT и имитация нагрузки (${parsed.data.streams || 4} пот., ${parsed.data.profile || 'sustained'})…`,
    });

    const { updatedNode, result } = await runSimulatedBandwidthProbe(node, {
      profile: parsed.data.profile,
      streams: parsed.data.streams,
    });
    storage.nodes.set(updatedNode.id, updatedNode);
    storage.markPoolMutated();

    realtimeHub.pushAgentEntry({
      kind: 'result',
      agent: 'PROBE',
      title: `Bandwidth Probe завершён: ${node.hostname}:${node.port}`,
      message:
        result.probeStatus === 'offline'
          ? 'Узел недоступен (Offline) — пропускная способность 0 Мбит/с.'
          : `Пик ${result.peakDownloadMbps} Мбит/с · сред. ${result.avgDownloadMbps} Мбит/с · база RTT ${result.baseLatencyMs} ms (имитация).`,
    });

    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Bandwidth probe failed.' });
  }
});

// ==========================================
// WORKER POOL & MINI-BROWSER PROBER ENDPOINTS
// ==========================================

// Public Worker Pool Telemetry & Queue Status
app.get('/api/public/worker-pool/telemetry', (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'public, max-age=5');
  res.json({
    status: workerPool.getStatus(),
    scheduler: backgroundScheduler.getStatus(),
    timestamp: new Date().toISOString(),
  });
});

// Interactive Worker Pool Governor Controls
app.post('/api/public/worker-pool/action', expensiveLimiter, (req: Request, res: Response) => {
  const parsed = WorkerPoolActionSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'Неверные параметры управления пулом потоков.',
      issues: parsed.error.issues,
    });
    return;
  }
  const { action, limit, mode } = parsed.data;
  let status = workerPool.getStatus();

  if (action === 'concurrency' && typeof limit === 'number') {
    status = workerPool.setLimit(limit);
    realtimeHub.pushAgentEntry({
      kind: 'action',
      agent: 'SCHEDULER',
      title: `Параллельность пула: ${limit} потоков`,
      message: `Пользователь установил лимит параллельности пула на ${limit} задач.`,
    });
  } else if (action === 'governor' && mode) {
    status = workerPool.setGovernorMode(mode);
    realtimeHub.pushAgentEntry({
      kind: 'action',
      agent: 'SCHEDULER',
      title: `Режим гувернёра: ${mode.toUpperCase()}`,
      message:
        mode === 'turbo'
          ? 'Турбо-режим: 8 параллельных потоков, максимальная скорость пробива.'
          : mode === 'power_save'
          ? 'Энергосбережение: 2 потока, снижение сетевой нагрузки.'
          : 'Сбалансированный режим: 6 потоков, оптимальная стабильность.',
    });
  } else if (action === 'pause') {
    status = workerPool.pauseBackground();
    realtimeHub.pushAgentEntry({
      kind: 'action',
      agent: 'SCHEDULER',
      title: 'Фоновые задачи приостановлены',
      message: 'Фоновая очередь задач поставлена на паузу.',
    });
  } else if (action === 'resume') {
    status = workerPool.resumeBackground();
    realtimeHub.pushAgentEntry({
      kind: 'action',
      agent: 'SCHEDULER',
      title: 'Фоновые задачи возобновлены',
      message: 'Фоновая очередь задач снова активна.',
    });
  } else if (action === 'drain') {
    const drainRes = workerPool.drainBackgroundQueue();
    status = drainRes.status;
    realtimeHub.pushAgentEntry({
      kind: 'action',
      agent: 'SCHEDULER',
      title: `Сброс очереди (удалено ${drainRes.dropped})`,
      message: 'Все накопленные фоновые задачи удалены из очереди.',
    });
  }

  res.json({ success: true, status });
});

// Public Mini-Browser Prober endpoint with SSRF guard and waterfall latency timing
app.post('/api/public/mini-browser/probe', expensiveLimiter, async (req: Request, res: Response) => {
  const parsed = MiniBrowserSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: 'Некорректный URL или параметры проверки.',
      issues: parsed.error.issues,
    });
    return;
  }

  try {
    const result = await executeMiniBrowserProbe(parsed.data);
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Ошибка проверки в мини-браузере.' });
  }
});

function sendBuiltSubscription(
  req: Request,
  res: Response,
  isHead: boolean,
  options: { isLive: boolean; bucket?: number; rotationState: 'active' | 'grace-window' | 'live' }
) {
  const format = String(req.query.format || '');
  const proto = String(req.query.proto || '');
  const pool = String(req.query.pool || 'smart_country');
  const country = resolveRequestCountry(req);
  const client = String(req.query.client || '');
  const limit = Number(req.query.limit) || undefined;
  const maxMsRaw = Number(req.query.maxMs);
  const name = String(req.query.name || '');
  const ua = String(req.get('user-agent') || '');

  const result = buildTrialSubscriptionPayload(format, ua, {
    proto,
    pool,
    country,
    client,
    limit,
    maxMs: Number.isFinite(maxMsRaw) && maxMsRaw > 0 ? maxMsRaw : undefined,
    name,
    bucket: options.bucket,
    isLive: options.isLive,
  });

  for (const [k, v] of Object.entries(result.headers)) {
    res.setHeader(k, v);
  }
  res.setHeader('ETag', result.etag);
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('X-Nexus-Rotation-State', options.rotationState);
  res.setHeader('X-Nexus-Cache', result.cacheHit ? 'HIT' : 'MISS');
  res.setHeader('Content-Type', result.contentType);

  const ifNoneMatch = String(req.get('if-none-match') || '').trim();
  if (ifNoneMatch && ifNoneMatch === result.etag) {
    res.status(304).end();
    return;
  }

  if (isHead) {
    res.status(200).end();
    return;
  }
  res.send(result.data);
}

function handleTrialSubscriptionRequest(req: Request, res: Response, isHead: boolean) {
  const token = String(req.params.token || '');
  const validation = validateTrialToken(token);
  if (!validation.valid) {
    res.status(403).send('Trial subscription token expired or invalid. Refresh the home page to get the active 30-minute link.');
    return;
  }
  sendBuiltSubscription(req, res, isHead, {
    isLive: false,
    bucket: validation.bucket,
    rotationState: validation.rotationState === 'grace-window' ? 'grace-window' : 'active',
  });
}

// Permanent direct-to-config live subscription endpoint (auto-detects country & client format, AI-curated pool)
app.head('/sub/live', subLimiter, (req: Request, res: Response) => {
  sendBuiltSubscription(req, res, true, { isLive: true, rotationState: 'live' });
});
app.get('/sub/live', subLimiter, (req: Request, res: Response) => {
  sendBuiltSubscription(req, res, false, { isLive: true, rotationState: 'live' });
});
app.head('/sub/auto', subLimiter, (req: Request, res: Response) => {
  sendBuiltSubscription(req, res, true, { isLive: true, rotationState: 'live' });
});
app.get('/sub/auto', subLimiter, (req: Request, res: Response) => {
  sendBuiltSubscription(req, res, false, { isLive: true, rotationState: 'live' });
});

// Public rotating 30-min trial subscription delivery endpoint (GET & HEAD, ETag/304, smart_country default, 5m grace)
app.head('/sub/trial/:token', subLimiter, (req: Request, res: Response) => {
  handleTrialSubscriptionRequest(req, res, true);
});
app.get('/sub/trial/:token', subLimiter, (req: Request, res: Response) => {
  handleTrialSubscriptionRequest(req, res, false);
});

// Public streaming Gemini AI agent chat (tool-calling, multi-turn session, rate-limited)
const publicAiLimiter = createRateLimiter(30, 60_000);
const PublicChatSchema = z.object({
  prompt: z.string().min(1).max(1200),
  sessionId: z.string().regex(/^[a-zA-Z0-9_-]{8,64}$/).optional(),
  resetSession: z.boolean().optional(),
  authorName: z.string().min(1).max(40).optional(),
  context: z.record(z.string(), z.unknown()).optional(),
});

app.post('/api/public/ai/chat', publicAiLimiter, async (req: Request, res: Response) => {
  const parsed = PublicChatSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Введите корректный вопрос (1–1200 символов).' });
    return;
  }

  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const send = (payload: Record<string, unknown>) => {
    res.write(`data: ${JSON.stringify(payload)}\n\n`);
  };

  try {
    const authorName = (parsed.data.authorName || 'Посетитель').replace(/[<>\n\r]/g, '').slice(0, 32);
    const sessionId = parsed.data.sessionId || crypto.randomUUID();
    const baseUrl = getBaseUrlFromRequest(req.get('host'), req.protocol);

    await AgentOrchestrator.streamWebAgentChat({
      sessionId,
      prompt: parsed.data.prompt,
      resetSession: parsed.data.resetSession,
      authorName,
      baseUrl,
      context: parsed.data.context || {},
      getSchedulerStatus: () => backgroundScheduler.getStatus() as unknown as Record<string, unknown>,
      serializeServers: (maxCount) => serializePublicServers(maxCount),
      onEvent: (ev) => send(ev as Record<string, unknown>),
    });
    res.end();
  } catch (err: any) {
    send({
      type: 'error',
      text: err?.message || 'Ошибка обращения к Gemini API.',
    });
    res.end();
  }
});

const RecommendNodesSchema = z.object({
  goal: z.string().max(300).optional(),
  protocol: z.string().max(32).optional(),
  russiaFocused: z.boolean().optional(),
});

app.post('/api/public/ai/recommend', publicAiLimiter, async (req: Request, res: Response) => {
  const parsed = RecommendNodesSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid recommendation parameters.' });
    return;
  }
  try {
    const rec = await AgentOrchestrator.recommendBestNodes(parsed.data);
    res.json(rec);
  } catch (err: any) {
    const statusCode = Number(err?.statusCode) || 502;
    res.status(statusCode).json({ error: err?.message || 'Ошибка AI-подбора узлов.' });
  }
});

// ==========================================
// TELEGRAM BOT & AUTH ROUTES
// ==========================================
app.get('/api/public/telegram/status', (req: Request, res: Response) => {
  const baseUrl = getBaseUrlFromRequest(req.get('host'), req.protocol);
  res.json({
    ...getTelegramPublicStatus(baseUrl),
    tunnel: tunnelManager.getStatus(),
  });
});

app.post('/api/public/tunnel/restart', expensiveLimiter, async (req: Request, res: Response) => {
  try {
    const rawProvider = req.body?.provider;
    const preferred =
      rawProvider === 'localhost.run' || rawProvider === 'localtunnel' ? rawProvider : undefined;
    const tunnel = await tunnelManager.restart(preferred);
    const baseUrl = getBaseUrlFromRequest(req.get('host'), req.protocol);
    const trial = await getCurrentTrialInfo(baseUrl);
    if (tunnel.active) {
      void botManager.syncMenuButton(true);
    }
    realtimeHub.broadcastTunnelStatus(tunnel);
    res.json({
      tunnel,
      baseUrl,
      trial,
      liveSubUrl: `${baseUrl}/sub/live`,
      telegram: getTelegramPublicStatus(baseUrl),
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Не удалось перезапустить внешний туннель.' });
  }
});

// Authenticate via Telegram Login Widget payload, WebApp initData, or 6-digit /link code
app.post('/api/auth/telegram', expensiveLimiter, (req: Request, res: Response) => {
  const body = req.body || {};
  try {
    if (typeof body.code === 'string' && /^\d{6}$/.test(body.code.trim())) {
      const redeemed = redeemTelegramLinkCode(body.code.trim());
      if (!redeemed) {
        res.status(401).json({ error: 'Код недействителен или истёк. Получите новый код командой /link в боте.' });
        return;
      }
      const displayName = redeemed.user.last_name
        ? `${redeemed.user.first_name} ${redeemed.user.last_name}`
        : redeemed.user.first_name;
      res.json({
        user: {
          uid: `tg_${redeemed.user.id}`,
          tgId: redeemed.user.id,
          displayName,
          username: redeemed.user.username || '',
          photoUrl: redeemed.user.photo_url || '',
          sessionToken: redeemed.sessionToken,
        },
      });
      return;
    }

    const tgUser = typeof body.initData === 'string' && body.initData.length > 0
      ? verifyTelegramWebAppInitData(body.initData)
      : verifyTelegramLoginPayload(body);

    const sessionToken = issueTelegramSessionToken(tgUser);
    const displayName = tgUser.last_name ? `${tgUser.first_name} ${tgUser.last_name}` : tgUser.first_name;

    realtimeHub.pushAgentEntry({
      kind: 'telegram',
      agent: 'TELEGRAM_AUTH',
      title: `Вход через Telegram: ${tgUser.username ? '@' + tgUser.username : displayName}`,
      message: `Подтверждена HMAC-подпись для Telegram ID ${tgUser.id}.`,
    });

    res.json({
      user: {
        uid: `tg_${tgUser.id}`,
        tgId: tgUser.id,
        displayName,
        username: tgUser.username || '',
        photoUrl: tgUser.photo_url || '',
        sessionToken,
      },
    });
  } catch (err: any) {
    res.status(401).json({ error: err?.message || 'Telegram authorization failed.' });
  }
});

// Deep-link one-click login via Telegram bot (/start login_<nonce>)
app.post('/api/auth/telegram/request', expensiveLimiter, (_req: Request, res: Response) => {
  const created = createPendingBotLogin();
  const polling = botManager.getStatus();
  res.json({
    nonce: created.nonce,
    expiresAt: created.expiresAt,
    deepLink: created.deepLink,
    botUsername: created.botUsername,
    configured: isTelegramConfigured(),
    pollingActive: polling.active,
    tokenError: polling.lastError || null,
    tokenHint: polling.tokenHint || null,
    lastErrorCode: polling.lastErrorCode ?? null,
    tunnelUrl: tunnelManager.getPublicUrl(),
  });
});

app.get('/api/auth/telegram/poll/:nonce', (req: Request, res: Response) => {
  const nonce = String(req.params.nonce || '').trim();
  if (!/^[A-Za-z0-9_-]{8,32}$/.test(nonce)) {
    res.status(400).json({ status: 'expired' });
    return;
  }
  const result = checkPendingBotLogin(nonce);
  if (result.status === 'approved') {
    const displayName = result.user.last_name
      ? `${result.user.first_name} ${result.user.last_name}`
      : result.user.first_name;
    res.json({
      status: 'approved',
      user: {
        uid: `tg_${result.user.id}`,
        tgId: result.user.id,
        displayName,
        username: result.user.username || '',
        photoUrl: result.user.photo_url || '',
        sessionToken: result.sessionToken,
      },
    });
    return;
  }
  res.json(result);
});

// Webhook mode is disabled — bot runs exclusively via Long Polling (getUpdates)
app.post('/api/telegram/webhook', (_req: Request, res: Response) => {
  res.status(410).json({
    error: 'Webhook mode disabled. Bot runs in Long Polling mode (getUpdates).',
  });
});

app.get('/api/telegram/info', requireAdmin, async (_req: Request, res: Response) => {
  const polling = botManager.getStatus();
  try {
    const [me, webhook] = await Promise.all([
      callTelegramApi('getMe'),
      callTelegramApi('getWebhookInfo'),
    ]);
    res.json({ polling, me, webhook });
  } catch (err: any) {
    res.status(503).json({ polling, error: err?.message || 'Telegram Bot API unavailable.' });
  }
});

app.post('/api/telegram/polling/start', requireAdmin, expensiveLimiter, async (_req: Request, res: Response) => {
  try {
    const polling = await botManager.start();
    res.json({ polling });
  } catch (err: any) {
    res.status(503).json({ error: err?.message || 'Failed to start Telegram polling.' });
  }
});

app.post('/api/telegram/polling/stop', requireAdmin, (_req: Request, res: Response) => {
  const polling = botManager.stop();
  res.json({ polling });
});

app.post('/api/telegram/sync-commands', requireAdmin, expensiveLimiter, async (_req: Request, res: Response) => {
  try {
    const result = await botManager.syncCommandsAndMenu();
    res.status(result.ok ? 200 : 400).json(result);
  } catch (err: any) {
    res.status(503).json({ ok: false, error: err?.message || 'Failed to sync Telegram commands.' });
  }
});

const TelegramTestSchema = z.object({
  chatId: z.string().min(1).max(64).regex(/^-?\d+$/),
  message: z.string().min(1).max(1000),
});

app.post('/api/telegram/send-test', requireAdmin, expensiveLimiter, async (req: Request, res: Response) => {
  const parsed = TelegramTestSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Укажите числовой chat_id и текст сообщения.' });
    return;
  }
  try {
    const result = await sendTelegramMessage(parsed.data.chatId, parsed.data.message);
    res.status(result.ok ? 200 : 400).json(result);
  } catch (err: any) {
    res.status(503).json({ error: err?.message || 'Failed to send Telegram message.' });
  }
});

// Public token-gated subscription endpoint
app.get('/sub/:token', subLimiter, (req: Request, res: Response) => {
  const token = String(req.params.token || '');
  if (!/^[a-zA-Z0-9_\-]{12,128}$/.test(token)) {
    res.status(400).send('Invalid subscription token format.');
    return;
  }
  const requestedFormat = String(req.query.format || '');

  let matchedNodes: VpnNode[] = [];
  let subName = 'NEXUS Subscription';
  let targetFormat = requestedFormat;

  const sub = Array.from(storage.subscriptions.values()).find((s) => s.token === token);
  if (sub) {
    matchedNodes = sub.selectedNodeIds.map((id) => storage.nodes.get(id)).filter(Boolean) as VpnNode[];
    subName = sub.name;
  } else {
    const prof = Array.from(storage.profiles.values()).find((p) => p.token === token);
    if (prof) {
      if (prof.status === 'disabled') {
        res.status(403).send('Profile is disabled by administrator.');
        return;
      }
      const parentSub = storage.subscriptions.get(prof.subscriptionId);
      matchedNodes = (parentSub?.selectedNodeIds || [])
        .map((id) => storage.nodes.get(id))
        .filter(Boolean) as VpnNode[];
      subName = prof.name;
      if (!targetFormat && prof.clientFormat !== 'auto') {
        targetFormat = prof.clientFormat;
      }
    } else {
      res.status(404).send('Subscription token not found on server cache. Sync subscriptions from admin console first.');
      return;
    }
  }

  const ua = (req.get('user-agent') || '').toLowerCase();
  if (!targetFormat) {
    if (ua.includes('clash') || ua.includes('mihomo')) targetFormat = 'clash';
    else if (ua.includes('sing-box') || ua.includes('singbox')) targetFormat = 'sing-box';
    else if (ua.includes('shadowrocket')) targetFormat = 'shadowrocket';
    else targetFormat = 'base64';
  }

  res.setHeader('Profile-Update-Interval', '6');
  const { contentType, data } = formatSubscriptionOutput(matchedNodes, targetFormat, subName);
  res.setHeader('Content-Type', contentType);
  res.send(data);
});

// ==========================================
// AUTHENTICATED READ ROUTES
// ==========================================

app.get('/api/me', requireAuth, (req: Request, res: Response) => {
  res.json({ user: req.user });
});

app.get('/api/dashboard', requireAuth, (req: Request, res: Response) => {
  const metrics = storage.getDashboardMetrics();
  res.json({
    metrics,
    recentEvents: storage.monitoringEvents.slice(0, 10),
    activeAgentsCount: Array.from(storage.agents.values()).filter((a) => a.status === 'running').length,
    timestamp: new Date().toISOString(),
  });
});

app.get('/api/agents', requireAuth, (req: Request, res: Response) => {
  res.json(Array.from(storage.agents.values()));
});

app.get('/api/monitoring', requireAuth, (req: Request, res: Response) => {
  const type = typeof req.query.type === 'string' ? req.query.type : undefined;
  const severity = typeof req.query.severity === 'string' ? req.query.severity : undefined;
  const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 500);
  let events = [...storage.monitoringEvents];
  if (type) events = events.filter((e) => e.type === type);
  if (severity) events = events.filter((e) => e.severity === severity);
  res.json(events.slice(0, limit));
});

app.get('/api/monitoring/stream', requireAuth, (req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();

  const sendEvent = (data: string) => {
    res.write(`data: ${data}\n\n`);
  };

  const unsubscribe = storage.subscribeSse(sendEvent);
  sendEvent(JSON.stringify({ id: 'connected', type: 'system', severity: 'info', message: 'Real-time event stream connected', timestamp: new Date().toISOString() }));

  req.on('close', () => unsubscribe());
});

app.get('/api/settings', requireAuth, (req: Request, res: Response) => {
  res.json(storage.settings);
});

app.get('/api/nodes', requireAuth, (req: Request, res: Response) => {
  const nodes = Array.from(storage.nodes.values()).map((n) => storage.stripNodeSecrets(n));
  res.json(nodes.slice(0, 200));
});

// ==========================================
// ADMIN-ONLY COMPUTE & MUTATION ROUTES
// ==========================================

// Phase 2: Real GitHub public source discovery
app.post('/api/sources/discover', requireAdmin, expensiveLimiter, async (req: Request, res: Response) => {
  const parsed = DiscoverSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid discovery query.', issues: parsed.error.issues });
    return;
  }
  try {
    const query = parsed.data.query || 'v2ray subscription free';
    const result = await AgentOrchestrator.discoverPublicSources(query);
    storage.logAudit(req.user!.email, 'SOURCE_DISCOVER', query, `Found ${result.discovered.length} public repos`, req.user!.uid);
    res.json(result);
  } catch (err: any) {
    res.status(502).json({ error: err?.message || 'GitHub discovery failed.' });
  }
});

// Phase 2: Batch collect from the real verified GitHub source catalog
const CollectBatchSchema = z.object({
  category: z.enum(['all', 'global', 'russia_whitelist']).optional(),
  limit: z.number().int().min(1).max(12).optional(),
  offset: z.number().int().min(0).max(100).optional(),
});

app.post('/api/sources/collect-batch', requireAdmin, expensiveLimiter, async (req: Request, res: Response) => {
  const parsed = CollectBatchSchema.safeParse(req.body || {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid batch parameters.', issues: parsed.error.issues });
    return;
  }

  const category = parsed.data.category || 'all';
  const limit = parsed.data.limit ?? 6;
  const offset = parsed.data.offset ?? 0;

  const pool = category === 'global'
    ? GLOBAL_GITHUB_SOURCES
    : category === 'russia_whitelist'
    ? RUSSIA_WHITELIST_SOURCES
    : ALL_REAL_SOURCES;
  const slice = pool.slice(offset, offset + limit);

  const runs: SourceRun[] = [];
  const collectedNodes: VpnNode[] = [];
  const qItems: QuarantineItem[] = [];

  const settled = await workerPool.mapConcurrent(
    slice,
    async (entry) => {
      const result = await AgentOrchestrator.ingestFromUrl(
        { id: entry.id, name: entry.name, url: entry.url },
        1024 * 1024
      );
      const live = storage.sources.get(entry.id);
      if (live) {
        live.lastCheckedAt = result.run.timestamp;
        live.status = result.run.status === 'error' ? 'error' : 'active';
        if (result.run.detectedFormat !== 'http-304-cached') {
          live.totalNodes = result.run.importedCount;
          live.quarantinedNodes = result.run.quarantinedCount;
          live.duplicateNodes = result.run.duplicateCount;
        }
        live.lastError = result.run.errorMessage;
      }
      return result;
    },
    {
      priority: 'high',
      labelPrefix: 'batch-collect',
      getHostKey: (e) => {
        try {
          return new URL(e.url).hostname;
        } catch {
          return e.id;
        }
      },
    }
  );

  for (const item of settled) {
    if (!item.ok) continue;
    runs.push(item.value.run);
    collectedNodes.push(...item.value.nodes.slice(0, 60).map((n) => storage.stripNodeSecrets(n)));
    qItems.push(...item.value.quarantineItems.slice(0, 15));
  }

  storage.logAudit(
    req.user!.email,
    'BATCH_COLLECT_SOURCES',
    category,
    `processed=${slice.length}, nodes=${collectedNodes.length}`,
    req.user!.uid
  );

  res.json({
    processed: slice.length,
    category,
    runs,
    nodes: collectedNodes.slice(0, 150),
    quarantineItems: qItems.slice(0, 50),
    totalPoolNodes: storage.nodes.size,
  });
});

// Phase 2: SSRF-safe fetch + multi-protocol parse + dedup + quarantine (returns normalized docs to persist in Firestore)
app.post('/api/sources/fetch-parse', requireAdmin, expensiveLimiter, async (req: Request, res: Response) => {
  const parsed = FetchSourceSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid source payload.', issues: parsed.error.issues });
    return;
  }

  const { id, name, url, maxBytes } = parsed.data;
  const result = await AgentOrchestrator.ingestFromUrl({ id, name, url }, maxBytes);
  storage.logAudit(req.user!.email, 'SOURCE_FETCH_PARSE', name, `status=${result.run.status}, imported=${result.run.importedCount}`, req.user!.uid);

  // Strip raw secrets before returning node metadata to client UI / Firestore storage
  const safeNodes = result.nodes.map((n) => storage.stripNodeSecrets(n));
  res.json({
    run: result.run,
    nodes: safeNodes,
    quarantineItems: result.quarantineItems,
  });
});

// Phase 2: Parse manually pasted configs (URI list, base64, Clash YAML, sing-box JSON, WireGuard)
app.post('/api/sources/import', requireAdmin, expensiveLimiter, (req: Request, res: Response) => {
  const parsedBody = ImportConfigSchema.safeParse(req.body);
  if (!parsedBody.success) {
    res.status(400).json({ error: 'Invalid import payload.', issues: parsedBody.error.issues });
    return;
  }

  const { rawContent } = parsedBody.data;
  const sourceId = parsedBody.data.sourceId || `src_manual_${Date.now()}`;
  const sourceName = parsedBody.data.sourceName || `Manual Import ${new Date().toISOString().slice(0, 10)}`;
  const now = new Date().toISOString();

  const parsed = parseRawSubscriptionContent(rawContent, sourceId);
  const qItems: QuarantineItem[] = parsed.quarantined.slice(0, 50).map((q, idx) => ({
    id: `q_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 5)}`,
    sourceId,
    sourceName,
    reason: q.reason.slice(0, 250),
    rawPreview: q.raw.slice(0, 240),
    detectedScheme: q.detectedScheme.slice(0, 60),
    timestamp: now,
  }));

  for (const node of parsed.nodes) {
    storage.nodes.set(node.id, node);
  }
  storage.quarantineItems.unshift(...qItems);
  if (storage.quarantineItems.length > 500) {
    storage.quarantineItems = storage.quarantineItems.slice(0, 500);
  }

  const run: SourceRun = {
    id: `run_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
    sourceId,
    sourceName,
    status: parsed.quarantined.length > 0 && parsed.nodes.length > 0 ? 'partial' : 'completed',
    detectedFormat: parsed.detectedFormat,
    bytesFetched: Buffer.byteLength(rawContent, 'utf8'),
    totalFound: parsed.totalFound,
    importedCount: parsed.nodes.length,
    duplicateCount: parsed.duplicateCount,
    quarantinedCount: parsed.quarantined.length,
    timestamp: now,
  };
  storage.sourceRuns.unshift(run);

  storage.logAudit(req.user!.email, 'MANUAL_IMPORT', sourceName, `imported=${run.importedCount}, dup=${run.duplicateCount}, quarantined=${run.quarantinedCount}`, req.user!.uid);
  storage.emitEvent({
    type: 'source',
    severity: 'info',
    message: `Manual import "${sourceName}": ${run.importedCount} parsed, ${run.duplicateCount} duplicates, ${run.quarantinedCount} quarantined.`,
    details: `Detected format: ${run.detectedFormat}`,
  });

  res.json({
    sourceId,
    sourceName,
    run,
    nodes: parsed.nodes.map((n) => storage.stripNodeSecrets(n)),
    quarantineItems: qItems,
  });
});

// Honest DNS / TCP / TLS endpoint probe (SSRF-guarded)
app.post('/api/nodes/check', requireAdmin, expensiveLimiter, async (req: Request, res: Response) => {
  const parsed = ProbeNodeSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid probe parameters.', issues: parsed.error.issues });
    return;
  }

  const existingNode = parsed.data.id ? storage.nodes.get(parsed.data.id) : undefined;
  const targetNode: VpnNode = existingNode
    ? { ...existingNode, hostname: parsed.data.hostname, port: parsed.data.port, protocol: parsed.data.protocol }
    : {
        id: parsed.data.id || `probe_${Date.now()}`,
        sourceId: 'probe',
        protocol: parsed.data.protocol,
        hostname: parsed.data.hostname,
        port: parsed.data.port,
        country: 'Unknown',
        countryCode: 'UNK',
        configurationHash: 'probe',
        validationStatus: 'valid',
        probeStatus: 'untested',
        latencyMs: 0,
        latencyHistory: [],
        stabilityScore: 0,
        overallScore: 0,
        compatibility: { clash: false, singBox: false, v2ray: false, shadowrocket: false, hiddify: false, nekobox: false },
        firstSeen: new Date().toISOString(),
        lastSeen: new Date().toISOString(),
        lastChecked: new Date().toISOString(),
      };

  try {
    const probeResult = await probeNode(targetNode);
    const updated = updateNodeWithProbe(targetNode, probeResult);
    if (existingNode) {
      storage.nodes.set(existingNode.id, updated);
    }
    storage.emitEvent({
      type: 'node',
      severity: probeResult.status === 'offline' ? 'warning' : 'info',
      message: `Probe ${targetNode.hostname}:${targetNode.port} -> ${probeResult.status}${probeResult.latencyMs ? ` (${probeResult.latencyMs}ms)` : ''}`,
      details: probeResult.probeNote,
    });
    res.json({
      probeResult,
      updatedStatus: updated.probeStatus,
      latencyMs: updated.latencyMs,
      latencyHistory: updated.latencyHistory || [],
      probeNote: updated.probeNote,
    });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Probe failed.' });
  }
});

// Run a single agent
app.post('/api/agents/:id/run', requireAdmin, expensiveLimiter, async (req: Request, res: Response) => {
  const agentId = String(req.params.id || '');
  if (!/^agent_\d{1,2}$/.test(agentId)) {
    res.status(400).json({ error: 'Invalid agent ID.' });
    return;
  }
  try {
    const result = await AgentOrchestrator.runAgent(agentId);
    storage.logAudit(req.user!.email, 'AGENT_RUN', agentId, result.message, req.user!.uid);
    res.status(result.success ? 200 : 400).json(result);
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Agent error.' });
  }
});

// Scheduler status & admin control routes
app.get('/api/scheduler/status', requireAuth, (_req: Request, res: Response) => {
  res.json(backgroundScheduler.getStatus());
});

app.post('/api/scheduler/start', requireAdmin, (_req: Request, res: Response) => {
  const status = backgroundScheduler.start();
  storage.logAudit(_req.user!.email, 'SCHEDULER_START', 'background_scheduler', undefined, _req.user!.uid);
  res.json(status);
});

app.post('/api/scheduler/stop', requireAdmin, (_req: Request, res: Response) => {
  const status = backgroundScheduler.stop();
  storage.logAudit(_req.user!.email, 'SCHEDULER_STOP', 'background_scheduler', undefined, _req.user!.uid);
  res.json(status);
});

app.post('/api/scheduler/run-now', requireAdmin, expensiveLimiter, async (req: Request, res: Response) => {
  const status = await backgroundScheduler.runOnce('manual');
  storage.logAudit(req.user!.email, 'SCHEDULER_RUN_NOW', 'background_scheduler', status.lastSummary || undefined, req.user!.uid);
  res.json(status);
});

app.post('/api/scheduler/pause-queue', requireAdmin, (req: Request, res: Response) => {
  workerPool.pauseBackground();
  const status = backgroundScheduler.getStatus();
  storage.logAudit(req.user!.email, 'QUEUE_PAUSE', 'worker_pool', undefined, req.user!.uid);
  res.json(status);
});

app.post('/api/scheduler/resume-queue', requireAdmin, (req: Request, res: Response) => {
  workerPool.resumeBackground();
  const status = backgroundScheduler.getStatus();
  storage.logAudit(req.user!.email, 'QUEUE_RESUME', 'worker_pool', undefined, req.user!.uid);
  res.json(status);
});

app.post('/api/scheduler/drain-queue', requireAdmin, (req: Request, res: Response) => {
  const { dropped } = workerPool.drainBackgroundQueue();
  const status = backgroundScheduler.getStatus();
  storage.logAudit(req.user!.email, 'QUEUE_DRAIN', 'worker_pool', `dropped=${dropped}`, req.user!.uid);
  res.json({ dropped, status });
});

const ConcurrencySchema = z.object({
  limit: z.number().int().min(1).max(8),
});

app.post('/api/scheduler/concurrency', requireAdmin, (req: Request, res: Response) => {
  const parsed = ConcurrencySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Concurrency limit must be an integer between 1 and 8.' });
    return;
  }
  workerPool.setLimit(parsed.data.limit);
  const status = backgroundScheduler.getStatus();
  storage.logAudit(req.user!.email, 'QUEUE_CONCURRENCY', 'worker_pool', `limit=${parsed.data.limit}`, req.user!.uid);
  res.json(status);
});

// Update backend settings
app.post('/api/settings', requireAdmin, (req: Request, res: Response) => {
  const parsed = UpdateSettingsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid settings payload.', issues: parsed.error.issues });
    return;
  }
  if (parsed.data.autoHealEnabled !== undefined) storage.settings.autoHealEnabled = parsed.data.autoHealEnabled;
  if (parsed.data.probeIntervalMinutes !== undefined) {
    storage.settings.probeIntervalMinutes = parsed.data.probeIntervalMinutes;
    backgroundScheduler.reschedule();
  }
  if (parsed.data.maxNodesPerSubscription !== undefined) storage.settings.maxNodesPerSubscription = parsed.data.maxNodesPerSubscription;
  if (parsed.data.maxFetchBytes !== undefined) storage.settings.maxFetchBytes = parsed.data.maxFetchBytes;
  storage.settings.updatedAt = new Date().toISOString();
  storage.logAudit(req.user!.email, 'UPDATE_SETTINGS', 'global_settings', JSON.stringify(parsed.data), req.user!.uid);
  res.json(storage.settings);
});

// Server-side QR code generator
app.post('/api/qr', requireAuth, async (req: Request, res: Response) => {
  const parsed = QrSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid QR URL.' });
    return;
  }
  try {
    const qrDataUrl = await QRCode.toDataURL(parsed.data.text, {
      margin: 1,
      color: { dark: '#174A83', light: '#F4EBD8' },
      width: 260,
    });
    res.json({ qrDataUrl });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'QR generation failed.' });
  }
});

// Server-side Gemini AI Assistant
app.post('/api/ai/ask', requireAdmin, expensiveLimiter, async (req: Request, res: Response) => {
  const parsed = AskAiSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid prompt.', issues: parsed.error.issues });
    return;
  }
  try {
    const response = await AgentOrchestrator.queryGeminiAi(parsed.data.prompt, parsed.data.context);
    storage.logAudit(req.user!.email, 'AI_QUERY', 'gemini-helium', parsed.data.prompt.slice(0, 120), req.user!.uid);
    res.json({ response, model: 'gemini-helium' });
  } catch (err: any) {
    const statusCode = Number(err?.statusCode) || 502;
    res.status(statusCode).json({ error: err?.message || 'Gemini AI request failed.' });
  }
});

// Keep references typed for compatibility
void ({} as Source);

// ==========================================
// CLIENT SERVER SETUP (Vite in dev, static in prod)
// ==========================================
async function startServer() {
  const isProduction = process.env.NODE_ENV === 'production';

  if (!isProduction) {
    const distDir = path.resolve(__dirname, 'dist');
    const distIndexHtmlPath = path.join(distDir, 'index.html');
    const distAssetsDir = path.join(distDir, 'assets');

    const getMaxClientSourceMtime = (): number => {
      let maxMtime = 0;
      for (const rel of ['index.html', 'package.json', 'vite.config.ts']) {
        try {
          const st = fs.statSync(path.resolve(__dirname, rel));
          if (st.mtimeMs > maxMtime) maxMtime = st.mtimeMs;
        } catch {
          // ignore missing file
        }
      }
      const walkSrc = (dir: string) => {
        let entries: fs.Dirent[] = [];
        try {
          entries = fs.readdirSync(dir, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of entries) {
          if (entry.name === 'server' || entry.name === 'node_modules') continue;
          const full = path.join(dir, entry.name);
          if (entry.isDirectory()) {
            walkSrc(full);
          } else {
            try {
              const st = fs.statSync(full);
              if (st.mtimeMs > maxMtime) maxMtime = st.mtimeMs;
            } catch {
              // ignore
            }
          }
        }
      };
      walkSrc(path.resolve(__dirname, 'src'));
      return maxMtime;
    };

    const { createServer: createViteServer, build: viteBuild } = await import('vite');

    let useDistInDev = false;
    try {
      let distMtime = 0;
      if (fs.existsSync(distIndexHtmlPath)) {
        distMtime = fs.statSync(distIndexHtmlPath).mtimeMs;
      }
      const srcMtime = getMaxClientSourceMtime();
      if (!distMtime || srcMtime > distMtime + 50) {
        await viteBuild({ logLevel: 'warn' });
      }
      useDistInDev = fs.existsSync(distIndexHtmlPath) && fs.existsSync(distAssetsDir);
    } catch (err) {
      console.warn('[NEXUS] Pre-bundling dev assets failed, falling back to Vite dev middleware:', err);
      useDistInDev = false;
    }

    const devBootTag = Date.now().toString(36);
    const devBase = `/__b/${devBootTag}/`;
    const viteClientShim = `const sheetsMap = new Map();
export function updateStyle(id, content) {
  let style = sheetsMap.get(id);
  if (!style) {
    style = document.createElement('style');
    style.setAttribute('type', 'text/css');
    style.setAttribute('data-vite-dev-id', id);
    style.textContent = content;
    document.head.appendChild(style);
  } else if (style.textContent !== content) {
    style.textContent = content;
  }
  sheetsMap.set(id, style);
}
export function removeStyle(id) {
  const style = sheetsMap.get(id);
  if (style) {
    style.remove();
    sheetsMap.delete(id);
  }
}
export function createHotContext() {
  const noop = () => {};
  return { data: {}, accept: noop, acceptExports: noop, dispose: noop, prune: noop, invalidate: noop, on: noop, off: noop, send: noop };
}
export function injectQuery(url, queryToInject) {
  if (url[0] !== '.' && url[0] !== '/') return url;
  const pathname = url.replace(/[?#].*$/, '');
  const { search, hash } = new URL(url, 'http://vite.dev');
  return pathname + '?' + queryToInject + (search ? '&' + search.slice(1) : '') + (hash || '');
}
export class ErrorOverlay {}
`;

    // Serve a lightweight no-HMR /@vite/client shim so Vite 8 never attempts a WebSocket
    // connection to unexposed port 24678 ("WebSocket closed without opened.")
    const sendViteClientShim = (_req: Request, res: Response) => {
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'public, max-age=86400, immutable');
      res.send(viteClientShim);
    };
    app.get(`${devBase}@vite/client`, sendViteClientShim);
    app.get('/@vite/client', sendViteClientShim);

    if (useDistInDev) {
      app.use(
        '/assets',
        express.static(distAssetsDir, {
          immutable: true,
          maxAge: '365d',
          fallthrough: false,
        })
      );
      app.use('/assets', (_err: unknown, _req: Request, res: Response, _next: express.NextFunction) => {
        res.status(404);
        res.setHeader('Cache-Control', 'no-store');
        res.send('Not Found');
      });
    }

    // Force browser disk/memory caching on boot-scoped Vite dev modules if fallback is used
    app.use((req, res, next) => {
      if (req.method === 'GET' && req.url.startsWith(devBase)) {
        const immutableHeader = 'public, max-age=86400, immutable';
        const origSetHeader = res.setHeader.bind(res);
        res.setHeader = (name: string, value: number | string | readonly string[]) => {
          if (String(name).toLowerCase() === 'cache-control') {
            return origSetHeader(name, res.statusCode >= 400 ? 'no-store' : immutableHeader);
          }
          return origSetHeader(name, value as string);
        };
        const origWriteHead = res.writeHead.bind(res);
        res.writeHead = ((statusCode: number, ...rest: unknown[]) => {
          origSetHeader('Cache-Control', statusCode >= 400 ? 'no-store' : immutableHeader);
          return (origWriteHead as (...args: unknown[]) => Response)(statusCode, ...rest);
        }) as typeof res.writeHead;
        origSetHeader('Cache-Control', immutableHeader);
      }
      next();
    });

    const vite = await createViteServer({
      base: devBase,
      server: { middlewareMode: true, hmr: false, ws: false, allowedHosts: true },
      appType: 'custom',
    });
    app.use(vite.middlewares);

    let cachedDistHtml: string | null = useDistInDev ? fs.readFileSync(distIndexHtmlPath, 'utf8') : null;
    let cachedTransformedHtml: string | null = null;
    app.get('*', async (req: Request, res: Response, next) => {
      if (req.path.startsWith('/api/') || req.path.startsWith('/sub/')) {
        next();
        return;
      }
      if (req.originalUrl.startsWith(devBase) || req.originalUrl.startsWith('/assets/')) {
        res.status(404);
        res.setHeader('Cache-Control', 'no-store');
        res.send('Not Found');
        return;
      }
      try {
        if (cachedDistHtml) {
          res.status(200);
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.send(cachedDistHtml);
          return;
        }
        if (!cachedTransformedHtml) {
          const rawHtml = fs.readFileSync(path.resolve(__dirname, 'index.html'), 'utf8');
          cachedTransformedHtml = await vite.transformIndexHtml(req.originalUrl, rawHtml);
        }
        res.status(200);
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.send(cachedTransformedHtml);
      } catch (err) {
        next(err);
      }
    });
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distPath)) {
      app.use(express.static(distPath));
      app.get('*', (req: Request, res: Response) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  const httpServer = http.createServer(app);
  realtimeHub.init(httpServer);

  realtimeHub.pushAgentEntry({
    kind: 'result',
    agent: 'SYSTEM',
    title: 'Платформа NEXUS запущена',
    message: `WebSocket-канал активен · Gemini AI: ${process.env.GEMINI_API_KEY ? 'CONFIGURED' : 'NOT CONFIGURED'} · Telegram Bot: ${process.env.TELEGRAM_BOT_TOKEN ? 'CONFIGURED' : 'NOT CONFIGURED'} · Пробные ссылки обновляются каждые 30 мин.`,
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`[NEXUS VPN Intelligence] Server + WebSocket listening on port ${PORT}`);
  });

  // Configure Telegram Long-Polling Bot Engine (dependency injection avoids circular imports)
  botManager.configure({
    getBaseUrl: () => getBaseUrlFromRequest(),
    askGemini: (prompt, ctx) => AgentOrchestrator.queryGeminiAi(prompt, ctx),
    agentTurn: (params) => AgentOrchestrator.runTelegramAgentTurn(params),
    recommendNodes: () =>
      AgentOrchestrator.recommendBestNodes({
        goal: 'Лучшие стабильные узлы с минимальным пингом',
        russiaFocused: true,
      }),
    getSchedulerStatus: () => backgroundScheduler.getStatus() as unknown as Record<string, unknown>,
    collectSource: async (src, maxBytes) => {
      const result = await AgentOrchestrator.ingestFromUrl(src, maxBytes);
      const live = storage.sources.get(src.id);
      if (live) {
        live.lastCheckedAt = result.run.timestamp;
        live.status = result.run.status === 'error' ? 'error' : 'active';
        live.totalNodes = result.run.importedCount;
        live.quarantinedNodes = result.run.quarantinedCount;
        live.duplicateNodes = result.run.duplicateCount;
        live.lastError = result.run.errorMessage;
      }
      return result;
    },
  });

  // Always start Telegram bot daemon with self-healing watchdog (independent of connected users)
  botManager.enableAlwaysOn();

  // Start automatic LocalTunnel (subdomain: nexusvpn) with end-to-end health verification
  tunnelManager.setOnUrlChanged(() => {
    void botManager.syncMenuButton(true);
    realtimeHub.broadcastTunnelStatus(tunnelManager.getStatus());
  });
  tunnelManager.setOnStatusChanged((status) => {
    realtimeHub.broadcastTunnelStatus(status);
  });
  tunnelManager.enable(PORT);

  // Start Stage 1 in-container background scheduler cleanly (independent of connected users)
  backgroundScheduler.start();

  const shutdown = () => {
    backgroundScheduler.stop();
    botManager.shutdown();
    tunnelManager.shutdown();
    realtimeHub.dispose();
    httpServer.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);

  // Safe non-blocking initial parallel collection of 4 compact verified GitHub lists (real data only)
  setTimeout(async () => {
    const initialIds = ['cat_ru_01', 'cat_ru_05', 'cat_ru_13', 'cat_gl_01'];
    const targets = ALL_REAL_SOURCES.filter((s) => initialIds.includes(s.id));
    realtimeHub.pushAgentEntry({
      kind: 'thought',
      agent: 'COLLECTOR',
      title: `Подготовка пула из ${ALL_REAL_SOURCES.length} реальных источников GitHub`,
      message: `Загружено ${GLOBAL_GITHUB_SOURCES.length} глобальных и ${RUSSIA_WHITELIST_SOURCES.length} RU/whitelist списков. Выполняю параллельный первичный сбор 4 компактных фидов…`,
    });
    await workerPool.mapConcurrent(
      targets,
      async (entry) => {
        const result = await AgentOrchestrator.ingestFromUrl(
          { id: entry.id, name: entry.name, url: entry.url },
          512 * 1024
        );
        const live = storage.sources.get(entry.id);
        if (live) {
          live.lastCheckedAt = result.run.timestamp;
          live.status = result.run.status === 'error' ? 'error' : 'active';
          if (result.run.detectedFormat !== 'http-304-cached') {
            live.totalNodes = result.run.importedCount;
            live.quarantinedNodes = result.run.quarantinedCount;
            live.duplicateNodes = result.run.duplicateCount;
          }
          live.lastError = result.run.errorMessage;
        }
        return result;
      },
      {
        priority: 'background',
        labelPrefix: 'warmup-feed',
        getHostKey: (e) => {
          try {
            return new URL(e.url).hostname;
          } catch {
            return e.id;
          }
        },
      }
    );

    // Immediately probe up to 8 freshly loaded nodes so TLS OK / verified counts populate quickly
    const warmupNodes = Array.from(storage.nodes.values())
      .filter((n) => n.probeStatus === 'untested')
      .slice(0, 8);
    if (warmupNodes.length > 0) {
      let tlsOk = 0;
      let tcpOk = 0;
      let offCount = 0;
      const probeSettled = await workerPool.mapConcurrent(
        warmupNodes,
        async (node) => {
          const pr = await probeNode(node);
          const updated = updateNodeWithProbe(node, pr);
          storage.nodes.set(updated.id, updated);
          return updated;
        },
        {
          priority: 'background',
          labelPrefix: 'warmup-probe',
          getHostKey: (n) => n.hostname,
        }
      );
      for (const r of probeSettled) {
        if (!r.ok) continue;
        if (r.value.probeStatus === 'handshake_ok' || r.value.probeStatus === 'tunnel_ok') tlsOk++;
        else if (r.value.probeStatus === 'reachable') tcpOk++;
        else if (r.value.probeStatus === 'offline') offCount++;
      }
      storage.markPoolMutated();
      realtimeHub.pushAgentEntry({
        kind: 'result',
        agent: 'PROBE',
        title: `Первичная проверка ${warmupNodes.length} узлов завершена`,
        message: `TLS OK: ${tlsOk} · TCP OK: ${tcpOk} · Offline: ${offCount}.`,
      });
    }
  }, 1500);
}

startServer().catch((err) => {
  console.error('Fatal error starting server:', err);
  process.exit(1);
});
