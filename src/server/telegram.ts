import crypto from 'crypto';
import {
  ALL_REAL_SOURCES,
  GLOBAL_GITHUB_SOURCES,
  RUSSIA_WHITELIST_SOURCES,
} from '../data/realSourcesCatalog.ts';
import { probeNode, updateNodeWithProbe } from './probers.ts';
import { realtimeHub } from './realtime.ts';
import { storage } from './storage.ts';
import { generateQrPngBuffer, getCurrentTrialInfo } from './trial.ts';
import type { VpnNode } from '../types/index.ts';

export interface TelegramUser {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
  photo_url?: string;
  auth_date: number;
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

type AskGeminiFn = (prompt: string, context?: Record<string, unknown>) => Promise<string>;
type CollectSourceFn = (source: { id: string; name: string; url: string }, maxBytes?: number) => Promise<{
  run: { importedCount: number; duplicateCount: number; quarantinedCount: number; status: string; errorMessage?: string; timestamp: string };
}>;
type AgentTurnFn = (params: {
  chatId: string | number;
  userMessage: string;
  userName: string;
  previousInteractionId?: string;
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
  baseUrl: string;
  onProgress?: (stageText: string, percent: number) => Promise<void> | void;
  onCreateLinkCode?: () => string;
  onSendQrPhoto?: (opts: { format: string; pool: string; proto: string }) => Promise<void>;
  getSchedulerStatus?: () => Record<string, unknown>;
}) => Promise<{
  reply: string;
  interactionId?: string;
  usedTools: string[];
  trialAction?: { format: string; pool: string; proto: string; url: string; shortCode: string };
  probedCount?: number;
  collectedCount?: number;
  recommendedCount?: number;
  linkCode?: string;
}>;
type RecommendNodesFn = () => Promise<{
  summary: string;
  caveat?: string;
  recommendations: Array<{ nodeId: string; reason: string; node: any }>;
}>;

const EPHEMERAL_SESSION_SECRET = crypto.randomBytes(32).toString('hex');

function getBotToken(): string {
  let raw = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  // Strip accidental surrounding quotes
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
    raw = raw.slice(1, -1).trim();
  }
  // Strip accidental leading "bot" prefix (from URLs like /bot123:ABC/getMe)
  if (/^bot\d+:/i.test(raw)) {
    raw = raw.slice(3).trim();
  }
  return raw;
}

function getTokenFormatHint(): string | null {
  const raw = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  if (!raw) return 'Переменная TELEGRAM_BOT_TOKEN не задана в Settings > Secrets.';
  const cleaned = getBotToken();
  if (/\s/.test(cleaned)) {
    return 'В TELEGRAM_BOT_TOKEN обнаружены лишние пробелы или перенос строки.';
  }
  if (!/^\d{6,14}:[A-Za-z0-9_-]{30,50}$/.test(cleaned)) {
    return 'Неверный формат TELEGRAM_BOT_TOKEN. Ожидается вид 123456789:AA... (без префикса "bot" и кавычек).';
  }
  return null;
}

export function getBotUsername(): string {
  return (process.env.TELEGRAM_BOT_USERNAME || '').trim().replace(/^@/, '');
}

function getSessionSecret(): string {
  const token = getBotToken();
  if (token) {
    return crypto.createHash('sha256').update(`nexus-tg-session:${token}`).digest('hex');
  }
  return process.env.TRIAL_TOKEN_SECRET?.trim() || EPHEMERAL_SESSION_SECRET;
}

export function isTelegramConfigured(): boolean {
  return Boolean(getBotToken());
}

// ==========================================
// BOT API CLIENT
// ==========================================
export async function callTelegramApi<T = any>(
  method: string,
  payload: Record<string, unknown> = {},
  timeoutMs: number = 10_000
): Promise<{ ok: boolean; result?: T; description?: string; error_code?: number }> {
  const token = getBotToken();
  if (!token) {
    throw new Error('TELEGRAM_BOT_TOKEN не настроен в Settings > Secrets.');
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });
    return (await res.json()) as { ok: boolean; result?: T; description?: string; error_code?: number };
  } finally {
    clearTimeout(timer);
  }
}

export async function sendTelegramMessage(
  chatId: number | string,
  text: string,
  extra: Record<string, unknown> = {}
) {
  return callTelegramApi('sendMessage', {
    chat_id: chatId,
    text: text.slice(0, 4000),
    disable_web_page_preview: true,
    ...extra,
  });
}

export async function sendTelegramPhoto(
  chatId: number | string,
  pngBuffer: Buffer,
  caption: string,
  replyMarkup?: Record<string, unknown>
) {
  const token = getBotToken();
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN не настроен в Settings > Secrets.');

  const form = new FormData();
  form.append('chat_id', String(chatId));
  form.append('photo', new Blob([new Uint8Array(pngBuffer)], { type: 'image/png' }), 'nexus-trial-qr.png');
  form.append('caption', caption.slice(0, 1000));
  if (replyMarkup) {
    form.append('reply_markup', JSON.stringify(replyMarkup));
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, {
      method: 'POST',
      body: form,
      signal: controller.signal,
    });
    return (await res.json()) as { ok: boolean; description?: string };
  } finally {
    clearTimeout(timer);
  }
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function buildProgressBar(percent: number): string {
  const clamped = Math.max(0, Math.min(100, Math.round(percent)));
  const filled = Math.round(clamped / 10);
  const empty = 10 - filled;
  return `[${'█'.repeat(filled)}${'░'.repeat(empty)}] ${clamped}%`;
}

