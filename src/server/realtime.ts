import crypto from 'crypto';
import type { IncomingMessage, Server as HttpServer } from 'http';
import { WebSocket, WebSocketServer } from 'ws';

export interface LivePresenceUser {
  id: string;
  clientId: string;
  displayName: string;
  authType: 'guest' | 'telegram' | 'google';
  countryCode: string;
  countryName: string;
  color: string;
  cursorX: number; // normalized 0..1
  cursorY: number; // normalized 0..1
  cursorVisible: boolean;
  hasMoved: boolean;
  isActive: boolean;
  lastMoveAt: number;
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

export const COUNTRY_NAMES: Record<string, string> = {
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
  HK: 'Гонконг',
};

const CURSOR_IDLE_HIDE_MS = 10_000; // Hide remote cursor after 10s of inactivity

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

function sanitizeClientId(raw: unknown): string {
  const s = String(raw || '').trim();
  if (/^[a-zA-Z0-9_-]{8,64}$/.test(s)) return s;
  return `cid_${crypto.randomBytes(6).toString('hex')}`;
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
      const reqUrl = new URL(req.url || '/ws', 'http://localhost');
      const clientId = sanitizeClientId(reqUrl.searchParams.get('clientId'));
      const id = `u_${crypto.randomBytes(6).toString('hex')}`;
      const shortTag = clientId.replace(/[^a-zA-Z0-9]/g, '').slice(-4).toUpperCase() || id.slice(2, 6).toUpperCase();
      const geo = detectClientCountryFromHeaders(req.headers);

      // Deduplicate: close any previous active socket from the exact same browser clientId
      let existingColor: string | null = null;
      for (const [oldId, oldEntry] of this.clients.entries()) {
        if (oldEntry.user.clientId === clientId) {
          existingColor = oldEntry.user.color;
          this.clients.delete(oldId);
          try {
            oldEntry.ws.close(4000, 'replaced_by_new_tab');
          } catch {
            // ignore
          }
          this.broadcastExcept(id, {
            type: 'user:left',
            userId: oldId,
            onlineCount: this.getOnlineCount(),
          });
        }
      }

      const color = existingColor || CURSOR_PALETTE[this.colorIndex++ % CURSOR_PALETTE.length];
      const now = Date.now();

      const user: LivePresenceUser = {
        id,
        clientId,
        displayName: `Гость-${shortTag}`,
        authType: 'guest',
        countryCode: geo.countryCode,
        countryName: geo.countryName,
        color,
        cursorX: 0.5,
        cursorY: 0.5,
        cursorVisible: false,
        hasMoved: false,
        isActive: true,
        lastMoveAt: 0,
        lastSeen: now,
      };

      this.clients.set(id, { ws, user, lastCursorBroadcast: 0 });

      // Send initial state to newly connected client
      this.sendJson(ws, {
        type: 'init',
        selfId: id,
        selfClientId: clientId,
        self: user,
        users: this.getPublicUsers(),
        agentEntries: this.agentEntries.slice(0, 60),
      });

      // Notify everyone else
      this.broadcastExcept(id, {
        type: 'user:joined',
        user,
        onlineCount: this.getOnlineCount(),
      });

      // Broadcast accurate deduplicated online count to self
      this.sendJson(ws, {
        type: 'presence:count',
        onlineCount: this.getOnlineCount(),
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

      const removeClient = () => {
        const current = this.clients.get(id);
        if (!current || current.ws !== ws) return;
        this.clients.delete(id);
        this.broadcastAll({
          type: 'user:left',
          userId: id,
          onlineCount: this.getOnlineCount(),
        });
      };

      ws.on('close', removeClient);
      ws.on('error', removeClient);
    });

    // Heartbeat, idle-cursor suppression & dead-socket cleanup every 5s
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
            onlineCount: this.getOnlineCount(),
          });
          continue;
        }
        // Automatically mark idle cursors invisible so inactive users disappear cleanly
        if (entry.user.cursorVisible && now - entry.user.lastMoveAt > CURSOR_IDLE_HIDE_MS) {
          entry.user.cursorVisible = false;
          entry.user.isActive = false;
          this.broadcastExcept(id, {
            type: 'cursor:move',
            userId: id,
            x: entry.user.cursorX,
            y: entry.user.cursorY,
            visible: false,
            isActive: false,
            hasMoved: entry.user.hasMoved,
            lastMoveAt: entry.user.lastMoveAt,
          });
        }
      }
    }, 5_000);
  }

  private handleClientMessage(socketId: string, msg: Record<string, any>) {
    const entry = this.clients.get(socketId);
    if (!entry) return;
    const now = Date.now();
    entry.user.lastSeen = now;

    if (msg.type === 'cursor:move') {
      const visible = Boolean(msg.visible);
      // Always allow immediate hide events; throttle visible moves to ~25Hz
      if (visible && now - entry.lastCursorBroadcast < 38) return;

      const x = Number(msg.x);
      const y = Number(msg.y);
      if (visible && (!Number.isFinite(x) || !Number.isFinite(y))) return;

      if (visible) {
        entry.user.cursorX = Math.max(0, Math.min(1, x));
        entry.user.cursorY = Math.max(0, Math.min(1, y));
        entry.user.hasMoved = true;
        entry.user.isActive = true;
        entry.user.lastMoveAt = now;
      } else {
        entry.user.isActive = false;
      }
      entry.user.cursorVisible = visible;
      entry.lastCursorBroadcast = now;

      this.broadcastExcept(socketId, {
        type: 'cursor:move',
        userId: socketId,
        x: entry.user.cursorX,
        y: entry.user.cursorY,
        visible,
        isActive: entry.user.isActive,
        hasMoved: entry.user.hasMoved,
        lastMoveAt: entry.user.lastMoveAt,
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
      entry.user.hasMoved = true;
      entry.user.isActive = true;
      entry.user.lastMoveAt = now;
      entry.user.cursorVisible = true;
      this.broadcastExcept(socketId, {
        type: 'cursor:click',
        id: `clk_${now}_${crypto.randomBytes(2).toString('hex')}`,
        userId: socketId,
        clientId: entry.user.clientId,
        displayName: entry.user.displayName,
        color: entry.user.color,
        x: cx,
        y: cy,
        ts: now,
      });
      return;
    }

    if (msg.type === 'user:identify') {
      const rawName = String(msg.displayName || '').trim().replace(/[<>\n\r]/g, '').slice(0, 32);
      const authType = msg.authType === 'telegram' || msg.authType === 'google' ? msg.authType : 'guest';
      const rawCountry = String(msg.countryCode || '').trim().toUpperCase();
      if (rawName) {
        entry.user.displayName = rawName;
      }
      entry.user.authType = authType;
      if (/^[A-Z]{2}$/.test(rawCountry) && rawCountry !== 'XX') {
        entry.user.countryCode = rawCountry;
        entry.user.countryName = COUNTRY_NAMES[rawCountry] || rawCountry;
      }
      if (typeof msg.clientId === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(msg.clientId)) {
        const nextCid = msg.clientId;
        if (nextCid !== entry.user.clientId) {
          for (const [oldId, oldEntry] of this.clients.entries()) {
            if (oldId !== socketId && oldEntry.user.clientId === nextCid) {
              this.clients.delete(oldId);
              try {
                oldEntry.ws.close(4000, 'replaced_by_new_tab');
              } catch {
                // ignore
              }
              this.broadcastAll({
                type: 'user:left',
                userId: oldId,
                onlineCount: this.getOnlineCount(),
              });
            }
          }
          entry.user.clientId = nextCid;
        }
      }

      // Deduplicate authenticated users with identical non-guest name+authType across tabs
      if (authType !== 'guest' && entry.user.displayName) {
        const authKey = `${authType}:${entry.user.displayName.toLowerCase()}`;
        for (const [otherId, otherEntry] of this.clients.entries()) {
          if (otherId === socketId) continue;
          const otherKey = `${otherEntry.user.authType}:${otherEntry.user.displayName.toLowerCase()}`;
          if (otherEntry.user.authType !== 'guest' && otherKey === authKey) {
            this.clients.delete(otherId);
            try {
              otherEntry.ws.close(4000, 'replaced_by_same_account');
            } catch {
              // ignore
            }
            this.broadcastAll({
              type: 'user:left',
              userId: otherId,
              onlineCount: this.getOnlineCount(),
            });
          }
        }
      }

      this.broadcastAll({
        type: 'user:updated',
        user: entry.user,
      });
      this.broadcastAll({
        type: 'presence:count',
        onlineCount: this.getOnlineCount(),
      });
      return;
    }

    if (msg.type === 'ping') {
      this.sendJson(entry.ws, { type: 'pong', ts: Number(msg.ts) || now });
    }
  }

  public getPublicUsers(): LivePresenceUser[] {
    const byKey = new Map<string, LivePresenceUser>();
    for (const { user } of this.clients.values()) {
      const key = user.authType !== 'guest' ? `${user.authType}:${user.displayName.toLowerCase()}` : user.clientId;
      const prev = byKey.get(key);
      if (!prev || user.lastSeen >= prev.lastSeen) {
        byKey.set(key, user);
      }
    }
    return Array.from(byKey.values());
  }

  public getOnlineCount(): number {
    return this.getPublicUsers().length;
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

  public broadcastTunnelStatus(tunnel: unknown) {
    this.broadcastAll({
      type: 'tunnel:updated',
      tunnel,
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
