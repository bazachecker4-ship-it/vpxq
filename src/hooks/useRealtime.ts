import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AgentStreamEntry, LivePresenceUser, PublicTunnelStatus } from '../types';

export interface CursorRipple {
  id: string;
  userId: string;
  clientId?: string;
  displayName: string;
  color: string;
  x: number;
  y: number;
  ts: number;
}

export interface CursorTrailPoint {
  x: number;
  y: number;
  ts: number;
}

export interface RealtimeState {
  connected: boolean;
  selfId: string | null;
  selfClientId: string;
  selfUser: LivePresenceUser | null;
  users: LivePresenceUser[];
  ripples: CursorRipple[];
  trails: Record<string, CursorTrailPoint[]>;
  onlineCount: number;
  agentEntries: AgentStreamEntry[];
  wsRttMs: number | null;
  tunnelStatus: PublicTunnelStatus | null;
  identify: (displayName: string, authType: 'guest' | 'telegram' | 'google', countryCode?: string) => void;
  sendPing: () => void;
  sendCursorWave: () => void;
}

const CLIENT_ID_KEY = 'nexus_client_id';

function getOrCreateClientId(): string {
  try {
    const existing = localStorage.getItem(CLIENT_ID_KEY);
    if (existing && /^[a-zA-Z0-9_-]{8,64}$/.test(existing)) {
      return existing;
    }
    const rand =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `cid_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`
        : `cid_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(CLIENT_ID_KEY, rand);
    return rand;
  } catch {
    return `cid_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
  }
}