async function editOrSend(
  chatId: number | string,
  messageId: number | undefined,
  text: string,
  replyMarkup?: Record<string, unknown>,
  parseMode?: 'HTML'
): Promise<{ ok: boolean; result?: any; description?: string }> {
  const safeText = text.slice(0, 4000);
  if (messageId) {
    const res = await callTelegramApi('editMessageText', {
      chat_id: chatId,
      message_id: messageId,
      text: safeText,
      disable_web_page_preview: true,
      ...(parseMode ? { parse_mode: parseMode } : {}),
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
    if (res.ok || (res.description && res.description.includes('message is not modified'))) {
      return res;
    }
    if (parseMode && res.description && res.description.toLowerCase().includes('parse')) {
      return callTelegramApi('editMessageText', {
        chat_id: chatId,
        message_id: messageId,
        text: safeText.replace(/<[^>]+>/g, ''),
        disable_web_page_preview: true,
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      });
    }
  }
  const sent = await sendTelegramMessage(chatId, safeText, {
    ...(parseMode ? { parse_mode: parseMode } : {}),
    ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
  });
  if (!sent.ok && parseMode && sent.description && sent.description.toLowerCase().includes('parse')) {
    return sendTelegramMessage(chatId, safeText.replace(/<[^>]+>/g, ''), {
      ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
    });
  }
  return sent;
}

// ==========================================
// HMAC-SHA256 AUTH VERIFICATION
// ==========================================
export function verifyTelegramLoginPayload(data: Record<string, unknown>): TelegramUser {
  const token = getBotToken();
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN is not configured on the server.');

  const hash = String(data.hash || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid Telegram auth signature format.');

  const authDate = Number(data.auth_date);
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(authDate) || authDate <= 0 || nowSec - authDate > 86_400 || authDate > nowSec + 300) {
    throw new Error('Telegram authorization data has expired or has an invalid timestamp.');
  }

  const id = Number(data.id);
  const firstName = String(data.first_name || '').trim().slice(0, 128);
  if (!Number.isInteger(id) || id <= 0 || !firstName) {
    throw new Error('Missing required Telegram user fields.');
  }

  const pairs: string[] = [];
  for (const [key, val] of Object.entries(data)) {
    if (key === 'hash' || val === undefined || val === null || val === '') continue;
    pairs.push(`${key}=${String(val)}`);
  }
  pairs.sort();
  const secretKey = crypto.createHash('sha256').update(token).digest();
  const expectedHash = crypto.createHmac('sha256', secretKey).update(pairs.join('\n')).digest('hex');

  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(expectedHash, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new Error('Telegram signature verification failed.');
  }

  return {
    id,
    first_name: firstName,
    ...(data.last_name ? { last_name: String(data.last_name).slice(0, 128) } : {}),
    ...(data.username ? { username: String(data.username).slice(0, 64) } : {}),
    ...(typeof data.photo_url === 'string' && data.photo_url.startsWith('https://')
      ? { photo_url: data.photo_url.slice(0, 512) }
      : {}),
    auth_date: authDate,
  };
}

export function verifyTelegramWebAppInitData(initData: string): TelegramUser {
  const token = getBotToken();
  if (!token) throw new Error('TELEGRAM_BOT_TOKEN is not configured on the server.');

  const params = new URLSearchParams(initData);
  const hash = (params.get('hash') || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid WebApp initData signature format.');
  params.delete('hash');

  const dataCheckString = Array.from(params.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${v}`)
    .join('\n');

  const secretKey = crypto.createHmac('sha256', 'WebAppData').update(token).digest();
  const expectedHash = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex');

  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(expectedHash, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new Error('Telegram WebApp signature verification failed.');
  }

  const authDate = Number(params.get('auth_date'));
  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isFinite(authDate) || nowSec - authDate > 86_400) {
    throw new Error('Telegram WebApp initData expired.');
  }

  const userRaw = params.get('user');
  if (!userRaw) throw new Error('Missing user payload in initData.');
  const userObj = JSON.parse(userRaw) as Record<string, any>;
  if (!Number.isInteger(Number(userObj.id)) || !userObj.first_name) {
    throw new Error('Invalid user object in initData.');
  }

  return {
    id: Number(userObj.id),
    first_name: String(userObj.first_name).slice(0, 128),
    ...(userObj.last_name ? { last_name: String(userObj.last_name).slice(0, 128) } : {}),
    ...(userObj.username ? { username: String(userObj.username).slice(0, 64) } : {}),
    ...(typeof userObj.photo_url === 'string' && userObj.photo_url.startsWith('https://')
      ? { photo_url: userObj.photo_url.slice(0, 512) }
      : {}),
    auth_date: authDate,
  };
}

export function issueTelegramSessionToken(user: TelegramUser): string {
  const payload = {
    sub: `tg_${user.id}`,
    tgId: user.id,
    firstName: user.first_name,
    lastName: user.last_name || '',
    username: user.username || '',
    photoUrl: user.photo_url || '',
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 7 * 86_400,
  };
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSessionSecret()).update(`tg.${body}`).digest('base64url');
  return `tg.${body}.${sig}`;
}

export function verifyTelegramSessionToken(token: string) {
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== 'tg') throw new Error('Malformed Telegram session token.');
  const [, body, sig] = parts;
  const expected = crypto.createHmac('sha256', getSessionSecret()).update(`tg.${body}`).digest('base64url');
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new Error('Invalid Telegram session signature.');
  }
  const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Record<string, any>;
  if (!payload.exp || Number(payload.exp) <= Math.floor(Date.now() / 1000)) {
    throw new Error('Telegram session expired.');
  }
  const firstName = String(payload.firstName || 'Telegram');
  const lastName = String(payload.lastName || '').trim();
  return {
    uid: String(payload.sub),
    tgId: Number(payload.tgId),
    displayName: lastName ? `${firstName} ${lastName}` : firstName,
    username: String(payload.username || ''),
    photoUrl: String(payload.photoUrl || ''),
  };
}

// ==========================================
// ONE-TIME BOT LINK/LOGIN CODES
// ==========================================
const linkCodes = new Map<string, { code: string; tgUser: TelegramUser; expiresAt: number }>();

export function createTelegramLinkCode(tgUser: TelegramUser): string {
  const now = Date.now();
  for (const [k, v] of linkCodes.entries()) {
    if (v.expiresAt < now) linkCodes.delete(k);
  }
  const code = String(crypto.randomInt(100000, 999999));
  linkCodes.set(code, { code, tgUser, expiresAt: now + 10 * 60_000 });
  return code;
}

export function redeemTelegramLinkCode(code: string): { user: TelegramUser; sessionToken: string } | null {
  const clean = code.trim();
  const entry = linkCodes.get(clean);
  if (!entry || entry.expiresAt < Date.now()) {
    if (entry) linkCodes.delete(clean);
    return null;
  }
  linkCodes.delete(clean);
  return { user: entry.tgUser, sessionToken: issueTelegramSessionToken(entry.tgUser) };
}

// ==========================================
// DEEP-LINK BOT LOGIN (/start login_<nonce>)
// ==========================================
interface PendingBotLogin {
  nonce: string;
  status: 'pending' | 'approved' | 'rejected';
  expiresAt: number;
  initiatorTgId?: number;
  tgUser?: TelegramUser;
  sessionToken?: string;
}

const pendingBotLogins = new Map<string, PendingBotLogin>();
const LOGIN_NONCE_RE = /^[A-Za-z0-9_-]{8,32}$/;

function cleanupExpiredBotLogins() {
  const now = Date.now();
  for (const [k, v] of pendingBotLogins.entries()) {
    if (v.expiresAt < now) pendingBotLogins.delete(k);
  }
}

export function createPendingBotLogin(): {
  nonce: string;
  expiresAt: number;
  deepLink: string | null;
  botUsername: string | null;
} {
  cleanupExpiredBotLogins();
  const nonce = crypto.randomBytes(12).toString('base64url');
  const expiresAt = Date.now() + 5 * 60_000;
  pendingBotLogins.set(nonce, { nonce, status: 'pending', expiresAt });
  const botUsername = botManager.getStatus().botUsername || getBotUsername() || null;
  return {
    nonce,
    expiresAt,
    deepLink: botUsername ? `https://t.me/${botUsername}?start=login_${nonce}` : null,
    botUsername,
  };
}

function bindPendingBotLoginUser(nonce: string, tgUserId: number): PendingBotLogin | null {
  cleanupExpiredBotLogins();
  if (!LOGIN_NONCE_RE.test(nonce)) return null;
  const entry = pendingBotLogins.get(nonce);
  if (!entry || entry.expiresAt < Date.now()) return null;
  if (entry.initiatorTgId && entry.initiatorTgId !== tgUserId) return null;
  entry.initiatorTgId = tgUserId;
  return entry;
}

export function approvePendingBotLogin(nonce: string, tgUser: TelegramUser): boolean {
  cleanupExpiredBotLogins();
  if (!LOGIN_NONCE_RE.test(nonce)) return false;
  const entry = pendingBotLogins.get(nonce);
  if (!entry || entry.status !== 'pending' || entry.expiresAt < Date.now()) return false;
  if (entry.initiatorTgId && entry.initiatorTgId !== tgUser.id) return false;
  entry.status = 'approved';
  entry.tgUser = tgUser;
  entry.sessionToken = issueTelegramSessionToken(tgUser);
  return true;
}

export function rejectPendingBotLogin(nonce: string, tgUserId: number): boolean {
  cleanupExpiredBotLogins();
  if (!LOGIN_NONCE_RE.test(nonce)) return false;
  const entry = pendingBotLogins.get(nonce);
  if (!entry || entry.status !== 'pending' || entry.expiresAt < Date.now()) return false;
  if (entry.initiatorTgId && entry.initiatorTgId !== tgUserId) return false;
  entry.status = 'rejected';
  return true;
}

export function checkPendingBotLogin(nonce: string):
  | { status: 'pending'; expiresAt: number }
  | { status: 'approved'; user: TelegramUser; sessionToken: string }
  | { status: 'rejected' }
  | { status: 'expired' } {
  cleanupExpiredBotLogins();
  if (!LOGIN_NONCE_RE.test(nonce)) return { status: 'expired' };
  const entry = pendingBotLogins.get(nonce);
  if (!entry || entry.expiresAt < Date.now()) {
    if (entry) pendingBotLogins.delete(nonce);
    return { status: 'expired' };
  }
  if (entry.status === 'approved' && entry.tgUser && entry.sessionToken) {
    // One-time delivery prevents replay
    pendingBotLogins.delete(nonce);
    return { status: 'approved', user: entry.tgUser, sessionToken: entry.sessionToken };
  }
  if (entry.status === 'rejected') {
    pendingBotLogins.delete(nonce);
    return { status: 'rejected' };
  }
  return { status: 'pending', expiresAt: entry.expiresAt };
}

// Per-chat country selection (in-memory)
const COUNTRY_CHOICES: Array<{ code: string; label: string }> = [
  { code: 'RU', label: '🇷🇺 RU' },
  { code: 'DE', label: '🇩🇪 DE' },
  { code: 'NL', label: '🇳🇱 NL' },
  { code: 'FI', label: '🇫🇮 FI' },
  { code: 'KZ', label: '🇰🇿 KZ' },
  { code: 'TR', label: '🇹🇷 TR' },
  { code: 'US', label: '🇺🇸 US' },
  { code: 'GB', label: '🇬🇧 GB' },
  { code: 'FR', label: '🇫🇷 FR' },
  { code: 'PL', label: '🇵🇱 PL' },
  { code: 'UA', label: '🇺🇦 UA' },
  { code: 'JP', label: '🇯🇵 JP' },
  { code: 'SG', label: '🇸🇬 SG' },
  { code: 'ALL', label: '🌍 ALL' },
];
const ALLOWED_COUNTRY_CODES = new Set(COUNTRY_CHOICES.map((c) => c.code));
const userCountries = new Map<string, string>();

function getChatCountry(chatKey: string): string {
  return userCountries.get(chatKey) || 'ALL';
}

// ==========================================
// KEYBOARDS & BOT COMMANDS
// ==========================================
export const BOT_COMMANDS = [
  { command: 'start', description: 'Главное меню и статус пула' },
  { command: 'live', description: 'Постоянная подписка /sub/live (под страну)' },
  { command: 'trial', description: 'Пробная подписка (смена каждые 30 мин)' },
  { command: 'country', description: 'Выбрать страну для автоподбора серверов' },
  { command: 'nodes', description: 'Серверы, пинги и ИИ-подбор' },
  { command: 'prune', description: 'Удалить нерабочие (offline) узлы из пула' },
  { command: 'sources', description: 'Каталог 66 источников GitHub (РФ + Global)' },
  { command: 'ping', description: 'Запустить быструю TCP/TLS проверку узлов' },
  { command: 'ask', description: 'Свободный диалог с ИИ-агентом Gemini' },
  { command: 'status', description: 'Статус платформы, планировщика и polling' },
  { command: 'link', description: 'Одноразовый код входа на сайт (10 мин)' },
  { command: 'reset', description: 'Сбросить контекст диалога с ИИ' },
  { command: 'help', description: 'Справка по командам и возможностям' },
];

function mainMenuKeyboard(siteUrl?: string, countryCode: string = 'ALL') {
  const bottomWebRow: Array<Record<string, unknown>> =
    siteUrl && siteUrl.startsWith('https://')
      ? [{ text: '📱 Открыть NEXUS Mini App', web_app: { url: siteUrl } }]
      : [];
  const countryBadge = countryCode && countryCode !== 'ALL' ? countryCode : 'ALL';

  return {
    inline_keyboard: [
      [{ text: '⚡ Постоянная /sub/live (сразу в клиент)', callback_data: 'live:auto:smart_ru:all' }],
      [{ text: '🔑 Пробная подписка (30 мин · РФ+TLS)', callback_data: 'tr:auto:smart_ru:all' }],
      [
        { text: `🌍 Страна: ${countryBadge}`, callback_data: 'country:menu' },
        { text: '🧹 Чистка пула', callback_data: 'nodes:prune' },
      ],
      [
        { text: '🌐 Серверы и пинги', callback_data: 'nodes:menu' },
        { text: '📚 Источники (66)', callback_data: 'sources:menu' },
      ],
      [
        { text: '🤖 ИИ-агент (чат и задачи)', callback_data: 'ai:prompt' },
        { text: '📊 Статус системы', callback_data: 'status:view' },
      ],
      [
        { text: '🔗 Код входа на сайт', callback_data: 'auth:link' },
        { text: '❓ Помощь', callback_data: 'help:view' },
      ],
      ...(bottomWebRow.length ? [bottomWebRow] : []),
    ],
  };
}

function countryMenuKeyboard(selected: string) {
  const rows: Array<Array<Record<string, unknown>>> = [];
  for (let i = 0; i < COUNTRY_CHOICES.length; i += 3) {
    rows.push(
      COUNTRY_CHOICES.slice(i, i + 3).map((c) => ({
        text: selected === c.code ? `✓ ${c.label}` : c.label,
        callback_data: `country:set:${c.code}`,
      }))
    );
  }
  rows.push([{ text: '⚡ Открыть /sub/live', callback_data: 'live:auto:smart_ru:all' }]);
  rows.push([{ text: '⬅️ Главное меню', callback_data: 'menu:main' }]);
  return { inline_keyboard: rows };
}

function liveKeyboard(currentFormat: string, pool: string = 'smart_ru', proto: string = 'all', country: string = 'ALL', siteUrl?: string) {
  const fmtBtn = (fmt: string, label: string) => ({
    text: currentFormat === fmt ? `✓ ${label}` : label,
    callback_data: `live:${fmt}:${pool}:${proto}`,
  });
  const poolBtn = (p: string, label: string) => ({
    text: pool === p ? `✓ ${label}` : label,
    callback_data: `live:${currentFormat}:${p}:${proto}`,
  });
  const protoBtn = (pr: string, label: string) => ({
    text: proto === pr ? `✓ ${label}` : label,
    callback_data: `live:${currentFormat}:${pool}:${pr}`,
  });
  const webRow =
    siteUrl && siteUrl.startsWith('https://')
      ? [[{ text: '📱 Настроить в Mini App', web_app: { url: siteUrl } }]]
      : [];

  return {
    inline_keyboard: [
      [fmtBtn('auto', 'Auto'), fmtBtn('base64', 'Base64'), fmtBtn('raw', 'Raw'), fmtBtn('clash', 'Clash'), fmtBtn('sing-box', 'sing-box')],
      [poolBtn('smart_ru', '⭐ РФ+TLS'), poolBtn('ru', '🛡 Только РФ'), poolBtn('tls_only', '🔒 TLS OK'), poolBtn('all', 'Все')],
      [protoBtn('all', 'Любой'), protoBtn('vless', 'VLESS'), protoBtn('trojan', 'Trojan'), protoBtn('hysteria2', 'Hy2')],
      [
        { text: '📷 QR /sub/live', callback_data: `liveqr:${currentFormat}:${pool}:${proto}` },
        { text: `🌍 Страна: ${country || 'ALL'}`, callback_data: 'country:menu' },
      ],
      ...webRow,
      [{ text: '⬅️ Главное меню', callback_data: 'menu:main' }],
    ],
  };
}

function trialKeyboard(currentFormat: string, pool: string = 'smart_ru', proto: string = 'all', siteUrl?: string) {
  const fmtBtn = (fmt: string, label: string) => ({
    text: currentFormat === fmt ? `✓ ${label}` : label,
    callback_data: `tr:${fmt}:${pool}:${proto}`,
  });
  const poolBtn = (p: string, label: string) => ({
    text: pool === p ? `✓ ${label}` : label,
    callback_data: `tr:${currentFormat}:${p}:${proto}`,
  });
  const protoBtn = (pr: string, label: string) => ({
    text: proto === pr ? `✓ ${label}` : label,
    callback_data: `tr:${currentFormat}:${pool}:${pr}`,
  });
  const webRow =
    siteUrl && siteUrl.startsWith('https://')
      ? [[{ text: '📱 Настроить в Mini App', web_app: { url: siteUrl } }]]
      : [];

  return {
    inline_keyboard: [
      [fmtBtn('auto', 'Auto'), fmtBtn('base64', 'Base64'), fmtBtn('raw', 'Raw'), fmtBtn('clash', 'Clash'), fmtBtn('sing-box', 'sing-box')],
      [poolBtn('smart_ru', '⭐ РФ+TLS'), poolBtn('ru', '🛡 Только РФ'), poolBtn('tls_only', '🔒 TLS OK'), poolBtn('all', 'Все')],
      [protoBtn('all', 'Любой'), protoBtn('vless', 'VLESS'), protoBtn('trojan', 'Trojan'), protoBtn('hysteria2', 'Hy2')],
      [
        { text: '📷 Отправить QR-код', callback_data: `trqr:${currentFormat}:${pool}:${proto}` },
        { text: '🔄 Таймер', callback_data: `tr:${currentFormat}:${pool}:${proto}` },
      ],
      ...webRow,
      [{ text: '⬅️ Главное меню', callback_data: 'menu:main' }],
    ],
  };
}

function nodesMenuKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: '📋 Все узлы (топ-10)', callback_data: 'nodes:all' },
        { text: '🟢 Проверенные (TLS/TCP)', callback_data: 'nodes:verified' },
      ],
      [
        { text: '🛡 РФ / Белые списки', callback_data: 'nodes:ru' },
        { text: '⚡ Проверить 5 узлов', callback_data: 'nodes:probe' },
      ],
      [
        { text: '🧹 Удалить offline', callback_data: 'nodes:prune' },
        { text: '🧠 ИИ-подбор (Gemini)', callback_data: 'nodes:recommend' },
      ],
      [{ text: '⬅️ Главное меню', callback_data: 'menu:main' }],
    ],
  };
}

