import crypto from 'crypto';
import QRCode from 'qrcode';
import { formatReadableNodeTag, formatSubscriptionOutput } from './exporters.ts';
import { storage } from './storage.ts';
import type { ProtocolType, TrialPreviewResponse, VpnNode } from '../types/index.ts';

const ROTATION_MS = 30 * 60 * 1000; // 30 minutes
const GRACE_WINDOW_MS = 5 * 60 * 1000; // 5 minutes grace after rotation boundary
const EPHEMERAL_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');

function getTrialSecret(): string {
  return process.env.TRIAL_TOKEN_SECRET?.trim() || EPHEMERAL_FALLBACK_SECRET;
}

export function getTrialBucket(nowMs: number = Date.now()): number {
  return Math.floor(nowMs / ROTATION_MS);
}

export function computeTrialTokenForBucket(bucket: number): string {
  return crypto
    .createHmac('sha256', getTrialSecret())
    .update(`nexus-trial-v1:${bucket}`)
    .digest('base64url')
    .slice(0, 24);
}

export function computeTrialShortCode(token: string): string {
  const hash = crypto
    .createHash('sha256')
    .update(token)
    .digest('hex')
    .toUpperCase()
    .slice(0, 8);
  return `${hash.slice(0, 4)}-${hash.slice(4, 8)}`;
}

function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function validateTrialToken(
  candidate: string,
  nowMs: number = Date.now()
): { valid: boolean; rotationState: 'active' | 'grace-window' | 'expired'; bucket: number } {
  const currentBucket = getTrialBucket(nowMs);
  if (!/^[a-zA-Z0-9_\-]{20,64}$/.test(candidate)) {
    return { valid: false, rotationState: 'expired', bucket: currentBucket };
  }

  const currentExpected = computeTrialTokenForBucket(currentBucket);
  if (timingSafeEqualStr(candidate, currentExpected)) {
    return { valid: true, rotationState: 'active', bucket: currentBucket };
  }

  // 5-minute grace window into the previous bucket so VPN clients updating mid-boundary don't get 403
  const elapsedInBucket = nowMs - currentBucket * ROTATION_MS;
  if (elapsedInBucket <= GRACE_WINDOW_MS && currentBucket > 0) {
    const prevExpected = computeTrialTokenForBucket(currentBucket - 1);
    if (timingSafeEqualStr(candidate, prevExpected)) {
      return { valid: true, rotationState: 'grace-window', bucket: currentBucket - 1 };
    }
  }

  return { valid: false, rotationState: 'expired', bucket: currentBucket };
}

export function isValidTrialToken(candidate: string): boolean {
  return validateTrialToken(candidate).valid;
}

let lastPublicBaseUrl = '';
let tunnelUrlProvider: (() => string | null) | null = null;

export function registerTunnelUrlProvider(provider: () => string | null) {
  tunnelUrlProvider = provider;
}

export function isPreviewOrLocalHost(hostOrUrl?: string): boolean {
  if (!hostOrUrl) return true;
  const raw = hostOrUrl.trim().toLowerCase();
  let host = raw;
  try {
    if (raw.startsWith('http://') || raw.startsWith('https://')) {
      host = new URL(raw).hostname;
    } else {
      host = raw.split(':')[0];
    }
  } catch {
    host = raw.split(':')[0];
  }
  return (
    !host ||
    host.startsWith('ais-dev-') ||
    host.startsWith('ais-pre-') ||
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '0.0.0.0'
  );
}

export function isTunnelHost(host?: string): boolean {
  if (!host) return false;
  let cleanHost = host.trim().toLowerCase();
  try {
    if (cleanHost.startsWith('http://') || cleanHost.startsWith('https://')) {
      cleanHost = new URL(cleanHost).hostname;
    } else {
      cleanHost = cleanHost.split(':')[0];
    }
  } catch {
    cleanHost = cleanHost.split(':')[0];
  }
  return (
    cleanHost.endsWith('.loca.lt') ||
    cleanHost.endsWith('.localtunnel.me') ||
    cleanHost.endsWith('.lhr.life') ||
    cleanHost.endsWith('.localhost.run')
  );
}

