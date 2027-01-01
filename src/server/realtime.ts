import crypto from 'crypto';
import type { IncomingMessage, Server as HttpServer } from 'http';
import { WebSocket, WebSocketServer } from 'ws';

export interface LivePresenceUser {
  id: string;
  displayName: string;
  authType: 'guest' | 'telegram' | 'google';
  countryCode: string;
  countryName: string;
  color: string;
  cursorX: number; // normalized 0..1
  cursorY: number; // normalized 0..1
  cursorVisible: boolean;
  lastSeen: number;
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

const CURSOR_PALETTE = [
  '#174A83', // Ballpoint blue
  '#C34438', // Red correction ink
  '#397A55', // Engineer green
  '#D97706', // Amber marker
  '#6B4C9A', // Drafting violet
  '#0F766E', // Blueprint teal
  '#9A3412', // Terracotta ink
  '#1D4ED8', // Cobalt ink
];

const COUNTRY_NAMES: Record<string, string> = {
  RU: 'Россия',
  DE: 'Германия',
  NL: 'Нидерланды',
  FI: 'Финляндия',
  SE: 'Швеция',
  NO: 'Норвегия',
  US: 'США',
  GB: 'Великобритания',
  FR: 'Франция',
  PL: 'Польша',
  UA: 'Украина',
  KZ: 'Казахстан',
  BY: 'Беларусь',
  TR: 'Турция',
  JP: 'Япония',
  SG: 'Сингапур',
  CA: 'Канада',
  CH: 'Швейцария',
  AT: 'Австрия',
  IT: 'Италия',
  ES: 'Испания',
  CZ: 'Чехия',
  LV: 'Латвия',
  LT: 'Литва',
  EE: 'Эстония',
  GE: 'Грузия',
  AM: 'Армения',
  AE: 'ОАЭ',
  KR: 'Южная Корея',
  IN: 'Индия',
  BR: 'Бразилия',
  AU: 'Австралия',
  BE: 'Бельгия',
  IE: 'Ирландия',
};

export function detectClientCountryFromHeaders(headers: IncomingMessage['headers']): {
  countryCode: string;
  countryName: string;
  detectedFrom: string;
} {
  const candidates: Array<{ key: string; value: string | string[] | undefined }> = [
    { key: 'cf-ipcountry', value: headers['cf-ipcountry'] },
    { key: 'x-appengine-country', value: headers['x-appengine-country'] },
    { key: 'x-vercel-ip-country', value: headers['x-vercel-ip-country'] },
    { key: 'x-geo-country', value: headers['x-geo-country'] },
    { key: 'x-country-code', value: headers['x-country-code'] },
  ];

  for (const c of candidates) {
    const raw = Array.isArray(c.value) ? c.value[0] : c.value;
    const code = (raw || '').trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(code) && code !== 'XX' && code !== 'ZZ' && code !== 'T1') {
      return {
        countryCode: code,
        countryName: COUNTRY_NAMES[code] || code,
        detectedFrom: c.key,
      };
    }
  }

  return {
    countryCode: 'UNK',
    countryName: 'Не определена',
    detectedFrom: 'unavailable',
  };
}

class RealtimeHub {
  private wss: WebSocketServer | null = null;
  private clients = new Map<string, { ws: WebSocket; user: LivePresenceUser; lastCursorBroadcast: number }>();
  private agentEntries: AgentStreamEntry[] = [];
  private colorIndex = 0;
  private cleanupTimer: NodeJS.Timeout | null = null;

  public init(server: HttpServer) {
    if (this.wss) return;
    this.wss = new WebSocketServer({ server, path: '/ws', maxPayload: 32 * 1024 });

    this.wss.on('connection', (ws, req) => {
      const id = `u_${crypto.randomBytes(6).toString('hex')}`;
      const shortTag = id.slice(2, 6).toUpperCase();
      const geo = detectClientCountryFromHeaders(req.headers);
      const color = CURSOR_PALETTE[this.colorIndex++ % CURSOR_PALETTE.length];

      const user: LivePresenceUser = {
        id,
        displayName: `Гость-${shortTag}`,
        authType: 'guest',
        countryCode: geo.countryCode,
        countryName: geo.countryName,
        color,
        cursorX: 0.5,
        cursorY: 0.5,
        cursorVisible: false,
        lastSeen: Date.now(),
      };

      this.clients.set(id, { ws, user, lastCursorBroadcast: 0 });

      // Send initial state to newly connected client
      this.sendJson(ws, {
        type: 'init',
        selfId: id,
        self: user,
        users: this.getPublicUsers(),
        agentEntries: this.agentEntries.slice(0, 60),
      });

      // Notify everyone else
      this.broadcastExcept(id, {
        type: 'user:joined',
        user,
        onlineCount: this.clients.size,
      });

      // Also broadcast updated count to self
      this.sendJson(ws, {
        type: 'presence:count',
        onlineCount: this.clients.size,
      });

      ws.on('message', (raw) => {
        try {
          const text = raw.toString('utf8');
          if (text.length > 4096) return;
          const msg = JSON.parse(text) as Record<string, any>;
          this.handleClientMessage(id, msg);
        } catch {
          // ignore malformed messages
        }
      });

      ws.on('close', () => {
        this.clients.delete(id);
        this.broadcastAll({
          type: 'user:left',
          userId: id,
          onlineCount: this.clients.size,
        });
      });

      ws.on('error', () => {
        this.clients.delete(id);
      });
    });

    // Heartbeat & idle cleanup every 30s
    this.cleanupTimer = setInterval(() => {
      const now = Date.now();
      for (const [id, entry] of this.clients.entries()) {
        if (entry.ws.readyState !== WebSocket.OPEN || now - entry.user.lastSeen > 5 * 60_000) {
          try {
            entry.ws.close();
          } catch {
            // ignore
          }
          this.clients.delete(id);
          this.broadcastAll({
            type: 'user:left',
            userId: id,
            onlineCount: this.clients.size,
          });
        }
      }
    }, 30_000);
  }