function sourcesMenuKeyboard() {
  return {
    inline_keyboard: [
      [
        { text: `🇷🇺 РФ / Белые списки (${RUSSIA_WHITELIST_SOURCES.length})`, callback_data: 'sources:ru' },
        { text: `🌍 Global (${GLOBAL_GITHUB_SOURCES.length})`, callback_data: 'sources:global' },
      ],
      [{ text: '🔄 Собрать 4 свежих RU-фида сейчас', callback_data: 'sources:collect_ru' }],
      [{ text: '⬅️ Главное меню', callback_data: 'menu:main' }],
    ],
  };
}

function aiPromptKeyboard() {
  return {
    inline_keyboard: [
      [{ text: '📌 Дай подписку под РФ и QR-код', callback_data: 'ai:q:trial_ru' }],
      [{ text: '📌 Проверь 5 узлов и выбери лучший', callback_data: 'ai:q:probe_best' }],
      [{ text: '📌 Что сейчас происходит в системе?', callback_data: 'ai:q:status' }],
      [
        { text: '🧹 Сбросить диалог', callback_data: 'ai:reset' },
        { text: '⬅️ Меню', callback_data: 'menu:main' },
      ],
    ],
  };
}

function backToMenuKeyboard(extraRow?: Array<Record<string, unknown>>) {
  return {
    inline_keyboard: [
      ...(extraRow ? [extraRow] : []),
      [{ text: '⬅️ Главное меню', callback_data: 'menu:main' }],
    ],
  };
}

interface ChatAiSession {
  previousInteractionId?: string;
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
  updatedAt: number;
  busy?: boolean;
}

// Per-chat conversational state & memory (30 min TTL)
const chatSessions = new Map<string, ChatAiSession>();

function getOrCreateSession(chatKey: string): ChatAiSession {
  const now = Date.now();
  for (const [k, v] of chatSessions.entries()) {
    if (now - v.updatedAt > 30 * 60_000 && !v.busy) chatSessions.delete(k);
  }
  const existing = chatSessions.get(chatKey);
  if (existing && now - existing.updatedAt <= 30 * 60_000) {
    existing.updatedAt = now;
    return existing;
  }
  const fresh: ChatAiSession = { history: [], updatedAt: now };
  chatSessions.set(chatKey, fresh);
  return fresh;
}

function formatNodesList(nodes: VpnNode[], heading: string): string {
  if (nodes.length === 0) {
    return `${escapeHtml(heading)}\n\nПодходящих узлов в пуле пока нет. Откройте «Источники (66)» и нажмите «Собрать 4 свежих RU-фида».`;
  }
  const lines = nodes.map((n, i) => {
    const ping = n.latencyMs > 0 ? `${n.latencyMs}ms` : '—';
    const icon =
      n.probeStatus === 'handshake_ok' || n.probeStatus === 'tunnel_ok'
        ? '🟢'
        : n.probeStatus === 'reachable'
        ? '🟡'
        : n.probeStatus === 'offline'
        ? '🔴'
        : '⚪';
    return `${i + 1}. ${icon} <b>[${escapeHtml(n.protocol.toUpperCase())}]</b> <code>${escapeHtml(n.hostname)}:${n.port}</code> · ${escapeHtml(n.countryCode)} · ${escapeHtml(ping)}`;
  });
  return `<b>${escapeHtml(heading)}</b>\n\n${lines.join('\n')}\n\n🟢 TLS OK · 🟡 TCP OK · ⚪ Не проверен · 🔴 Offline`;
}

// ==========================================
// PUBLIC STATUS HELPER
// ==========================================
export function getTelegramPublicStatus(baseUrl: string) {
  const configured = isTelegramConfigured();
  const polling = botManager.getStatus();
  const botUsername = polling.botUsername || getBotUsername() || null;
  return {
    mode: 'polling' as const,
    configured,
    botUsername,
    botUrl: botUsername ? `https://t.me/${botUsername}` : null,
    authEnabled: configured && Boolean(botUsername),
    deepLinkAuthEnabled: configured && Boolean(botUsername),
    menuButtonSynced: botManager.isMenuButtonSynced(),
    polling,
    siteUrl: baseUrl.replace(/\/+$/, ''),
    commands: BOT_COMMANDS.map((c) => ({ command: `/${c.command}`, description: c.description })),
  };
}

// ==========================================
// LONG-POLLING BOT MANAGER
// ==========================================
class TelegramPollingBot {
  private active = false;
  private starting = false;
  private stopRequested = false;
  private autoStart = true;
  private desiredActive = true;
  private watchdogTimer: NodeJS.Timeout | null = null;
  private nextRetryAtMs = 0;
  private retryAttempts = 0;
  private lastTokenHash = '';
  private lastMetaSyncAt = 0;
  private abortController: AbortController | null = null;
  private offset = 0;
  private startedAt: string | null = null;
  private lastPollAt: string | null = null;
  private updatesProcessed = 0;
  private errorsCount = 0;
  private lastError: string | null = null;
  private lastErrorCode: number | null = null;
  private tokenHint: string | null = null;
  private knownUsername: string | null = null;
  private menuButtonUrl: string | null = null;

  private baseUrlProvider: () => string = () => 'http://localhost:3000';
  private askGemini: AskGeminiFn = async () => {
    throw new Error('Gemini handler not initialized.');
  };
  private collectSource: CollectSourceFn = async () => {
    throw new Error('Collector handler not initialized.');
  };
  private agentTurn: AgentTurnFn | null = null;
  private recommendNodes: RecommendNodesFn | null = null;
  private getSchedulerStatus: (() => Record<string, unknown>) | undefined = undefined;

  public configure(deps: {
    getBaseUrl: () => string;
    askGemini: AskGeminiFn;
    collectSource: CollectSourceFn;
    agentTurn?: AgentTurnFn;
    recommendNodes?: RecommendNodesFn;
    getSchedulerStatus?: () => Record<string, unknown>;
  }) {
    this.baseUrlProvider = deps.getBaseUrl;
    this.askGemini = deps.askGemini;
    this.collectSource = deps.collectSource;
    if (deps.agentTurn) this.agentTurn = deps.agentTurn;
    if (deps.recommendNodes) this.recommendNodes = deps.recommendNodes;
    if (deps.getSchedulerStatus) this.getSchedulerStatus = deps.getSchedulerStatus;
  }

  public isMenuButtonSynced(): boolean {
    return Boolean(this.active && this.menuButtonUrl);
  }

  private getCurrentTokenHash(): string {
    const token = getBotToken();
    if (!token) return '';
    return crypto.createHash('sha256').update(token).digest('hex').slice(0, 16);
  }

  private ensureWatchdog() {
    if (this.watchdogTimer) return;
    // Runs independently of any connected browser/WebSocket users
    this.watchdogTimer = setInterval(() => {
      if (!this.desiredActive) return;

      const currentHash = this.getCurrentTokenHash();
      if (currentHash && currentHash !== this.lastTokenHash) {
        // Token appeared or changed at runtime -> retry immediately with clean backoff
        this.lastTokenHash = currentHash;
        this.retryAttempts = 0;
        this.nextRetryAtMs = 0;
        this.lastMetaSyncAt = 0;
        if (!this.active && !this.starting) {
          void this.start({ isWatchdog: true });
        }
        return;
      }

      if (this.active || this.starting) return;
      if (!isTelegramConfigured()) {
        this.lastError = 'TELEGRAM_BOT_TOKEN не задан в Settings > Secrets.';
        return;
      }
      if (Date.now() < this.nextRetryAtMs) return;
      void this.start({ isWatchdog: true });
    }, 15_000);
  }