export function getBaseUrlFromRequest(reqHost?: string, reqProto?: string): string {
  if (reqHost && isTunnelHost(reqHost)) {
    const cleanHost = reqHost.trim().replace(/\/+$/, '');
    const url = `https://${cleanHost}`;
    lastPublicBaseUrl = url;
    return url;
  }

  const tunnelUrl = tunnelUrlProvider?.()?.trim().replace(/\/+$/, '') || '';
  if (!tunnelUrl && isTunnelHost(lastPublicBaseUrl)) {
    // Never reuse a disconnected/expired tunnel URL from cache
    lastPublicBaseUrl = '';
  }

  const envUrlRaw = process.env.APP_URL?.trim();
  const envUrl =
    envUrlRaw &&
    (envUrlRaw.startsWith('http://') || envUrlRaw.startsWith('https://')) &&
    envUrlRaw !== 'MY_APP_URL'
      ? envUrlRaw.replace(/\/+$/, '')
      : '';

  // Custom production domain (post-Publish) takes highest priority
  if (envUrl && !isPreviewOrLocalHost(envUrl)) {
    if (envUrl.startsWith('https://')) lastPublicBaseUrl = envUrl;
    return envUrl;
  }

  // When behind auth-gated AI Studio preview proxy or localhost, prefer the verified cookie-free tunnel domain
  if (tunnelUrl && (!reqHost || isPreviewOrLocalHost(reqHost))) {
    lastPublicBaseUrl = tunnelUrl;
    return tunnelUrl;
  }

  if (envUrl) {
    if (envUrl.startsWith('https://')) lastPublicBaseUrl = envUrl;
    return envUrl;
  }

  if (reqHost) {
    const proto = reqProto === 'https' || reqProto === 'http' ? reqProto : 'https';
    const url = `${proto}://${reqHost}`.replace(/\/+$/, '');
    if (url.startsWith('https://') && !reqHost.includes('localhost') && !reqHost.includes('127.0.0.1')) {
      lastPublicBaseUrl = url;
    }
    return url;
  }
  return lastPublicBaseUrl || 'http://localhost:3000';
}