  private handleClientMessage(clientId: string, msg: Record<string, any>) {
    const entry = this.clients.get(clientId);
    if (!entry) return;
    entry.user.lastSeen = Date.now();

    if (msg.type === 'cursor:move') {
      const now = Date.now();
      // Server-side throttle (25Hz max per client)
      if (now - entry.lastCursorBroadcast < 38) return;
      const x = Number(msg.x);
      const y = Number(msg.y);
      const visible = Boolean(msg.visible);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;

      entry.user.cursorX = Math.max(0, Math.min(1, x));
      entry.user.cursorY = Math.max(0, Math.min(1, y));
      entry.user.cursorVisible = visible;
      entry.lastCursorBroadcast = now;

      this.broadcastExcept(clientId, {
        type: 'cursor:move',
        userId: clientId,
        x: entry.user.cursorX,
        y: entry.user.cursorY,
        visible,
      });
      return;
    }

    if (msg.type === 'cursor:click') {
      const x = Number(msg.x);
      const y = Number(msg.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      const cx = Math.max(0, Math.min(1, x));
      const cy = Math.max(0, Math.min(1, y));
      entry.user.cursorX = cx;
      entry.user.cursorY = cy;
      entry.user.cursorVisible = true;
      this.broadcastExcept(clientId, {
        type: 'cursor:click',
        id: `clk_${Date.now()}_${crypto.randomBytes(2).toString('hex')}`,
        userId: clientId,
        displayName: entry.user.displayName,
        color: entry.user.color,
        x: cx,
        y: cy,
        ts: Date.now(),
      });
      return;
    }

    if (msg.type === 'user:identify') {
      const rawName = String(msg.displayName || '').trim().replace(/[<>\n\r]/g, '').slice(0, 32);
      const authType = msg.authType === 'telegram' || msg.authType === 'google' ? msg.authType : 'guest';
      if (rawName) {
        entry.user.displayName = rawName;
      }
      entry.user.authType = authType;
      this.broadcastAll({
        type: 'user:updated',
        user: entry.user,
      });
      return;
    }

    if (msg.type === 'ping') {
      this.sendJson(entry.ws, { type: 'pong', ts: Number(msg.ts) || Date.now() });
    }
  }

  public getPublicUsers(): LivePresenceUser[] {
    return Array.from(this.clients.values()).map((c) => c.user);
  }

  public getOnlineCount(): number {
    return this.clients.size;
  }

  public getRecentAgentEntries(limit: number = 60): AgentStreamEntry[] {
    return this.agentEntries.slice(0, limit);
  }

  public pushAgentEntry(entry: Omit<AgentStreamEntry, 'id' | 'timestamp'>): AgentStreamEntry {
    const full: AgentStreamEntry = {
      id: `ag_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`,
      timestamp: new Date().toISOString(),
      ...entry,
    };
    this.agentEntries.unshift(full);
    if (this.agentEntries.length > 100) {
      this.agentEntries = this.agentEntries.slice(0, 100);
    }
    this.broadcastAll({
      type: 'agent:entry',
      entry: full,
    });
    return full;
  }

  public updateAgentEntryMessage(id: string, message: string) {
    const target = this.agentEntries.find((e) => e.id === id);
    if (!target) return;
    target.message = message;
    this.broadcastAll({
      type: 'agent:entry_update',
      id,
      message,
    });
  }

  private sendJson(ws: WebSocket, payload: unknown) {
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify(payload));
      } catch {
        // ignore send errors
      }
    }
  }

  private broadcastAll(payload: unknown) {
    const encoded = JSON.stringify(payload);
    for (const c of this.clients.values()) {
      if (c.ws.readyState === WebSocket.OPEN) {
        try {
          c.ws.send(encoded);
        } catch {
          // ignore
        }
      }
    }
  }

  private broadcastExcept(skipId: string, payload: unknown) {
    const encoded = JSON.stringify(payload);
    for (const [id, c] of this.clients.entries()) {
      if (id !== skipId && c.ws.readyState === WebSocket.OPEN) {
        try {
          c.ws.send(encoded);
        } catch {
          // ignore
        }
      }
    }
  }

  public dispose() {
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    this.wss?.close();
  }
}

export const realtimeHub = new RealtimeHub();