  public enableAlwaysOn(): TelegramPollingStatus {
    this.autoStart = true;
    this.desiredActive = true;
    this.stopRequested = false;
    this.retryAttempts = 0;
    this.nextRetryAtMs = 0;
    this.lastTokenHash = this.getCurrentTokenHash();
    this.ensureWatchdog();
    if (isTelegramConfigured()) {
      void this.start({ isWatchdog: false });
    } else {
      this.lastError = 'TELEGRAM_BOT_TOKEN не задан в Settings > Secrets.';
    }
    return this.getStatus();
  }

  public shutdown() {
    this.stopRequested = true;
    this.active = false;
    this.starting = false;
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    if (this.abortController) {
      try {
        this.abortController.abort();
      } catch {
        // ignore
      }
      this.abortController = null;
    }
  }

  public getStatus(): TelegramPollingStatus {
    return {
      mode: 'polling',
      configured: isTelegramConfigured(),
      active: this.active,
      starting: this.starting,
      botUsername: this.knownUsername || getBotUsername() || null,
      startedAt: this.startedAt,
      lastPollAt: this.lastPollAt,
      lastUpdateId: this.offset > 0 ? this.offset - 1 : 0,
      updatesProcessed: this.updatesProcessed,
      errorsCount: this.errorsCount,
      lastError: this.lastError,
      lastErrorCode: this.lastErrorCode,
      tokenHint: this.tokenHint,
      autoStart: this.autoStart,
      desiredActive: this.desiredActive,
      watchdogActive: Boolean(this.watchdogTimer),
      independentMode: true,
      nextRetryAt: !this.active && this.desiredActive && this.nextRetryAtMs > Date.now()
        ? new Date(this.nextRetryAtMs).toISOString()
        : null,
      retryAttempts: this.retryAttempts,
    };
  }

  public async start(options: { isWatchdog?: boolean } = {}): Promise<TelegramPollingStatus> {
    this.desiredActive = true;
    this.ensureWatchdog();

    if (!isTelegramConfigured()) {
      this.lastError = 'TELEGRAM_BOT_TOKEN не задан в Settings > Secrets.';
      return this.getStatus();
    }
    if (this.active || this.starting) {
      return this.getStatus();
    }

    if (!options.isWatchdog) {
      this.retryAttempts = 0;
      this.nextRetryAtMs = 0;
    }

    this.starting = true;
    this.stopRequested = false;
    this.lastTokenHash = this.getCurrentTokenHash();
    const prevErrCode = this.lastErrorCode;

    try {
      // 1. Validate token via getMe
      const me = await callTelegramApi<{ username?: string; first_name?: string }>('getMe');
      if (!me.ok) {
        this.lastErrorCode = me.error_code ?? null;
        if (me.error_code === 401 || /unauthorized/i.test(me.description || '')) {
          this.tokenHint =
            getTokenFormatHint() ||
            'Telegram отклонил токен (401 Unauthorized). Токен отозван или не соответствует боту — перевыпустите его в @BotFather (/token или /revoke), обновите TELEGRAM_BOT_TOKEN в Settings > Secrets (бот перезапустится автоматически).';
        }
        throw new Error(me.description || 'getMe returned error');
      }
      this.knownUsername = me.result?.username || getBotUsername() || null;

      // 2. Remove any previous webhook so long polling works cleanly
      await callTelegramApi('deleteWebhook', { drop_pending_updates: false });

      // 3. Register command menu and persistent Mini App menu button (throttled to avoid Telegram rate limits)
      if (Date.now() - this.lastMetaSyncAt > 10 * 60_000) {
        await callTelegramApi('setMyCommands', { commands: BOT_COMMANDS }).catch(() => {});
        await this.syncMenuButton();
        this.lastMetaSyncAt = Date.now();
      }

      this.active = true;
      this.starting = false;
      this.startedAt = new Date().toISOString();
      this.retryAttempts = 0;
      this.nextRetryAtMs = 0;
      this.lastError = null;
      this.lastErrorCode = null;
      this.tokenHint = null;

      realtimeHub.pushAgentEntry({
        kind: 'telegram',
        agent: 'TELEGRAM_POLLING',
        title: `Telegram-бот запущен (автономно 24/7)${this.knownUsername ? ` · @${this.knownUsername}` : ''}`,
        message: 'Long Polling активен независимо от сайта. Команды, кнопка Mini App и ИИ-агент готовы.',
      });

      void this.loop();
      return this.getStatus();
    } catch (err: any) {
      this.starting = false;
      this.active = false;
      this.errorsCount += 1;
      this.retryAttempts += 1;
      this.lastError = err?.message || 'Ошибка запуска polling.';

      const is401 = this.lastErrorCode === 401 || /unauthorized/i.test(this.lastError || '');
      if (is401 && !this.tokenHint) {
        this.lastErrorCode = 401;
        this.tokenHint =
          getTokenFormatHint() ||
          'Telegram отклонил токен (401 Unauthorized). Обновите TELEGRAM_BOT_TOKEN в Settings > Secrets — watchdog сам подхватит его без перезапуска.';
      }

      // Exponential backoff (longer for 401 so we never spam Telegram API)
      const delayMs = is401
        ? Math.min(5 * 60_000, 30_000 * Math.pow(2, Math.min(this.retryAttempts - 1, 3)))
        : Math.min(30_000, 5_000 * Math.pow(1.5, Math.min(this.retryAttempts - 1, 5)));
      this.nextRetryAtMs = Date.now() + Math.round(delayMs);

      // Avoid spamming duplicate error entries on every watchdog cycle
      const shouldLog = !options.isWatchdog || this.retryAttempts === 1 || this.retryAttempts % 5 === 0 || prevErrCode !== this.lastErrorCode;
      if (shouldLog) {
        realtimeHub.pushAgentEntry({
          kind: 'error',
          agent: 'TELEGRAM_POLLING',
          title: is401 ? 'Ожидание рабочего токена Telegram (401)' : 'Автоперезапуск Telegram polling запланирован',
          message: `${this.tokenHint || this.lastError || 'Unknown error'} · Повтор через ${Math.round(delayMs / 1000)} сек.`,
        });
      }
      return this.getStatus();
    }
  }

  public stop(): TelegramPollingStatus {
    this.desiredActive = false;
    this.stopRequested = true;
    this.active = false;
    this.starting = false;
    this.nextRetryAtMs = 0;
    if (this.abortController) {
      try {
        this.abortController.abort();
      } catch {
        // ignore
      }
      this.abortController = null;
    }
    realtimeHub.pushAgentEntry({
      kind: 'telegram',
      agent: 'TELEGRAM_POLLING',
      title: 'Telegram polling остановлен вручную',
      message: `Всего обработано обновлений: ${this.updatesProcessed}.`,
    });
    return this.getStatus();
  }

  private async loop() {
    let backoffMs = 1500;
    while (!this.stopRequested && isTelegramConfigured()) {
      const controller = new AbortController();
      this.abortController = controller;
      const timer = setTimeout(() => controller.abort(), 35_000);

      try {
        this.lastPollAt = new Date().toISOString();
        const res = await fetch(`https://api.telegram.org/bot${getBotToken()}/getUpdates`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            offset: this.offset,
            timeout: 25,
            allowed_updates: ['message', 'callback_query', 'my_chat_member'],
          }),
          signal: controller.signal,
        });
        clearTimeout(timer);

        const data = (await res.json()) as {
          ok: boolean;
          result?: Array<Record<string, any>>;
          description?: string;
          error_code?: number;
          parameters?: { retry_after?: number };
        };

        if (!data.ok) {
          this.errorsCount += 1;
          this.lastErrorCode = data.error_code ?? null;
          this.lastError = data.description || `Telegram API error ${data.error_code || res.status}`;
          if (data.error_code === 429) {
            const retryAfterSec = Math.max(2, Number(data.parameters?.retry_after) || 5);
            this.nextRetryAtMs = Date.now() + (retryAfterSec + 1) * 1000;
            await this.sleep((retryAfterSec + 1) * 1000);
            continue;
          }
          if (data.error_code === 401 || /unauthorized/i.test(this.lastError)) {
            this.tokenHint =
              getTokenFormatHint() ||
              'Telegram отклонил токен (401 Unauthorized). Проверьте TELEGRAM_BOT_TOKEN в Settings > Secrets — watchdog автоматически перезапустит бота после обновления.';
            // Keep desiredActive=true so watchdog retries automatically instead of permanently dying
            this.active = false;
            this.retryAttempts += 1;
            const retryMs = Math.min(5 * 60_000, 30_000 * Math.pow(2, Math.min(this.retryAttempts - 1, 3)));
            this.nextRetryAtMs = Date.now() + retryMs;
            realtimeHub.pushAgentEntry({
              kind: 'error',
              agent: 'TELEGRAM_POLLING',
              title: 'Polling ожидает рабочий токен (401 Unauthorized)',
              message: `${this.tokenHint} Повтор через ${Math.round(retryMs / 1000)} сек.`,
            });
            break;
          }
          if (data.error_code === 409) {
            // Another instance is briefly polling the same bot token; back off gently and keep trying
            await this.sleep(12_000);
          } else {
            await this.sleep(backoffMs);
            backoffMs = Math.min(30_000, backoffMs * 1.5);
          }
          continue;
        }