export function useRealtime(): RealtimeState {
  const clientIdRef = useRef<string>(getOrCreateClientId());
  const [connected, setConnected] = useState(false);
  const [selfId, setSelfId] = useState<string | null>(null);
  const [selfUser, setSelfUser] = useState<LivePresenceUser | null>(null);
  const [usersMap, setUsersMap] = useState<Record<string, LivePresenceUser>>({});
  const [ripples, setRipples] = useState<CursorRipple[]>([]);
  const [trails, setTrails] = useState<Record<string, CursorTrailPoint[]>>({});
  const [onlineCount, setOnlineCount] = useState(1);
  const [agentEntries, setAgentEntries] = useState<AgentStreamEntry[]>([]);
  const [wsRttMs, setWsRttMs] = useState<number | null>(null);
  const [tunnelStatus, setTunnelStatus] = useState<PublicTunnelStatus | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimer = useRef<number | null>(null);
  const lastSendRef = useRef<number>(0);
  const lastCoordRef = useRef<{ x: number; y: number } | null>(null);
  const pendingIdentityRef = useRef<{
    displayName: string;
    authType: 'guest' | 'telegram' | 'google';
    countryCode?: string;
  } | null>(null);
  const disposedRef = useRef(false);

  const sendJson = useCallback((payload: unknown) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify(payload));
      } catch {
        // ignore closed socket race
      }
    }
  }, []);

  const identify = useCallback(
    (displayName: string, authType: 'guest' | 'telegram' | 'google', countryCode?: string) => {
      pendingIdentityRef.current = { displayName, authType, countryCode };
      sendJson({
        type: 'user:identify',
        clientId: clientIdRef.current,
        displayName,
        authType,
        countryCode,
      });
    },
    [sendJson]
  );

  const sendPing = useCallback(() => {
    sendJson({ type: 'ping', ts: Date.now() });
  }, [sendJson]);

  const sendCursorWave = useCallback(() => {
    sendJson({ type: 'cursor:click', x: 0.5, y: 0.25 });
  }, [sendJson]);

  useEffect(() => {
    disposedRef.current = false;
    let reconnectAttempt = 0;
    let onVisReconnect: (() => void) | null = null;

    const scheduleReconnect = () => {
      if (disposedRef.current) return;
      if (reconnectTimer.current) window.clearTimeout(reconnectTimer.current);
      if (onVisReconnect) {
        document.removeEventListener('visibilitychange', onVisReconnect);
        onVisReconnect = null;
      }
      if (document.visibilityState !== 'visible') {
        onVisReconnect = () => {
          if (document.visibilityState === 'visible') {
            if (onVisReconnect) {
              document.removeEventListener('visibilitychange', onVisReconnect);
              onVisReconnect = null;
            }
            scheduleReconnect();
          }
        };
        document.addEventListener('visibilitychange', onVisReconnect);
        return;
      }
      const delay = Math.min(30_000, 2500 * Math.pow(2, Math.min(reconnectAttempt, 4)));
      reconnectAttempt += 1;
      reconnectTimer.current = window.setTimeout(connect, delay);
    };

    const connect = () => {
      if (disposedRef.current) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/ws?clientId=${encodeURIComponent(clientIdRef.current)}`;

      let ws: WebSocket;
      try {
        ws = new WebSocket(url);
      } catch {
        scheduleReconnect();
        return;
      }

      wsRef.current = ws;

      ws.onopen = () => {
        reconnectAttempt = 0;
        setConnected(true);
        ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
        if (pendingIdentityRef.current) {
          ws.send(
            JSON.stringify({
              type: 'user:identify',
              clientId: clientIdRef.current,
              ...pendingIdentityRef.current,
            })
          );
        }
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(String(event.data));
          if (msg.type === 'init') {
            setSelfId(msg.selfId);
            setSelfUser(msg.self);
            const map: Record<string, LivePresenceUser> = {};
            for (const u of msg.users || []) {
              map[u.id] = u;
            }
            setUsersMap(map);
            setOnlineCount(Object.keys(map).length || 1);
            if (Array.isArray(msg.agentEntries)) {
              setAgentEntries(msg.agentEntries);
            }
          } else if (msg.type === 'presence:count') {
            if (typeof msg.onlineCount === 'number') setOnlineCount(Math.max(1, msg.onlineCount));
          } else if (msg.type === 'user:joined' && msg.user) {
            setUsersMap((prev) => {
              const next: Record<string, LivePresenceUser> = {};
              const incomingCid = msg.user.clientId;
              for (const [k, u] of Object.entries(prev)) {
                if (incomingCid && u.clientId === incomingCid && k !== msg.user.id) continue;
                next[k] = u;
              }
              next[msg.user.id] = msg.user;
              return next;
            });
            if (typeof msg.onlineCount === 'number') setOnlineCount(Math.max(1, msg.onlineCount));
          } else if (msg.type === 'user:left' && msg.userId) {
            setUsersMap((prev) => {
              if (!prev[msg.userId]) return prev;
              const next = { ...prev };
              delete next[msg.userId];
              return next;
            });
            setTrails((prev) => {
              if (!prev[msg.userId]) return prev;
              const next = { ...prev };
              delete next[msg.userId];
              return next;
            });
            if (typeof msg.onlineCount === 'number') setOnlineCount(Math.max(1, msg.onlineCount));
          } else if (msg.type === 'user:updated' && msg.user) {
            setUsersMap((prev) => {
              const next: Record<string, LivePresenceUser> = {};
              const incomingCid = msg.user.clientId;
              const incomingAuthKey =
                msg.user.authType !== 'guest'
                  ? `${msg.user.authType}:${String(msg.user.displayName || '').toLowerCase()}`
                  : null;
              for (const [k, u] of Object.entries(prev)) {
                if (k === msg.user.id) continue;
                if (incomingCid && u.clientId === incomingCid) continue;
                if (
                  incomingAuthKey &&
                  u.authType !== 'guest' &&
                  `${u.authType}:${String(u.displayName || '').toLowerCase()}` === incomingAuthKey
                ) {
                  continue;
                }
                next[k] = u;
              }
              next[msg.user.id] = msg.user;
              return next;
            });
            setSelfUser((prev) => (prev && prev.id === msg.user.id ? msg.user : prev));
          } else if (msg.type === 'cursor:move' && msg.userId) {
            const now = Date.now();
            setUsersMap((prev) => {
              const existing = prev[msg.userId];
              if (!existing) return prev;
              const nextVisible = Boolean(msg.visible);
              const nextActive = msg.isActive !== undefined ? Boolean(msg.isActive) : nextVisible;
              const nextHasMoved = msg.hasMoved !== undefined ? Boolean(msg.hasMoved) : existing.hasMoved || nextVisible;
              const nextLastMove = Number(msg.lastMoveAt) || (nextVisible ? now : existing.lastMoveAt || 0);
              return {
                ...prev,
                [msg.userId]: {
                  ...existing,
                  cursorX: Number(msg.x ?? existing.cursorX),
                  cursorY: Number(msg.y ?? existing.cursorY),
                  cursorVisible: nextVisible,
                  isActive: nextActive,
                  hasMoved: nextHasMoved,
                  lastMoveAt: nextLastMove,
                  lastSeen: now,
                },
              };
            });
            if (msg.visible) {
              setTrails((prev) => {
                const existing = (prev[msg.userId] || []).filter((p) => now - p.ts < 2200);
                const nextPts = [...existing, { x: msg.x, y: msg.y, ts: now }].slice(-7);
                return { ...prev, [msg.userId]: nextPts };
              });
            } else {
              setTrails((prev) => {
                if (!prev[msg.userId]) return prev;
                const next = { ...prev };
                delete next[msg.userId];
                return next;
              });
            }
          } else if (msg.type === 'cursor:click' && msg.id && msg.userId) {
            if (msg.clientId && msg.clientId === clientIdRef.current) return;
            const ripple: CursorRipple = {
              id: msg.id,
              userId: msg.userId,
              clientId: msg.clientId,
              displayName: String(msg.displayName || 'Гость'),
              color: String(msg.color || '#174A83'),
              x: Number(msg.x) || 0.5,
              y: Number(msg.y) || 0.5,
              ts: Number(msg.ts) || Date.now(),
            };
            setRipples((prev) => [...prev.slice(-12), ripple]);
            window.setTimeout(() => {
              setRipples((prev) => prev.filter((r) => r.id !== ripple.id));
            }, 950);
          } else if (msg.type === 'agent:entry' && msg.entry) {
            setAgentEntries((prev) => {
              if (prev.some((e) => e.id === msg.entry.id)) return prev;
              return [msg.entry, ...prev].slice(0, 100);
            });
          } else if (msg.type === 'agent:entry_update' && msg.id) {
            setAgentEntries((prev) =>
              prev.map((e) => (e.id === msg.id ? { ...e, message: msg.message } : e))
            );
          } else if (msg.type === 'tunnel:updated' && msg.tunnel) {
            setTunnelStatus(msg.tunnel as PublicTunnelStatus);
          } else if (msg.type === 'pong' && msg.ts) {
            const rtt = Math.max(1, Date.now() - Number(msg.ts));
            setWsRttMs(rtt);
          }
        } catch {
          // ignore malformed frames
        }
      };

      ws.onclose = (ev) => {
        setConnected(false);
        // If replaced by a newer tab of the same user, do not fight for reconnect
        if (ev.code === 4000) return;
        scheduleReconnect();
      };

      ws.onerror = () => {
        if (ws.readyState === WebSocket.OPEN) {
          try {
            ws.close();
          } catch {
            // ignore
          }
        }
      };
    };

    connect();

    const emitMove = (clientX: number, clientY: number) => {
      if (document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastSendRef.current < 48) return; // ~20Hz max
      const w = window.innerWidth || 1;
      const h = window.innerHeight || 1;
      const nx = clientX / w;
      const ny = clientY / h;
      const prev = lastCoordRef.current;
      if (prev && Math.abs(prev.x - nx) < 0.0015 && Math.abs(prev.y - ny) < 0.0015) return;
      lastCoordRef.current = { x: nx, y: ny };
      lastSendRef.current = now;
      sendJson({
        type: 'cursor:move',
        x: nx,
        y: ny,
        visible: true,
      });
    };

    const emitHidden = () => {
      lastCoordRef.current = null;
      sendJson({ type: 'cursor:move', x: 0, y: 0, visible: false });
    };

    const handlePointerMove = (e: PointerEvent) => {
      emitMove(e.clientX, e.clientY);
    };

    const handlePointerDown = (e: PointerEvent) => {
      if (document.visibilityState !== 'visible') return;
      const w = window.innerWidth || 1;
      const h = window.innerHeight || 1;
      sendJson({
        type: 'cursor:click',
        x: e.clientX / w,
        y: e.clientY / h,
      });
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') emitHidden();
    };

    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    window.addEventListener('pointerdown', handlePointerDown, { passive: true });
    document.addEventListener('mouseleave', emitHidden);
    window.addEventListener('blur', emitHidden);
    window.addEventListener('pagehide', emitHidden);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    // Prune expired ink trails cleanly
    const trailCleaner = window.setInterval(() => {
      const now = Date.now();
      setTrails((prev) => {
        let changed = false;
        const next: Record<string, CursorTrailPoint[]> = {};
        for (const [uid, pts] of Object.entries(prev)) {
          const fresh = pts.filter((p) => now - p.ts < 2200);
          if (fresh.length > 0) next[uid] = fresh;
          if (fresh.length !== pts.length) changed = true;
        }
        return changed ? next : prev;
      });
    }, 1000);

    return () => {
      disposedRef.current = true;
      window.clearInterval(trailCleaner);
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('mouseleave', emitHidden);
      window.removeEventListener('blur', emitHidden);
      window.removeEventListener('pagehide', emitHidden);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (onVisReconnect) {
        document.removeEventListener('visibilitychange', onVisReconnect);
        onVisReconnect = null;
      }
      if (reconnectTimer.current) window.clearTimeout(reconnectTimer.current);
      if (wsRef.current) {
        const ws = wsRef.current;
        wsRef.current = null;
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        try {
          if (ws.readyState === WebSocket.OPEN) {
            ws.close();
          } else if (ws.readyState === WebSocket.CONNECTING) {
            ws.onopen = () => {
              try {
                ws.close();
              } catch {
                // ignore
              }
            };
          }
        } catch {
          // ignore
        }
      }
    };
  }, [sendJson]);

  // Deduplicated unique user list (defense in depth against overlapping reconnects)
  const users = useMemo(() => {
    const byKey = new Map<string, LivePresenceUser>();
    for (const u of Object.values(usersMap)) {
      const key =
        u.authType !== 'guest'
          ? `${u.authType}:${String(u.displayName || '').toLowerCase()}`
          : u.clientId || u.id;
      const prev = byKey.get(key);
      if (!prev || (u.lastSeen || 0) >= (prev.lastSeen || 0)) {
        byKey.set(key, u);
      }
    }
    return Array.from(byKey.values());
  }, [usersMap]);

  return {
    connected,
    selfId,
    selfClientId: clientIdRef.current,
    selfUser,
    users,
    ripples,
    trails,
    onlineCount: Math.max(onlineCount, users.length || 1),
    agentEntries,
    wsRttMs,
    tunnelStatus,
    identify,
    sendPing,
    sendCursorWave,
  };
}