export interface TrialSubscriptionInfo {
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

export async function generateQrDataUrl(text: string): Promise<string> {
  return QRCode.toDataURL(text, {
    margin: 1,
    width: 240,
    color: { dark: '#174A83', light: '#F4EBD8' },
  });
}

export async function generateQrPngBuffer(text: string): Promise<Buffer> {
  return QRCode.toBuffer(text, {
    type: 'png',
    margin: 2,
    width: 480,
    color: { dark: '#174A83', light: '#F4EBD8' },
  });
}

export async function getCurrentTrialInfo(baseUrl: string): Promise<TrialSubscriptionInfo> {
  const now = Date.now();
  const bucket = getTrialBucket(now);
  const validFromMs = bucket * ROTATION_MS;
  const expiresAtMs = (bucket + 1) * ROTATION_MS;
  const token = computeTrialTokenForBucket(bucket);
  const shortCode = computeTrialShortCode(token);
  const url = `${baseUrl.replace(/\/+$/, '')}/sub/trial/${token}`;

  const qrDataUrl = await generateQrDataUrl(url);

  const allNodes = Array.from(storage.nodes.values());
  const usable = allNodes.filter((n) => n.probeStatus !== 'offline');
  const verified = usable.filter(
    (n) => n.probeStatus === 'handshake_ok' || n.probeStatus === 'tunnel_ok' || n.probeStatus === 'reachable'
  );

  return {
    token,
    shortCode,
    bucket,
    validFrom: new Date(validFromMs).toISOString(),
    expiresAt: new Date(expiresAtMs).toISOString(),
    secondsRemaining: Math.max(0, Math.floor((expiresAtMs - now) / 1000)),
    rotationMinutes: 30,
    url,
    qrDataUrl,
    availableNodeCount: usable.length,
    verifiedNodeCount: verified.length,
  };
}

export function isRuWhitelistNode(node: VpnNode): boolean {
  return storage.isNodeRuWhitelist(node);
}

export interface TrialFilterOptions {
  proto?: string;
  pool?: string;
  client?: string;
  limit?: number;
  name?: string;
  country?: string;
  maxMs?: number;
  bucket?: number;
  isLive?: boolean;
}

export interface BuiltSubscriptionPayload {
  contentType: string;
  data: string;
  nodeCount: number;
  tlsOkCount: number;
  ruPoolCount: number;
  countryCode: string;
  resolvedFormat: string;
  etag: string;
  cacheHit: boolean;
  headers: Record<string, string>;
}

interface CachedSubEntry {
  poolVersion: number;
  payload: Omit<BuiltSubscriptionPayload, 'cacheHit'>;
}

const subscriptionPayloadCache = new Map<string, CachedSubEntry>();
let lastCachePoolVersion = -1;

const COUNTRY_NEIGHBORS: Record<string, string[]> = {
  RU: ['RU', 'FI', 'SE', 'DE', 'NL', 'PL', 'KZ', 'TR', 'LV', 'LT', 'EE', 'AM', 'GE'],
  BY: ['BY', 'RU', 'PL', 'LT', 'LV', 'FI', 'DE', 'NL'],
  UA: ['UA', 'PL', 'DE', 'NL', 'CZ', 'AT', 'FI', 'SE', 'FR'],
  KZ: ['KZ', 'RU', 'TR', 'DE', 'NL', 'FI', 'SE', 'SG', 'JP'],
  TR: ['TR', 'DE', 'NL', 'FR', 'AT', 'CH', 'GB', 'PL'],
  DE: ['DE', 'NL', 'CH', 'AT', 'FR', 'PL', 'GB', 'FI', 'SE', 'CZ'],
  NL: ['NL', 'DE', 'BE', 'GB', 'FR', 'CH', 'SE', 'FI'],
  FI: ['FI', 'SE', 'EE', 'LV', 'DE', 'NL', 'PL'],
  SE: ['SE', 'FI', 'NO', 'DE', 'NL', 'GB'],
  GB: ['GB', 'NL', 'DE', 'FR', 'IE', 'CH', 'US'],
  FR: ['FR', 'DE', 'NL', 'CH', 'BE', 'GB', 'ES', 'IT'],
  PL: ['PL', 'DE', 'CZ', 'AT', 'NL', 'FI', 'SE'],
  US: ['US', 'CA', 'GB', 'NL', 'DE', 'JP', 'SG'],
  CA: ['CA', 'US', 'GB', 'NL', 'DE'],
  JP: ['JP', 'SG', 'KR', 'HK', 'US', 'DE'],
  SG: ['SG', 'JP', 'HK', 'KR', 'IN', 'US'],
};

function computeCountryAffinity(node: VpnNode, targetCountry: string, isRuWl: boolean): number {
  const iso = (targetCountry || '').toUpperCase();
  if (!iso || iso === 'ALL' || iso === 'UNK') return 0;
  const nodeIso = (node.countryCode || '').toUpperCase();
  if (iso === 'RU') {
    if (nodeIso === 'RU' || isRuWl) return 4;
    const neighbors = COUNTRY_NEIGHBORS.RU;
    const idx = neighbors.indexOf(nodeIso);
    if (idx >= 0) return Math.max(1, 3 - Math.floor(idx / 4));
    return 0;
  }
  if (nodeIso === iso) return 4;
  const neighbors = COUNTRY_NEIGHBORS[iso] || [];
  const idx = neighbors.indexOf(nodeIso);
  if (idx >= 0) return Math.max(1, 3 - Math.floor(idx / 3));
  return 0;
}

export function resolveSubscriptionFormat(requestedFormat: string, userAgent: string, clientHintRaw?: string): string {
  const format = requestedFormat.toLowerCase().trim();
  if (format && format !== 'auto') {
    if (format === 'singbox') return 'sing-box';
    if (format === 'v2ray') return 'base64';
    return format;
  }

  const clientHint = String(clientHintRaw || '').toLowerCase().trim();
  if (clientHint === 'clash' || clientHint === 'clash_meta' || clientHint === 'mihomo' || clientHint === 'stash') {
    return 'clash';
  }
  if (clientHint === 'sing-box' || clientHint === 'singbox' || clientHint === 'nekobox' || clientHint === 'hiddify') {
    return clientHint === 'hiddify' ? 'base64' : 'sing-box';
  }
  if (clientHint === 'shadowrocket') return 'shadowrocket';
  if (clientHint === 'v2rayng' || clientHint === 'v2ray') return 'base64';

  const ua = userAgent.toLowerCase();
  if (ua.includes('clash') || ua.includes('mihomo') || ua.includes('stash') || ua.includes('flclash') || ua.includes('verge')) {
    return 'clash';
  }
  if (ua.includes('sing-box') || ua.includes('singbox') || ua.includes('nekobox') || ua.includes('sfa/')) {
    return 'sing-box';
  }
  if (ua.includes('shadowrocket')) return 'shadowrocket';
  if (
    ua.includes('v2ray') ||
    ua.includes('hiddify') ||
    ua.includes('streisand') ||
    ua.includes('karing') ||
    ua.includes('happ') ||
    ua.includes('v2box') ||
    ua.includes('foxray') ||
    ua.includes('npv') ||
    ua.includes('incy')
  ) {
    return 'base64';
  }
  return 'base64';
}

function selectDiverseNodes(candidates: VpnNode[], limit: number): VpnNode[] {
  const selected: VpnNode[] = [];
  const hostCount = new Map<string, number>();
  const overflow: VpnNode[] = [];

  for (const n of candidates) {
    const key = n.hostname.toLowerCase();
    const used = hostCount.get(key) || 0;
    if (used < 2) {
      hostCount.set(key, used + 1);
      selected.push(n);
      if (selected.length >= limit) return selected;
    } else {
      overflow.push(n);
    }
  }

  for (const n of overflow) {
    if (selected.length >= limit) break;
    selected.push(n);
  }
  return selected;
}

export function buildTrialSubscriptionPayload(
  requestedFormat: string,
  userAgent: string,
  options: TrialFilterOptions = {}
): BuiltSubscriptionPayload {
  const bucket = options.isLive ? 0 : (options.bucket ?? getTrialBucket());
  const resolvedFormat = resolveSubscriptionFormat(requestedFormat, userAgent, options.client);
  const rawPool = String(options.pool || 'smart_country').toLowerCase().trim();
  const poolMode = ['smart_country', 'smart_ru', 'ru', 'tls_only', 'all'].includes(rawPool)
    ? rawPool
    : 'smart_country';
  const rawCountry = String(options.country || '').trim().toUpperCase();
  const countryCode =
    /^[A-Z]{2}$/.test(rawCountry) && rawCountry !== 'XX'
      ? rawCountry
      : poolMode === 'smart_ru' || poolMode === 'ru'
      ? 'RU'
      : 'ALL';
  const policyMaxMs =
    typeof options.maxMs === 'number' && options.maxMs > 0
      ? options.maxMs
      : storage.curationPolicy.autoPruneSlow
      ? storage.curationPolicy.maxLatencyMs
      : null;
  const protoKey = String(options.proto || 'all')
    .toLowerCase()
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .sort()
    .join(',');
  const limit = Math.min(Math.max(Number(options.limit) || 30, 1), 60);
  const customName = String(options.name || '').replace(/[\r\n<>]/g, '').trim().slice(0, 48);

  // Immediately clear stale cache whenever the AI agent or scheduler mutates the pool
  if (lastCachePoolVersion !== storage.poolVersion) {
    subscriptionPayloadCache.clear();
    lastCachePoolVersion = storage.poolVersion;
  }

  const cacheKey = `${bucket}|${resolvedFormat}|${poolMode}|${countryCode}|${policyMaxMs || 0}|${protoKey}|${limit}|${customName}`;
  const cached = subscriptionPayloadCache.get(cacheKey);
  if (cached && cached.poolVersion === storage.poolVersion) {
    return { ...cached.payload, cacheHit: true };
  }

  const allowedProtos = new Set<ProtocolType>(
    protoKey
      .split(',')
      .filter((s) => s && s !== 'all') as ProtocolType[]
  );

  // Only include nodes that carry a valid raw URI/config so clients never receive empty entries
  const allNodes = Array.from(storage.nodes.values()).filter(
    (n) =>
      n.probeStatus !== 'offline' &&
      Boolean(n.rawConfig) &&
      Boolean(n.hostname) &&
      Number.isInteger(n.port) &&
      n.port >= 1 &&
      n.port <= 65535
  );
  const statusWeight = (s: VpnNode['probeStatus']) =>
    s === 'tunnel_ok' ? 4 : s === 'handshake_ok' ? 3 : s === 'reachable' ? 2 : 1;

  let filtered = allNodes.filter((n) => {
    if (allowedProtos.size > 0 && !allowedProtos.has(n.protocol)) return false;
    if (policyMaxMs !== null && n.probeStatus !== 'untested' && n.latencyMs > 0 && n.latencyMs > policyMaxMs) {
      return false;
    }
    if (poolMode === 'ru' && !isRuWhitelistNode(n)) return false;
    if (poolMode === 'tls_only' && n.probeStatus !== 'handshake_ok' && n.probeStatus !== 'tunnel_ok') {
      return false;
    }
    return true;
  });

  // Smart fallback: never emit comment-only empty subscription when active nodes exist in pool
  let fallbackApplied: string | null = null;
  if (filtered.length === 0 && allNodes.length > 0) {
    if (poolMode === 'tls_only') {
      const sameProto = allowedProtos.size > 0
        ? allNodes.filter((n) => allowedProtos.has(n.protocol))
        : allNodes;
      if (sameProto.length > 0) {
        filtered = sameProto;
        fallbackApplied = 'tls_only_to_smart_country';
      }
    }
    if (filtered.length === 0 && poolMode === 'ru') {
      const sameProto = allowedProtos.size > 0
        ? allNodes.filter((n) => allowedProtos.has(n.protocol))
        : allNodes;
      if (sameProto.length > 0) {
        filtered = sameProto;
        fallbackApplied = 'ru_to_all_active';
      }
    }
    if (filtered.length === 0) {
      filtered = allNodes;
      fallbackApplied = 'empty_filter_to_all_active';
    }
  }

  // Sort by TLS health + user country affinity + preferred AI curation countries + lowest RTT
  const prefSet = new Set((storage.curationPolicy.preferredCountries || []).map((c) => c.toUpperCase()));
  filtered.sort((a, b) => {
    const isRuA = isRuWhitelistNode(a);
    const isRuB = isRuWhitelistNode(b);
    if (poolMode === 'smart_ru' || (poolMode === 'smart_country' && countryCode === 'RU')) {
      const affA = computeCountryAffinity(a, 'RU', isRuA);
      const affB = computeCountryAffinity(b, 'RU', isRuB);
      const scoreA = statusWeight(a.probeStatus) * 3 + affA + (prefSet.has(a.countryCode) ? 1 : 0);
      const scoreB = statusWeight(b.probeStatus) * 3 + affB + (prefSet.has(b.countryCode) ? 1 : 0);
      if (scoreB !== scoreA) return scoreB - scoreA;
    } else if (poolMode === 'smart_country' && countryCode !== 'ALL') {
      const affA = computeCountryAffinity(a, countryCode, isRuA);
      const affB = computeCountryAffinity(b, countryCode, isRuB);
      const scoreA = statusWeight(a.probeStatus) * 3 + affA + (prefSet.has(a.countryCode) ? 1 : 0);
      const scoreB = statusWeight(b.probeStatus) * 3 + affB + (prefSet.has(b.countryCode) ? 1 : 0);
      if (scoreB !== scoreA) return scoreB - scoreA;
    } else {
      const diff = statusWeight(b.probeStatus) - statusWeight(a.probeStatus);
      if (diff !== 0) return diff;
    }
    const latA = a.latencyMs > 0 ? a.latencyMs : 99999;
    const latB = b.latencyMs > 0 ? b.latencyMs : 99999;
    return latA - latB;
  });

  const ranked = selectDiverseNodes(filtered, limit);
  const ruIds = new Set<string>();
  const tagById = new Map<string, string>();
  let tlsOkCount = 0;
  let ruPoolCount = 0;

  ranked.forEach((n, idx) => {
    const isRu = isRuWhitelistNode(n);
    if (isRu) {
      ruIds.add(n.id);
      ruPoolCount++;
    }
    if (n.probeStatus === 'handshake_ok' || n.probeStatus === 'tunnel_ok') {
      tlsOkCount++;
    }
    tagById.set(n.id, formatReadableNodeTag(n, isRu, idx));
  });

  const expireUnix = options.isLive
    ? Math.floor((Date.now() + 30 * 24 * 3600_000) / 1000)
    : Math.floor(((bucket + 1) * ROTATION_MS) / 1000);
  const countryLabel = countryCode !== 'ALL' ? ` · ${countryCode}` : '';
  const defaultTitle =
    poolMode === 'ru'
      ? `NEXUS РФ-WL · ${ranked.length} узлов`
      : poolMode === 'tls_only'
      ? `NEXUS TLS OK${countryLabel} · ${ranked.length} узлов`
      : `NEXUS${countryLabel || ' AUTO'} · ${ranked.length} узлов`;
  const profileTitle = customName || defaultTitle;
  const ext = resolvedFormat === 'clash' ? 'yaml' : resolvedFormat === 'sing-box' ? 'json' : 'txt';
  const headers: Record<string, string> = {
    'Profile-Title': `base64:${Buffer.from(profileTitle, 'utf8').toString('base64')}`,
    'Profile-Update-Interval': '1',
    'Subscription-Userinfo': `upload=0; download=0; total=107374182400; expire=${expireUnix}`,
    'Content-Disposition': `inline; filename="nexus-sub-${countryCode.toLowerCase()}.${ext}"`,
    'X-Nexus-Pool': poolMode,
    'X-Nexus-Country': countryCode,
    'X-Nexus-Client-Format': resolvedFormat,
    'X-Nexus-Trial-Nodes': String(ranked.length),
    'X-Nexus-Tls-Nodes': String(tlsOkCount),
    'X-Nexus-Ru-Nodes': String(ruPoolCount),
    ...(policyMaxMs ? { 'X-Nexus-Max-Ms': String(policyMaxMs) } : {}),
    ...(fallbackApplied ? { 'X-Nexus-Fallback-Applied': fallbackApplied } : {}),
  };

  if (ranked.length === 0) {
    const expiresAt = new Date((bucket + 1) * ROTATION_MS).toISOString();
    const note = `# NEXUS VPN Intelligence — Subscription\n# Valid until: ${expiresAt}\n# Filter: country=${countryCode}, pool=${poolMode}, proto=${protoKey || 'all'}\n# Status: No matching active nodes in pool yet.\n`;
    const data = resolvedFormat === 'base64' || resolvedFormat === 'shadowrocket'
      ? Buffer.from(note, 'utf8').toString('base64')
      : note;
    const etag = `"${crypto.createHash('sha1').update(data).digest('hex').slice(0, 16)}"`;
    const payload = {
      contentType: 'text/plain; charset=utf-8',
      data,
      nodeCount: 0,
      tlsOkCount: 0,
      ruPoolCount: 0,
      countryCode,
      resolvedFormat,
      etag,
      headers,
    };
    return { ...payload, cacheHit: false };
  }

  const output = formatSubscriptionOutput(ranked, resolvedFormat, profileTitle, { ruIds, tagById });
  const etag = `"${crypto.createHash('sha1').update(output.data).digest('hex').slice(0, 16)}"`;

  const payload = {
    contentType: output.contentType,
    data: output.data,
    nodeCount: ranked.length,
    tlsOkCount,
    ruPoolCount,
    countryCode,
    resolvedFormat: output.resolvedFormat,
    etag,
    headers,
  };

  if (subscriptionPayloadCache.size > 150) {
    const firstKey = subscriptionPayloadCache.keys().next().value;
    if (firstKey) subscriptionPayloadCache.delete(firstKey);
  }
  subscriptionPayloadCache.set(cacheKey, { poolVersion: storage.poolVersion, payload });

  return { ...payload, cacheHit: false };
}

export async function buildTrialPreviewResponse(
  baseUrl: string,
  userAgent: string,
  options: TrialFilterOptions & { format?: string }
): Promise<TrialPreviewResponse> {
  const trial = await getCurrentTrialInfo(baseUrl);
  const qs = new URLSearchParams();
  if (options.format && options.format !== 'auto') qs.set('format', options.format);
  if (options.pool && options.pool !== 'smart_country') qs.set('pool', options.pool);
  if (options.country && options.country !== 'ALL' && options.country !== 'AUTO') {
    qs.set('country', options.country.toUpperCase());
  }
  if (options.proto && options.proto !== 'all') qs.set('proto', options.proto);
  if (options.client && options.client !== 'auto') qs.set('client', options.client);
  if (options.limit && options.limit !== 30) qs.set('limit', String(options.limit));
  if (typeof options.maxMs === 'number' && options.maxMs > 0) qs.set('maxMs', String(options.maxMs));
  if (options.name) qs.set('name', options.name);

  const liveBase = `${baseUrl.replace(/\/+$/, '')}/sub/live`;
  const targetBase = options.isLive ? liveBase : trial.url;
  const fullUrl = qs.toString() ? `${targetBase}?${qs.toString()}` : targetBase;
  const built = buildTrialSubscriptionPayload(options.format || 'auto', userAgent, {
    ...options,
    bucket: options.isLive ? 0 : trial.bucket,
  });

  const previewText =
    built.resolvedFormat === 'base64' || built.resolvedFormat === 'shadowrocket'
      ? Buffer.from(built.data, 'base64').toString('utf8')
      : built.data;

  const sampleLines = previewText
    .split(/[\r\n]+/)
    .map((l) => l.trimEnd())
    .filter(Boolean)
    .slice(0, 6);

  return {
    url: fullUrl,
    resolvedFormat: built.resolvedFormat,
    contentType: built.contentType,
    nodeCount: built.nodeCount,
    tlsOkCount: built.tlsOkCount,
    ruPoolCount: built.ruPoolCount,
    countryCode: built.countryCode,
    etag: built.etag,
    cacheHit: built.cacheHit,
    rotationState: 'active',
    headersPreview: built.headers,
    sampleLines,
  };
}