        backoffMs = 1500;
        this.retryAttempts = 0;
        this.nextRetryAtMs = 0;
        this.lastError = null;
        this.lastErrorCode = null;
        this.tokenHint = null;
        const updates = Array.isArray(data.result) ? data.result : [];
        for (const upd of updates) {
          if (typeof upd.update_id === 'number' && upd.update_id >= this.offset) {
            this.offset = upd.update_id + 1;
          }
          this.updatesProcessed += 1;
          try {
            await this.processUpdate(upd);
          } catch (handlerErr: any) {
            this.errorsCount += 1;
            this.lastError = handlerErr?.message || 'Update handler error';
            realtimeHub.pushAgentEntry({
              kind: 'error',
              agent: 'TELEGRAM_BOT',
              title: 'Ошибка обработки события бота',
              message: this.lastError || 'Unknown error',
            });
          }
        }
      } catch (err: any) {
        clearTimeout(timer);
        if (this.stopRequested) break;
        if (err?.name === 'AbortError') {
          // Normal long-poll timeout retry
          continue;
        }
        this.errorsCount += 1;
        this.lastError = err?.message || 'Network error during polling';
        await this.sleep(backoffMs);
        backoffMs = Math.min(30_000, backoffMs * 1.5);
      }
    }
    this.active = false;
    // Schedule quick reconnect via watchdog if stopped unexpectedly while desiredActive
    if (this.desiredActive && !this.stopRequested && this.nextRetryAtMs < Date.now()) {
      this.nextRetryAtMs = Date.now() + 10_000;
    }
  }

  private sleep(ms: number) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  private async processUpdate(update: Record<string, any>) {
    // Gracefully ignore bot membership changes without throwing
    if (update.my_chat_member) {
      return;
    }
    const callback = update.callback_query;
    const msg = update.message || callback?.message;
    if (!msg?.chat?.id) return;

    const chatId = msg.chat.id;
    const chatKey = String(chatId);
    const msgId: number | undefined = callback ? msg.message_id : undefined;
    const from = callback?.from || msg.from;
    const tgUser: TelegramUser = {
      id: Number(from?.id || chatId),
      first_name: String(from?.first_name || 'User'),
      last_name: from?.last_name ? String(from.last_name) : undefined,
      username: from?.username ? String(from.username) : undefined,
      auth_date: Math.floor(Date.now() / 1000),
    };
    const userLabel = tgUser.username ? `@${tgUser.username}` : tgUser.first_name;

    if (callback?.id) {
      callTelegramApi('answerCallbackQuery', { callback_query_id: callback.id }).catch(() => {});
      await this.handleCallback(chatId, msgId, String(callback.data || ''), tgUser, userLabel);
      return;
    }

    const text = String(msg.text || msg.caption || '').trim();
    if (!text) {
      await sendTelegramMessage(
        chatId,
        'Я пока лучше всего понимаю текстовые сообщения и команды. Напишите обычным текстом, что нужно сделать — например: «дай подписку под РФ» или «проверь пинги».',
        { reply_markup: mainMenuKeyboard(this.baseUrlProvider()) }
      );
      return;
    }

    // Handle slash commands first
    if (text.startsWith('/')) {
      const [rawCmd, ...rest] = text.split(/\s+/);
      const cmd = rawCmd.toLowerCase().split('@')[0];
      const args = rest.join(' ').trim();
      await this.handleCommand(chatId, cmd, args, tgUser, userLabel);
      return;
    }

    // ALL non-command messages go directly to the human-like conversational AI agent!
    await this.handleFreeTextWithAgent(chatId, text, tgUser, userLabel);
  }

  private async handleCallback(
    chatId: number | string,
    msgId: number | undefined,
    data: string,
    tgUser: TelegramUser,
    userLabel: string
  ) {
    realtimeHub.pushAgentEntry({
      kind: 'telegram',
      agent: 'TELEGRAM_BOT',
      title: `Кнопка [${data}] · ${userLabel}`,
      message: `Обработка действия в Telegram-чате ${chatId}.`,
    });

    if (data === 'menu:main') {
      await this.sendWelcomeMenu(chatId, msgId, tgUser);
      return;
    }

    if (data.startsWith('tgauth:ok:')) {
      const nonce = data.slice('tgauth:ok:'.length);
      const ok = approvePendingBotLogin(nonce, tgUser);
      if (ok) {
        realtimeHub.pushAgentEntry({
          kind: 'telegram',
          agent: 'TELEGRAM_AUTH',
          title: `Подтверждён вход через бота: ${userLabel}`,
          message: `Deep-link сессия подтверждена в чате ${chatId}.`,
        });
        await editOrSend(
          chatId,
          msgId,
          `✅ <b>Вход на сайт подтверждён!</b>\n\nВы авторизованы как <b>${escapeHtml(userLabel)}</b>. Можете вернуться в браузер — вкладка «Обновить данные» войдёт автоматически.`,
          mainMenuKeyboard(this.baseUrlProvider(), getChatCountry(String(chatId))),
          'HTML'
        );
      } else {
        await editOrSend(
          chatId,
          msgId,
          '⌛ Ссылка для входа устарела, уже использована или открыта другим пользователем. Запросите новую на сайте.',
          mainMenuKeyboard(this.baseUrlProvider(), getChatCountry(String(chatId))),
          'HTML'
        );
      }
      return;
    }

    if (data.startsWith('tgauth:no:')) {
      const nonce = data.slice('tgauth:no:'.length);
      rejectPendingBotLogin(nonce, tgUser.id);
      await editOrSend(
        chatId,
        msgId,
        '🚫 Запрос входа отклонён. Если это были не вы, никаких действий не требуется.',
        mainMenuKeyboard(this.baseUrlProvider(), getChatCountry(String(chatId))),
        'HTML'
      );
      return;
    }

    if (data === 'country:menu') {
      await this.showCountryMenu(chatId, msgId);
      return;
    }

    if (data.startsWith('country:set:')) {
      const code = data.slice('country:set:'.length).toUpperCase();
      if (ALLOWED_COUNTRY_CODES.has(code)) {
        userCountries.set(String(chatId), code);
      }
      await this.showCountryMenu(chatId, msgId);
      return;
    }

    if (data.startsWith('liveqr:')) {
      const [, fmt = 'auto', pool = 'smart_ru', proto = 'all'] = data.split(':');
      await this.sendLiveQrPhoto(chatId, fmt, pool, proto, getChatCountry(String(chatId)));
      return;
    }

    if (data.startsWith('live:')) {
      const [, fmt = 'auto', pool = 'smart_ru', proto = 'all'] = data.split(':');
      await this.showLive(chatId, msgId, fmt, pool, proto, getChatCountry(String(chatId)));
      return;
    }

    if (data.startsWith('trqr:')) {
      const [, fmt = 'auto', pool = 'smart_ru', proto = 'all'] = data.split(':');
      await this.sendTrialQrPhoto(chatId, fmt, pool, proto, getChatCountry(String(chatId)));
      return;
    }

    if (data.startsWith('tr:')) {
      const [, fmt = 'auto', pool = 'smart_ru', proto = 'all'] = data.split(':');
      await this.showTrial(chatId, msgId, fmt, pool, proto, getChatCountry(String(chatId)));
      return;
    }

    if (data.startsWith('trial:')) {
      const fmt = data.slice(6) || 'auto';
      await this.showTrial(chatId, msgId, fmt, 'smart_ru', 'all', getChatCountry(String(chatId)));
      return;
    }

    if (data === 'nodes:menu') {
      const total = storage.nodes.size;
      const verified = Array.from(storage.nodes.values()).filter(
        (n) => n.probeStatus === 'handshake_ok' || n.probeStatus === 'tunnel_ok' || n.probeStatus === 'reachable'
      ).length;
      await editOrSend(
        chatId,
        msgId,
        `🌐 <b>Серверы и пинги</b>\n\nВсего в пуле: <b>${total}</b>\nС подтверждённым TCP/TLS: <b>${verified}</b>\n\nВыберите фильтр, ИИ-подбор или живую проверку:`,
        nodesMenuKeyboard(),
        'HTML'
      );
      return;
    }

    if (data === 'nodes:all') {
      const list = Array.from(storage.nodes.values()).slice(0, 10);
      await editOrSend(
        chatId,
        msgId,
        formatNodesList(list, '📋 Топ-10 серверов из пула:'),
        backToMenuKeyboard([{ text: '🔄 Назад к серверам', callback_data: 'nodes:menu' }]),
        'HTML'
      );
      return;
    }

    if (data === 'nodes:verified') {
      const list = Array.from(storage.nodes.values())
        .filter((n) => n.probeStatus === 'handshake_ok' || n.probeStatus === 'tunnel_ok' || n.probeStatus === 'reachable')
        .sort((a, b) => (a.latencyMs || 99999) - (b.latencyMs || 99999))
        .slice(0, 10);
      await editOrSend(
        chatId,
        msgId,
        formatNodesList(list, '🟢 Проверенные узлы (TCP/TLS):'),
        backToMenuKeyboard([{ text: '🔄 Назад к серверам', callback_data: 'nodes:menu' }]),
        'HTML'
      );
      return;
    }

    if (data === 'nodes:ru') {
      const ruSourceIds = new Set(RUSSIA_WHITELIST_SOURCES.map((s) => s.id));
      const list = Array.from(storage.nodes.values())
        .filter((n) => ruSourceIds.has(n.sourceId) || (n.sourceIds || []).some((sid) => ruSourceIds.has(sid)))
        .slice(0, 10);
      await editOrSend(
        chatId,
        msgId,
        formatNodesList(list, '🛡 Узлы из RU / whitelist-списков:'),
        backToMenuKeyboard([{ text: '🔄 Назад к серверам', callback_data: 'nodes:menu' }]),
        'HTML'
      );
      return;
    }

    if (data === 'nodes:probe') {
      await editOrSend(
        chatId,
        msgId,
        `⚡ <b>Запускаю реальную DNS/TCP/TLS проверку 5 узлов…</b>\n${buildProgressBar(15)}`,
        undefined,
        'HTML'
      );
      const resultText = await this.probeSampleNodes(5, async (label, pct) => {
        await editOrSend(chatId, msgId, `⚡ <b>Проверка узлов</b>\n${escapeHtml(label)}\n${buildProgressBar(pct)}`, undefined, 'HTML');
      });
      await editOrSend(chatId, msgId, resultText, nodesMenuKeyboard(), 'HTML');
      return;
    }

    if (data === 'nodes:prune') {
      const pruned = storage.pruneBadNodes({ removeOffline: true, actor: 'TELEGRAM_BOT' });
      realtimeHub.pushAgentEntry({
        kind: 'result',
        agent: 'TELEGRAM_BOT',
        title: `Чистка пула из Telegram (${userLabel})`,
        message: `Удалено ${pruned.totalRemoved} (offline: ${pruned.removedOffline}, slow: ${pruned.removedSlow}). Осталось: ${pruned.remaining}.`,
      });
      await editOrSend(
        chatId,
        msgId,
        `🧹 <b>Чистка пула завершена</b>\n\n• Удалено offline: <b>${pruned.removedOffline}</b>\n• Удалено медленных: <b>${pruned.removedSlow}</b>\n• Всего удалено: <b>${pruned.totalRemoved}</b>\n• Осталось узлов: <b>${pruned.remaining}</b>`,
        nodesMenuKeyboard(),
        'HTML'
      );
      return;
    }

    if (data === 'nodes:recommend') {
      await editOrSend(
        chatId,
        msgId,
        `🧠 <b>ИИ-инженер анализирует пул и пинги…</b>\n${buildProgressBar(40)}`,
        undefined,
        'HTML'
      );
      if (!this.recommendNodes) {
        await editOrSend(chatId, msgId, 'Модуль ИИ-подбора сейчас недоступен.', nodesMenuKeyboard());
        return;
      }
      try {
        const rec = await this.recommendNodes();
        const lines = rec.recommendations.map(
          (r, i) =>
            `${i + 1}. <b>[${escapeHtml(String(r.node.protocol).toUpperCase())}]</b> <code>${escapeHtml(r.node.hostname)}:${r.node.port}</code> · ${escapeHtml(r.node.probeStatus)}${r.node.latencyMs > 0 ? ` (${r.node.latencyMs}ms)` : ''}\n   └ ${escapeHtml(r.reason)}`
        );
        const msgText =
          `🧠 <b>Рекомендация Gemini AI</b>\n\n${escapeHtml(rec.summary)}` +
          (lines.length ? `\n\n${lines.join('\n')}` : '') +
          (rec.caveat ? `\n\n<i>${escapeHtml(rec.caveat)}</i>` : '');
        await editOrSend(chatId, msgId, msgText, nodesMenuKeyboard(), 'HTML');
      } catch (err: any) {
        await editOrSend(
          chatId,
          msgId,
          `Не удалось выполнить ИИ-подбор: ${escapeHtml(err?.message || 'ошибка сервиса')}`,
          nodesMenuKeyboard(),
          'HTML'
        );
      }
      return;
    }

    if (data === 'sources:menu') {
      await editOrSend(
        chatId,
        msgId,
        `📚 <b>Каталог реальных источников GitHub</b>\n\nВсего проверенных списков (HTTP 200): <b>${ALL_REAL_SOURCES.length}</b>\n• РФ и обход белых списков: <b>${RUSSIA_WHITELIST_SOURCES.length}</b>\n• Глобальные агрегаторы: <b>${GLOBAL_GITHUB_SOURCES.length}</b>`,
        sourcesMenuKeyboard(),
        'HTML'
      );
      return;
    }

    if (data === 'sources:ru') {
      const lines = RUSSIA_WHITELIST_SOURCES.slice(0, 12).map((s, i) => `${i + 1}. ${escapeHtml(s.name)}`);
      await editOrSend(
        chatId,
        msgId,
        `🇷🇺 <b>РФ и белые списки (12 из ${RUSSIA_WHITELIST_SOURCES.length}):</b>\n\n${lines.join('\n')}\n\nПолный каталог доступен в Mini App.`,
        backToMenuKeyboard([{ text: '🔄 Собрать 4 свежих фида', callback_data: 'sources:collect_ru' }]),
        'HTML'
      );
      return;
    }

    if (data === 'sources:global') {
      const lines = GLOBAL_GITHUB_SOURCES.slice(0, 12).map((s, i) => `${i + 1}. ${escapeHtml(s.name)}`);
      await editOrSend(
        chatId,
        msgId,
        `🌍 <b>Global GitHub (12 из ${GLOBAL_GITHUB_SOURCES.length}):</b>\n\n${lines.join('\n')}\n\nПолный каталог доступен в Mini App.`,
        backToMenuKeyboard([{ text: '⬅️ К источникам', callback_data: 'sources:menu' }]),
        'HTML'
      );
      return;
    }

    if (data === 'sources:collect_ru') {
      const targets = RUSSIA_WHITELIST_SOURCES.slice(0, 4);
      let imported = 0;
      let dup = 0;
      let q = 0;
      let errs = 0;
      for (let i = 0; i < targets.length; i++) {
        const entry = targets[i];
        const pct = Math.round(((i + 0.3) / targets.length) * 100);
        await editOrSend(
          chatId,
          msgId,
          `🔄 <b>Сбор RU/whitelist-списков (${i + 1}/${targets.length})</b>\n${escapeHtml(entry.name)}\n${buildProgressBar(pct)}`,
          undefined,
          'HTML'
        );
        const res = await this.collectSource({ id: entry.id, name: entry.name, url: entry.url }, 512 * 1024);
        if (res.run.status === 'error') errs++;
        imported += res.run.importedCount;
        dup += res.run.duplicateCount;
        q += res.run.quarantinedCount;
      }
      await editOrSend(
        chatId,
        msgId,
        `✅ <b>Сбор завершён (4 RU/whitelist-списка)</b>\n${buildProgressBar(100)}\n\n• Импортировано: <b>${imported}</b>\n• Дубликаты: <b>${dup}</b>\n• Карантин: <b>${q}</b>\n• Ошибки: <b>${errs}</b>\n• Всего в пуле: <b>${storage.nodes.size}</b>`,
        sourcesMenuKeyboard(),
        'HTML'
      );
      return;
    }

    if (data === 'ai:prompt') {
      await editOrSend(
        chatId,
        msgId,
        `🤖 <b>Живой ИИ-инженер NEXUS (Gemini)</b>\n\nЯ понимаю обычный русский язык без команд. Просто напишите сообщение в этот чат — могу уточнить приложение, подобрать серверы, запустить проверку пингов, собрать списки или сразу выдать подписку с QR.\n\nИли выберите готовый сценарий:`,
        aiPromptKeyboard(),
        'HTML'
      );
      return;
    }

    if (data === 'ai:reset' || data === 'ai:cancel') {
      chatSessions.delete(String(chatId));
      await editOrSend(
        chatId,
        msgId,
        '🧹 Контекст беседы очищен. Напишите новый запрос в любой момент!',
        mainMenuKeyboard(this.baseUrlProvider())
      );
      return;
    }

    if (data.startsWith('ai:q:')) {
      const key = data.slice(5);
      const qMap: Record<string, string> = {
        trial_ru: 'Дай мне актуальную пробную подписку под РФ и белые списки, и сразу отправь QR-код.',
        probe_best: 'Проверь прямо сейчас 5 узлов и подскажи, какие из них показали лучший пинг.',
        status: 'Расскажи живым языком, что сейчас происходит в системе: сколько узлов, проверенных и людей онлайн.',
      };
      await this.handleFreeTextWithAgent(chatId, qMap[key] || qMap.status, tgUser, userLabel);
      return;
    }

    if (data === 'status:view') {
      await this.showStatus(chatId, msgId);
      return;
    }

    if (data === 'auth:link') {
      const code = createTelegramLinkCode(tgUser);
      await editOrSend(
        chatId,
        msgId,
        `🔗 <b>Одноразовый код входа на сайт</b> (нажмите чтобы скопировать):\n\n<code>${code}</code>\n\nВведите его во вкладке «Telegram» на сайте. Действует 10 минут и сработает один раз.`,
        backToMenuKeyboard([{ text: '🔄 Новый код', callback_data: 'auth:link' }]),
        'HTML'
      );
      return;
    }

    if (data === 'help:view') {
      await editOrSend(chatId, msgId, this.buildHelpText(), backToMenuKeyboard(), 'HTML');
      return;
    }

    await editOrSend(chatId, msgId, 'Неизвестное действие. Возврат в меню.', mainMenuKeyboard(this.baseUrlProvider()));
  }

  private async sendWelcomeMenu(chatId: number | string, msgId: number | undefined, tgUser: TelegramUser) {
    const m = storage.getDashboardMetrics();
    const trial = await getCurrentTrialInfo(this.baseUrlProvider());
    const cc = getChatCountry(String(chatId));
    const text =
      `👋 <b>Привет, ${escapeHtml(tgUser.first_name)}! Это NEXUS VPN Intelligence.</b>\n\n` +
      `• Узлов в пуле: <b>${m.totalNodes}</b> (проверено TCP/TLS: <b>${m.onlineNodes + m.reachableOnlyNodes}</b>)\n` +
      `• Выбранная страна: <b>${escapeHtml(cc)}</b>\n` +
      `• Пробный код (30 мин): <code>${escapeHtml(trial.shortCode)}</code>\n\n` +
      `💬 <i>Пишите обычным текстом без команд — ИИ-агент поймёт задачу, при необходимости уточнит детали, выполнит проверку и покажет прогресс.</i>`;
    await editOrSend(chatId, msgId, text, mainMenuKeyboard(this.baseUrlProvider(), cc), 'HTML');
  }

  private async handleCommand(
    chatId: number | string,
    cmd: string,
    args: string,
    tgUser: TelegramUser,
    userLabel: string
  ) {
    realtimeHub.pushAgentEntry({
      kind: 'telegram',
      agent: 'TELEGRAM_BOT',
      title: `Команда ${cmd} · ${userLabel}`,
      message: args ? `${cmd} ${args.slice(0, 120)}` : cmd,
    });

    if (cmd === '/start' || cmd === '/menu') {
      if (cmd === '/start' && args.startsWith('login_')) {
        const nonce = args.slice('login_'.length).trim();
        const entry = bindPendingBotLoginUser(nonce, tgUser.id);
        if (!entry) {
          await sendTelegramMessage(
            chatId,
            '⌛ Ссылка для входа устарела или уже использована. Запросите новую на сайте во вкладке «Обновить данные» или «Telegram».',
            { reply_markup: mainMenuKeyboard(this.baseUrlProvider(), getChatCountry(String(chatId))) }
          );
          return;
        }
        await sendTelegramMessage(
          chatId,
          `🔐 <b>Подтверждение входа в NEXUS VPN</b>\n\nАккаунт: <b>${escapeHtml(userLabel)}</b>\n\nНажмите кнопку ниже, чтобы войти на сайте в открытом браузере (действует 5 мин):`,
          {
            parse_mode: 'HTML',
            reply_markup: {
              inline_keyboard: [
                [
                  { text: '✅ Подтвердить вход', callback_data: `tgauth:ok:${nonce}` },
                  { text: '❌ Отклонить', callback_data: `tgauth:no:${nonce}` },
                ],
              ],
            },
          }
        );
        return;
      }
      await this.sendWelcomeMenu(chatId, undefined, tgUser);
      return;
    }

    if (cmd === '/reset' || cmd === '/cancel') {
      chatSessions.delete(String(chatId));
      await sendTelegramMessage(chatId, '🧹 Контекст диалога с ИИ сброшен.', {
        reply_markup: mainMenuKeyboard(this.baseUrlProvider(), getChatCountry(String(chatId))),
      });
      return;
    }

    if (cmd === '/live') {
      await this.showLive(chatId, undefined, args || 'auto', 'smart_ru', 'all', getChatCountry(String(chatId)));
      return;
    }

    if (cmd === '/country') {
      const candidate = args.trim().toUpperCase();
      if (candidate && ALLOWED_COUNTRY_CODES.has(candidate)) {
        userCountries.set(String(chatId), candidate);
      }
      await this.showCountryMenu(chatId, undefined);
      return;
    }

    if (cmd === '/prune') {
      const pruned = storage.pruneBadNodes({ removeOffline: true, actor: 'TELEGRAM_BOT' });
      await sendTelegramMessage(
        chatId,
        `🧹 <b>Чистка пула завершена</b>\n\n• Удалено offline: <b>${pruned.removedOffline}</b>\n• Удалено медленных: <b>${pruned.removedSlow}</b>\n• Осталось узлов: <b>${pruned.remaining}</b>`,
        { parse_mode: 'HTML', reply_markup: nodesMenuKeyboard() }
      );
      return;
    }

    if (cmd === '/trial') {
      await this.showTrial(chatId, undefined, args || 'auto', 'smart_ru', 'all', getChatCountry(String(chatId)));
      return;
    }

    if (cmd === '/status') {
      await this.showStatus(chatId, undefined);
      return;
    }

    if (cmd === '/nodes') {
      const list = Array.from(storage.nodes.values()).slice(0, 10);
      await sendTelegramMessage(chatId, formatNodesList(list, '📋 Топ-10 серверов из пула:'), {
        parse_mode: 'HTML',
        reply_markup: nodesMenuKeyboard(),
      });
      return;
    }

    if (cmd === '/sources') {
      await sendTelegramMessage(
        chatId,
        `📚 <b>Каталог GitHub: ${ALL_REAL_SOURCES.length} проверенных списков</b>\n• РФ и белые списки: <b>${RUSSIA_WHITELIST_SOURCES.length}</b>\n• Глобальные: <b>${GLOBAL_GITHUB_SOURCES.length}</b>`,
        { parse_mode: 'HTML', reply_markup: sourcesMenuKeyboard() }
      );
      return;
    }

    if (cmd === '/ping') {
      const sent = await sendTelegramMessage(chatId, `⚡ <b>Запускаю проверку 5 узлов…</b>\n${buildProgressBar(10)}`, {
        parse_mode: 'HTML',
      });
      const text = await this.probeSampleNodes(5, async (label, pct) => {
        await editOrSend(chatId, sent.result?.message_id, `⚡ <b>Проверка узлов</b>\n${escapeHtml(label)}\n${buildProgressBar(pct)}`, undefined, 'HTML');
      });
      await editOrSend(chatId, sent.result?.message_id, text, nodesMenuKeyboard(), 'HTML');
      return;
    }

    if (cmd === '/link') {
      const code = createTelegramLinkCode(tgUser);
      await sendTelegramMessage(
        chatId,
        `🔗 <b>Одноразовый код входа на сайт:</b>\n\n<code>${code}</code>\n\nВведите его во вкладке «Telegram». Действует 10 минут.`,
        { parse_mode: 'HTML', reply_markup: backToMenuKeyboard() }
      );
      return;
    }

    if (cmd === '/ask') {
      if (!args) {
        await sendTelegramMessage(
          chatId,
          '🤖 Напишите любой вопрос или задачу следующим сообщением без команд — ИИ-агент всё поймёт!',
          { reply_markup: aiPromptKeyboard() }
        );
        return;
      }
      await this.handleFreeTextWithAgent(chatId, args, tgUser, userLabel);
      return;
    }

    if (cmd === '/help') {
      await sendTelegramMessage(chatId, this.buildHelpText(), {
        parse_mode: 'HTML',
        reply_markup: mainMenuKeyboard(this.baseUrlProvider()),
      });
      return;
    }

    await sendTelegramMessage(chatId, 'Неизвестная команда. Просто напишите вопрос текстом или откройте /menu.', {
      reply_markup: mainMenuKeyboard(this.baseUrlProvider()),
    });
  }

  private async handleFreeTextWithAgent(
    chatId: number | string,
    text: string,
    tgUser: TelegramUser,
    userLabel: string
  ) {
    const chatKey = String(chatId);
    const session = getOrCreateSession(chatKey);

    if (session.busy) {
      await sendTelegramMessage(chatId, '⏳ Подождите пару секунд — я ещё завершаю предыдущую задачу.');
      return;
    }
    session.busy = true;

    // Show native "typing..." indicator in Telegram header
    callTelegramApi('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {});

    const statusMsg = await sendTelegramMessage(
      chatId,
      `💭 <b>Думаю над задачей…</b>\n${buildProgressBar(10)}`,
      { parse_mode: 'HTML' }
    );
    const statusMsgId: number | undefined = statusMsg.result?.message_id;

    let lastEditMs = 0;
    const updateProgress = async (stageText: string, percent: number) => {
      const now = Date.now();
      if (now - lastEditMs < 650 && percent < 90) return;
      lastEditMs = now;
      callTelegramApi('sendChatAction', { chat_id: chatId, action: 'typing' }).catch(() => {});
      await editOrSend(
        chatId,
        statusMsgId,
        `⚙️ <b>Выполняю запрос…</b>\n${escapeHtml(stageText)}\n${buildProgressBar(percent)}`,
        undefined,
        'HTML'
      ).catch(() => {});
    };

    try {
      if (!this.agentTurn) {
        const answer = await this.askGemini(text, { channel: 'telegram_polling', user: userLabel });
        await editOrSend(chatId, statusMsgId, escapeHtml(answer.slice(0, 3900)), backToMenuKeyboard(), 'HTML');
        return;
      }

      const result = await this.agentTurn({
        chatId,
        userMessage: text,
        userName: tgUser.first_name || userLabel,
        previousInteractionId: session.previousInteractionId,
        history: session.history,
        baseUrl: this.baseUrlProvider(),
        onProgress: updateProgress,
        onCreateLinkCode: () => createTelegramLinkCode(tgUser),
        onSendQrPhoto: async ({ format, pool, proto }) => {
          await this.sendTrialQrPhoto(chatId, format, pool, proto, getChatCountry(chatKey));
        },
        getSchedulerStatus: this.getSchedulerStatus,
      });

      session.previousInteractionId = result.interactionId;
      session.history.push({ role: 'user', text: text.slice(0, 400) });
      session.history.push({ role: 'assistant', text: result.reply.slice(0, 600) });
      if (session.history.length > 12) {
        session.history = session.history.slice(-12);
      }

      // Build smart contextual buttons below the AI agent reply
      const rows: Array<Array<Record<string, unknown>>> = [];
      if (result.trialAction) {
        const { format, pool, proto } = result.trialAction;
        rows.push([
          { text: '📷 QR-код', callback_data: `trqr:${format}:${pool}:${proto}` },
          { text: '⚙ Фильтры подписки', callback_data: `tr:${format}:${pool}:${proto}` },
        ]);
      } else if ((result.probedCount || 0) > 0 || (result.recommendedCount || 0) > 0) {
        rows.push([
          { text: '⚡ Проверить ещё 5', callback_data: 'nodes:probe' },
          { text: '🔑 Получить подписку', callback_data: 'tr:auto:smart_ru:all' },
        ]);
      } else if ((result.collectedCount || 0) > 0) {
        rows.push([
          { text: '⚡ Проверить новые узлы', callback_data: 'nodes:probe' },
          { text: '🔑 Пробная подписка', callback_data: 'tr:auto:smart_ru:all' },
        ]);
      }

      const siteUrl = this.baseUrlProvider();
      const footerRow: Array<Record<string, unknown>> = [
        { text: '🧹 Новый диалог', callback_data: 'ai:reset' },
        { text: '⬅️ Меню', callback_data: 'menu:main' },
      ];
      if (siteUrl.startsWith('https://')) {
        rows.push([{ text: '📱 Открыть Mini App', web_app: { url: siteUrl } }]);
      }
      rows.push(footerRow);

      let finalHtml = escapeHtml(result.reply.slice(0, 3600));
      if (result.trialAction?.url) {
        finalHtml += `\n\n🔗 <code>${escapeHtml(result.trialAction.url)}</code>`;
      }
      if (result.linkCode) {
        finalHtml += `\n\n🔑 Код входа: <code>${escapeHtml(result.linkCode)}</code>`;
      }
      if (result.usedTools.length > 0) {
        finalHtml += `\n\n<i>Выполнено агентом: ${escapeHtml(Array.from(new Set(result.usedTools)).join(' → '))}</i>`;
      }

      await editOrSend(chatId, statusMsgId, finalHtml, { inline_keyboard: rows }, 'HTML');
    } catch (err: any) {
      await editOrSend(
        chatId,
        statusMsgId,
        `❌ Не получилось обработать запрос через ИИ: ${escapeHtml(err?.message || 'ошибка сервиса')}\n\nВы всегда можете воспользоваться кнопками меню ниже.`,
        mainMenuKeyboard(this.baseUrlProvider()),
        'HTML'
      );
    } finally {
      session.busy = false;
      session.updatedAt = Date.now();
    }
  }

  public async syncMenuButton(force: boolean = false): Promise<boolean> {
    if (!isTelegramConfigured()) return false;
    const siteUrl = this.baseUrlProvider();
    if (!siteUrl.startsWith('https://')) return false;
    if (!force && this.menuButtonUrl === siteUrl) return true;
    const res = await callTelegramApi('setChatMenuButton', {
      menu_button: {
        type: 'web_app',
        text: 'NEXUS App',
        web_app: { url: siteUrl },
      },
    }).catch(() => ({ ok: false }));
    if (res.ok) {
      this.menuButtonUrl = siteUrl;
      return true;
    }
    return false;
  }

  public async syncCommandsAndMenu(): Promise<{ ok: boolean; commandsOk: boolean; menuButtonOk: boolean; error?: string }> {
    if (!isTelegramConfigured()) {
      return { ok: false, commandsOk: false, menuButtonOk: false, error: 'TELEGRAM_BOT_TOKEN не задан.' };
    }
    const cmdRes = await callTelegramApi('setMyCommands', { commands: BOT_COMMANDS }).catch((err: any) => ({
      ok: false,
      description: err?.message,
    }));
    const menuButtonOk = await this.syncMenuButton(true);
    const commandsOk = Boolean(cmdRes.ok);
    return {
      ok: commandsOk,
      commandsOk,
      menuButtonOk,
      ...(!commandsOk ? { error: cmdRes.description || 'Не удалось обновить команды в Telegram.' } : {}),
    };
  }

  private buildFilteredSubUrl(
    baseUrl: string,
    format: string,
    pool: string,
    proto: string,
    country?: string
  ): string {
    const params = new URLSearchParams();
    if (format && format !== 'auto') params.set('format', format);
    if (pool && pool !== 'smart_ru') params.set('pool', pool);
    if (proto && proto !== 'all') params.set('proto', proto);
    if (country && country !== 'ALL') params.set('country', country);
    const qs = params.toString();
    return qs ? `${baseUrl}?${qs}` : baseUrl;
  }

  private async showCountryMenu(chatId: number | string, msgId: number | undefined) {
    const selected = getChatCountry(String(chatId));
    await editOrSend(
      chatId,
      msgId,
      `🌍 <b>Страна для автоподбора серверов</b>\n\nТекущий выбор: <b>${escapeHtml(selected)}</b>\n\nВыбранная страна автоматически добавляется к ссылкам <code>/sub/live</code> и пробным подпискам из бота.`,
      countryMenuKeyboard(selected),
      'HTML'
    );
  }

  private async showLive(
    chatId: number | string,
    msgId: number | undefined,
    format: string,
    pool: string = 'smart_ru',
    proto: string = 'all',
    country: string = 'ALL'
  ) {
    void this.syncMenuButton();
    const cleanFmt = ['auto', 'base64', 'raw', 'clash', 'sing-box'].includes(format) ? format : 'auto';
    const cleanPool = ['smart_ru', 'ru', 'tls_only', 'all'].includes(pool) ? pool : 'smart_ru';
    const cleanProto = ['all', 'vless', 'trojan', 'hysteria2', 'vmess', 'shadowsocks'].includes(proto) ? proto : 'all';
    const cleanCountry = ALLOWED_COUNTRY_CODES.has(country) ? country : 'ALL';
    const baseLive = `${this.baseUrlProvider().replace(/\/+$/, '')}/sub/live`;
    const url = this.buildFilteredSubUrl(baseLive, cleanFmt, cleanPool, cleanProto, cleanCountry);
    const m = storage.getDashboardMetrics();

    await editOrSend(
      chatId,
      msgId,
      `⚡ <b>Постоянная подписка /sub/live</b>\n\n` +
        `Вставьте ссылку прямо в v2rayNG, Hiddify, Happ, Clash или sing-box:\n<code>${escapeHtml(url)}</code>\n\n` +
        `• Формат: <b>${escapeHtml(cleanFmt)}</b> · Пул: <b>${escapeHtml(cleanPool)}</b> · Протокол: <b>${escapeHtml(cleanProto.toUpperCase())}</b>\n` +
        `• Страна: <b>${escapeHtml(cleanCountry)}</b>\n` +
        `• Актуальных узлов в базе: <b>${m.totalNodes}</b> (проверено TCP/TLS: <b>${m.onlineNodes + m.reachableOnlyNodes}</b>)`,
      liveKeyboard(cleanFmt, cleanPool, cleanProto, cleanCountry, this.baseUrlProvider()),
      'HTML'
    );
  }

  private async sendLiveQrPhoto(
    chatId: number | string,
    format: string,
    pool: string,
    proto: string,
    country: string = 'ALL'
  ) {
    const cleanFmt = ['auto', 'base64', 'raw', 'clash', 'sing-box'].includes(format) ? format : 'auto';
    const cleanPool = ['smart_ru', 'ru', 'tls_only', 'all'].includes(pool) ? pool : 'smart_ru';
    const cleanProto = ['all', 'vless', 'trojan', 'hysteria2', 'vmess', 'shadowsocks'].includes(proto) ? proto : 'all';
    const cleanCountry = ALLOWED_COUNTRY_CODES.has(country) ? country : 'ALL';
    const baseLive = `${this.baseUrlProvider().replace(/\/+$/, '')}/sub/live`;
    const url = this.buildFilteredSubUrl(baseLive, cleanFmt, cleanPool, cleanProto, cleanCountry);
    const png = await generateQrPngBuffer(url);
    await sendTelegramPhoto(
      chatId,
      png,
      `QR-код постоянной подписки /sub/live (${cleanFmt}/${cleanPool}/${cleanProto} · ${cleanCountry})\n${url}`,
      backToMenuKeyboard([{ text: '⚡ Назад к /sub/live', callback_data: `live:${cleanFmt}:${cleanPool}:${cleanProto}` }])
    );
  }

  private async showTrial(
    chatId: number | string,
    msgId: number | undefined,
    format: string,
    pool: string = 'smart_ru',
    proto: string = 'all',
    country: string = 'ALL'
  ) {
    void this.syncMenuButton();
    const cleanFmt = ['auto', 'base64', 'raw', 'clash', 'sing-box'].includes(format) ? format : 'auto';
    const cleanPool = ['smart_ru', 'ru', 'tls_only', 'all'].includes(pool) ? pool : 'smart_ru';
    const cleanProto = ['all', 'vless', 'trojan', 'hysteria2', 'vmess', 'shadowsocks'].includes(proto) ? proto : 'all';
    const cleanCountry = ALLOWED_COUNTRY_CODES.has(country) ? country : 'ALL';

    const poolLabels: Record<string, string> = {
      smart_ru: 'Умный РФ + TLS OK',
      ru: 'Только РФ / белые списки',
      tls_only: 'Только TLS OK',
      all: 'Весь пул',
    };

    const trial = await getCurrentTrialInfo(this.baseUrlProvider());
    const url = this.buildFilteredSubUrl(trial.url, cleanFmt, cleanPool, cleanProto, cleanCountry);
    const mins = Math.floor(trial.secondsRemaining / 60);
    const secs = trial.secondsRemaining % 60;
    const poolLine =
      trial.availableNodeCount > 0
        ? `В пуле: <b>${trial.availableNodeCount}</b> узлов (проверено TCP/TLS: <b>${trial.verifiedNodeCount}</b>)`
        : 'Пул узлов пока пуст — откройте «Источники (66)» → «Собрать 4 свежих фида».';

    await editOrSend(
      chatId,
      msgId,
      `🔑 <b>Пробная подписка (автосмена каждые 30 мин)</b>\n\n` +
        `Код: <code>${escapeHtml(trial.shortCode)}</code>\n` +
        `Фильтры: ${escapeHtml(cleanFmt)} · ${escapeHtml(poolLabels[cleanPool])} · ${escapeHtml(cleanProto.toUpperCase())} · ${escapeHtml(cleanCountry)}\n` +
        `Ссылка (нажмите для копирования):\n<code>${escapeHtml(url)}</code>\n` +
        `До смены: <b>${mins} мин ${secs} сек</b>\n${poolLine}`,
      trialKeyboard(cleanFmt, cleanPool, cleanProto, this.baseUrlProvider()),
      'HTML'
    );
  }

  private async sendTrialQrPhoto(
    chatId: number | string,
    format: string,
    pool: string,
    proto: string,
    country: string = 'ALL'
  ) {
    const cleanFmt = ['auto', 'base64', 'raw', 'clash', 'sing-box'].includes(format) ? format : 'auto';
    const cleanPool = ['smart_ru', 'ru', 'tls_only', 'all'].includes(pool) ? pool : 'smart_ru';
    const cleanProto = ['all', 'vless', 'trojan', 'hysteria2', 'vmess', 'shadowsocks'].includes(proto) ? proto : 'all';
    const cleanCountry = ALLOWED_COUNTRY_CODES.has(country) ? country : 'ALL';
    const trial = await getCurrentTrialInfo(this.baseUrlProvider());
    const url = this.buildFilteredSubUrl(trial.url, cleanFmt, cleanPool, cleanProto, cleanCountry);
    const png = await generateQrPngBuffer(url);
    await sendTelegramPhoto(
      chatId,
      png,
      `QR-код пробной подписки (код ${trial.shortCode} · ${cleanFmt}/${cleanPool}/${cleanProto} · ${cleanCountry})\n${url}`,
      backToMenuKeyboard([{ text: '🔑 Назад к подписке', callback_data: `tr:${cleanFmt}:${cleanPool}:${cleanProto}` }])
    );
  }

  private async showStatus(chatId: number | string, msgId: number | undefined) {
    const m = storage.getDashboardMetrics();
    const st = this.getStatus();
    const sched = this.getSchedulerStatus ? this.getSchedulerStatus() : null;
    await editOrSend(
      chatId,
      msgId,
      `📊 <b>Статус NEXUS VPN Intelligence</b>\n\n` +
        `• Режим бота: Long Polling (<b>${st.active ? 'ACTIVE' : 'STOPPED'}</b>)\n` +
        `• Обработано событий: <b>${st.updatesProcessed}</b>\n` +
        `• Онлайн на сайте: <b>${realtimeHub.getOnlineCount()}</b>\n` +
        `• Источников GitHub: <b>${ALL_REAL_SOURCES.length}</b> (${RUSSIA_WHITELIST_SOURCES.length} РФ + ${GLOBAL_GITHUB_SOURCES.length} Global)\n` +
        `• Узлов в пуле: <b>${m.totalNodes}</b> (TLS OK: ${m.onlineNodes}, TCP OK: ${m.reachableOnlyNodes})\n` +
        `• Авто-планировщик: <b>${sched?.active ? 'ACTIVE' : 'PAUSED'}</b>\n` +
        `• Gemini AI: <b>${process.env.GEMINI_API_KEY ? 'CONFIGURED' : 'NOT CONFIGURED'}</b>\n` +
        `• Аптайм: <b>${Math.floor(process.uptime())} сек</b>`,
      backToMenuKeyboard([{ text: '🔄 Обновить статус', callback_data: 'status:view' }]),
      'HTML'
    );
  }

  private async probeSampleNodes(
    count: number,
    onProgress?: (label: string, percent: number) => Promise<void>
  ): Promise<string> {
    const candidates = Array.from(storage.nodes.values())
      .sort((a, b) => {
        if (a.probeStatus === 'untested' && b.probeStatus !== 'untested') return -1;
        if (a.probeStatus !== 'untested' && b.probeStatus === 'untested') return 1;
        return (a.lastChecked || '').localeCompare(b.lastChecked || '');
      })
      .slice(0, count);

    if (candidates.length === 0) {
      return '⚡ Пул серверов пуст. Сначала соберите источники в разделе «Источники (66)».';
    }
    const results: string[] = [];
    for (let i = 0; i < candidates.length; i++) {
      const node = candidates[i];
      if (onProgress) {
        const pct = Math.min(95, Math.round(((i + 0.5) / candidates.length) * 100));
        await onProgress(`${node.hostname}:${node.port} (${i + 1}/${candidates.length})`, pct).catch(() => {});
      }
      const pr = await probeNode(node);
      const updated = updateNodeWithProbe(node, pr);
      storage.nodes.set(updated.id, updated);
      const icon =
        updated.probeStatus === 'handshake_ok'
          ? '🟢'
          : updated.probeStatus === 'reachable'
          ? '🟡'
          : '🔴';
      results.push(
        `${icon} <b>[${escapeHtml(updated.protocol.toUpperCase())}]</b> <code>${escapeHtml(updated.hostname)}:${updated.port}</code> → ${escapeHtml(updated.probeStatus)}${updated.latencyMs > 0 ? ` (${updated.latencyMs}ms)` : ''}`
      );
    }
    realtimeHub.pushAgentEntry({
      kind: 'result',
      agent: 'PROBE',
      title: `Telegram-проверка ${candidates.length} узлов`,
      message: results.map((r) => r.replace(/<[^>]+>/g, '')).join('\n').slice(0, 600),
    });
    return `⚡ <b>Результаты DNS/TCP/TLS проверки (${candidates.length} узлов):</b>\n${buildProgressBar(100)}\n\n${results.join('\n')}`;
  }

  private buildHelpText(): string {
    const cmds = BOT_COMMANDS.map((c) => `<code>/${c.command}</code> — ${escapeHtml(c.description)}`).join('\n');
    return (
      `❓ <b>Как пользоваться ботом NEXUS VPN</b>\n\n` +
      `💬 <b>Умный диалог без команд:</b> просто напишите обычным текстом, что вам нужно — например:\n` +
      `• <i>«Дай подписку для v2rayNG под РФ и QR»</i>\n` +
      `• <i>«Проверь какие сервера сейчас живые»</i>\n` +
      `• <i>«Что выбрать для 4K видео?»</i>\n` +
      `• <i>«Собери свежие списки и дай код входа»</i>\n\n` +
      `<b>Команды меню:</b>\n${cmds}`
    );
  }
}

export const botManager = new TelegramPollingBot();
