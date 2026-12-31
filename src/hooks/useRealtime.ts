import { useCallback, useEffect, useRef, useState } from 'react';
import type { AgentStreamEntry, LivePresenceUser } from '../types';

export interface RealtimeState {
  connected: boolean;
  selfId: string | null;
  selfUser: LivePresenceUser | null;
  users: LivePresenceUser[];
  onlineCount: number;
  agentEntries: AgentStreamEntry[];
  wsRttMs: number | null;
  identify: (displayName: string, authType: 'guest' | 'telegram' | 'google') => void;
  sendPing: () => void;
}

export function useRealtime(): RealtimeState {
  const [connected, setConnected] = useState(false);
  const [selfId, setSelfId] = useState<string | null>(null);
  const [selfUser, setSelfUser] = useState<LivePresenceUser | null>(null);
  const [usersMap, setUsersMap] = useState<Record<string, LivePresenceUser>>({});
  const [onlineCount, setOnlineCount] = useState(1);
  const [agentEntries, setAgentEntries] = useState<AgentStreamEntry[]>([]);
  const [wsRttMs, setWsRttMs] = useState<number | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimer = useRef<number | null>(null);
  const lastSendRef = useRef<number>(0);
  const pendingIdentityRef = useRef<{ displayName: string; authType: 'guest' | 'telegram' | 'google' } | null>(null);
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
    (displayName: string, authType: 'guest' | 'telegram' | 'google') => {
      pendingIdentityRef.current = { displayName, authType };
      sendJson({ type: 'user:identify', displayName, authType });
    },
    [sendJson]
  );

  const sendPing = useCallback(() => {
    sendJson({ type: 'ping', ts: Date.now() });
  }, [sendJson]);

  useEffect(() => {
    disposedRef.current = false;

    const connect = () => {
      if (disposedRef.current) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/ws`;

      let ws: WebSocket;
      try {
        ws = new WebSocket(url);
      } catch {
        reconnectTimer.current = window.setTimeout(connect, 2500);
        return;
      }

      wsRef.current = ws;

      ws.onopen = () => {
        setConnected(true);
        ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
        if (pendingIdentityRef.current) {
          ws.send(
            JSON.stringify({
              type: 'user:identify',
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
            if (typeof msg.onlineCount === 'number') setOnlineCount(msg.onlineCount);
          } else if (msg.type === 'user:joined' && msg.user) {
            setUsersMap((prev) => ({ ...prev, [msg.user.id]: msg.user }));
            if (typeof msg.onlineCount === 'number') setOnlineCount(msg.onlineCount);
          } else if (msg.type === 'user:left' && msg.userId) {
            setUsersMap((prev) => {
              const next = { ...prev };
              delete next[msg.userId];
              return next;
            });
            if (typeof msg.onlineCount === 'number') setOnlineCount(msg.onlineCount);
          } else if (msg.type === 'user:updated' && msg.user) {
            setUsersMap((prev) => ({ ...prev, [msg.user.id]: msg.user }));
            setSelfUser((prev) => (prev && prev.id === msg.user.id ? msg.user : prev));
          } else if (msg.type === 'cursor:move' && msg.userId) {
            setUsersMap((prev) => {
              const existing = prev[msg.userId];
              if (!existing) return prev;
              return {
                ...prev,
                [msg.userId]: {
                  ...existing,
                  cursorX: msg.x,
                  cursorY: msg.y,
                  cursorVisible: Boolean(msg.visible),
                  lastSeen: Date.now(),
                },
              };
            });
          } else if (msg.type === 'agent:entry' && msg.entry) {
            setAgentEntries((prev) => {
              if (prev.some((e) => e.id === msg.entry.id)) return prev;
              return [msg.entry, ...prev].slice(0, 100);
            });
          } else if (msg.type === 'agent:entry_update' && msg.id) {
            setAgentEntries((prev) =>
              prev.map((e) => (e.id === msg.id ? { ...e, message: msg.message } : e))
            );
          } else if (msg.type === 'pong' && msg.ts) {
            const rtt = Math.max(1, Date.now() - Number(msg.ts));
            setWsRttMs(rtt);
          }
        } catch {
          // ignore malformed frames
        }
      };

      ws.onclose = () => {
        setConnected(false);
        if (!disposedRef.current) {
          reconnectTimer.current = window.setTimeout(connect, 2500);
        }
      };

      ws.onerror = () => {
        try {
          ws.close();
        } catch {
          // ignore
        }
      };
    };

    connect();

    const handlePointerMove = (e: PointerEvent) => {
      const now = Date.now();
      if (now - lastSendRef.current < 45) return; // ~22Hz max
      lastSendRef.current = now;
      const w = window.innerWidth || 1;
      const h = window.innerHeight || 1;
      sendJson({
        type: 'cursor:move',
        x: e.clientX / w,
        y: e.clientY / h,
        visible: true,
      });
    };

    const handleMouseLeave = () => {
      sendJson({ type: 'cursor:move', x: 0, y: 0, visible: false });
    };

    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    document.addEventListener('mouseleave', handleMouseLeave);

    return () => {
      disposedRef.current = true;
      window.removeEventListener('pointermove', handlePointerMove);
      document.removeEventListener('mouseleave', handleMouseLeave);
      if (reconnectTimer.current) window.clearTimeout(reconnectTimer.current);
      if (wsRef.current) {
        try {
          wsRef.current.close();
        } catch {
          // ignore
        }
      }
    };
  }, [sendJson]);

  const users = Object.values(usersMap);

  return {
    connected,
    selfId,
    selfUser,
    users,
    onlineCount,
    agentEntries,
    wsRttMs,
    identify,
    sendPing,
  };
}
