import crypto from 'crypto';
import QRCode from 'qrcode';
import { RUSSIA_WHITELIST_SOURCES } from '../data/realSourcesCatalog.js';
import { formatSubscriptionOutput } from './exporters.js';
import { storage } from './storage.js';
import type { ProtocolType, VpnNode } from '../types/index.js';

const ROTATION_MS = 30 * 60 * 1000; // 30 minutes
const EPHEMERAL_FALLBACK_SECRET = crypto.randomBytes(32).toString('hex');
const RU_SOURCE_IDS = new Set(RUSSIA_WHITELIST_SOURCES.map((s) => s.id));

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

export function isValidTrialToken(candidate: string): boolean {
  if (!/^[a-zA-Z0-9_\-]{20,64}$/.test(candidate)) {
    return false;
  }
  const currentBucket = getTrialBucket();
  const expected = computeTrialTokenForBucket(currentBucket);
  const candBuf = Buffer.from(candidate);
  const expBuf = Buffer.from(expected);
  if (candBuf.length !== expBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(candBuf, expBuf);
}

export function getBaseUrlFromRequest(reqHost?: string, reqProto?: string): string {
  const envUrl = process.env.APP_URL?.trim();
  if (envUrl && (envUrl.startsWith('http://') || envUrl.startsWith('https://')) && envUrl !== 'MY_APP_URL') {
    return envUrl.replace(/\/+$/, '');
  }
  if (reqHost) {
    const proto = reqProto === 'https' || reqProto === 'http' ? reqProto : 'https';
    return `${proto}://${reqHost}`;
  }
  return 'http://localhost:3000';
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
  const verified = usable.filter((n) => n.probeStatus === 'handshake_ok' || n.probeStatus === 'tunnel_ok' || n.probeStatus === 'reachable');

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
  if (RU_SOURCE_IDS.has(node.sourceId)) return true;
  return (node.sourceIds || []).some((sid) => RU_SOURCE_IDS.has(sid));
}

export interface TrialFilterOptions {
  proto?: string;
  pool?: string;
  client?: string;
  limit?: number;
}

export function buildTrialSubscriptionPayload(
  requestedFormat: string,
  userAgent: string,
  options: TrialFilterOptions = {}
): {
  contentType: string;
  data: string;
  nodeCount: number;
} {
  const allowedProtos = new Set<ProtocolType>(
    String(options.proto || '')
      .toLowerCase()
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s && s !== 'all') as ProtocolType[]
  );
  const poolMode = String(options.pool || 'all').toLowerCase();
  const limit = Math.min(Math.max(Number(options.limit) || 25, 1), 60);

  const allNodes = Array.from(storage.nodes.values());
  // Prioritize verified/reachable nodes; exclude offline
  const ranked: VpnNode[] = allNodes
    .filter((n) => {
      if (n.probeStatus === 'offline') return false;
      if (allowedProtos.size > 0 && !allowedProtos.has(n.protocol)) return false;
      if (poolMode === 'ru' && !isRuWhitelistNode(n)) return false;
      return true;
    })
    .sort((a, b) => {
      const rank = (s: VpnNode['probeStatus']) =>
        s === 'tunnel_ok' ? 4 : s === 'handshake_ok' ? 3 : s === 'reachable' ? 2 : 1;
      const diff = rank(b.probeStatus) - rank(a.probeStatus);
      if (diff !== 0) return diff;
      const latA = a.latencyMs > 0 ? a.latencyMs : 99999;
      const latB = b.latencyMs > 0 ? b.latencyMs : 99999;
      return latA - latB;
    })
    .slice(0, limit);

  let format = requestedFormat.toLowerCase().trim();
  const clientHint = String(options.client || '').toLowerCase().trim();
  if (!format || format === 'auto') {
    if (clientHint === 'clash' || clientHint === 'clash_meta') format = 'clash';
    else if (clientHint === 'sing-box' || clientHint === 'singbox') format = 'sing-box';
    else if (clientHint === 'shadowrocket') format = 'shadowrocket';
    else if (clientHint === 'v2rayng' || clientHint === 'hiddify') format = 'base64';
    else {
      const ua = userAgent.toLowerCase();
      if (ua.includes('clash') || ua.includes('mihomo')) format = 'clash';
      else if (ua.includes('sing-box') || ua.includes('singbox')) format = 'sing-box';
      else if (ua.includes('shadowrocket')) format = 'shadowrocket';
      else format = 'base64';
    }
  }

  if (ranked.length === 0) {
    const expiresAt = new Date((getTrialBucket() + 1) * ROTATION_MS).toISOString();
    const filterNote =
      allowedProtos.size > 0 || poolMode === 'ru'
        ? `# Active filter: pool=${poolMode}, proto=${Array.from(allowedProtos).join(',') || 'all'}\n`
        : '';
    const note = `# NEXUS VPN Intelligence — Trial Subscription\n# Valid until: ${expiresAt}\n${filterNote}# Status: No matching active nodes in pool yet.\n`;
    return {
      contentType: 'text/plain; charset=utf-8',
      data: format === 'base64' ? Buffer.from(note, 'utf8').toString('base64') : note,
      nodeCount: 0,
    };
  }

  const subTitle = poolMode === 'ru' ? 'NEXUS Trial RU/WL (30m)' : 'NEXUS Trial (30m)';
  const output = formatSubscriptionOutput(ranked, format, subTitle);
  return {
    contentType: output.contentType,
    data: output.data,
    nodeCount: ranked.length,
  };
}
