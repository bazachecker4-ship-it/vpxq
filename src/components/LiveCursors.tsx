import React, { useEffect, useMemo, useState } from 'react';
import type { CursorRipple, CursorTrailPoint } from '../hooks/useRealtime';
import type { LivePresenceUser } from '../types';

interface Props {
  users: LivePresenceUser[];
  selfId: string | null;
  selfClientId?: string;
  ripples?: CursorRipple[];
  trails?: Record<string, CursorTrailPoint[]>;
  enabled?: boolean;
}

const CURSOR_FADE_START_MS = 6_000;
const CURSOR_HIDE_AFTER_MS = 10_000;

/**
 * Renders live multiplayer ballpoint-pen cursors, subtle fading ink trails,
 * and click/tap ink ripples of ACTIVE, deduplicated remote users.
 */
export const LiveCursors: React.FC<Props> = ({
  users,
  selfId,
  selfClientId,
  ripples = [],
  trails = {},
  enabled = true,
}) => {
  const [nowTs, setNowTs] = useState(() => Date.now());

  // Tick every 1s only when there is at least one visible remote cursor so idle cursors fade out cleanly
  const hasAnyCandidate = users.some(
    (u) => u.id !== selfId && (!selfClientId || u.clientId !== selfClientId) && u.cursorVisible && u.hasMoved !== false
  );

  useEffect(() => {
    if (!enabled || !hasAnyCandidate) return;
    const t = window.setInterval(() => setNowTs(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [enabled, hasAnyCandidate]);

  const remoteUsers = useMemo(() => {
    if (!enabled) return [];
    const byKey = new Map<string, LivePresenceUser>();
    for (const u of users) {
      if (u.id === selfId) continue;
      if (selfClientId && u.clientId === selfClientId) continue;
      if (!u.cursorVisible || u.isActive === false || u.hasMoved === false) continue;
      const lastMove = u.lastMoveAt || u.lastSeen || 0;
      if (nowTs - lastMove > CURSOR_HIDE_AFTER_MS) continue;

      const dedupKey =
        u.authType !== 'guest'
          ? `${u.authType}:${String(u.displayName || '').toLowerCase()}`
          : u.clientId || u.id;
      const prev = byKey.get(dedupKey);
      if (!prev || (u.lastMoveAt || u.lastSeen || 0) >= (prev.lastMoveAt || prev.lastSeen || 0)) {
        byKey.set(dedupKey, u);
      }
    }
    return Array.from(byKey.values());
  }, [enabled, users, selfId, selfClientId, nowTs]);

  if (!enabled) return null;
  const hasRipples = ripples.length > 0;
  if (remoteUsers.length === 0 && !hasRipples) return null;

  return (
    <div className="pointer-events-none fixed inset-0 z-[60] overflow-hidden" aria-hidden="true">
      {/* Real-time fading ink trails for actively moving remote pens */}
      <svg className="fixed inset-0 w-full h-full" viewBox="0 0 100 100" preserveAspectRatio="none">
        {remoteUsers.map((user) => {
          const pts = (trails[user.id] || []).filter((p) => nowTs - p.ts < 2200);
          if (pts.length < 2) return null;
          const d = pts
            .map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${(p.x * 100).toFixed(2)} ${(p.y * 100).toFixed(2)}`)
            .join(' ');
          return (
            <path
              key={`trail_${user.id}`}
              d={d}
              fill="none"
              stroke={user.color}
              strokeWidth="0.32"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeOpacity="0.4"
              vectorEffect="non-scaling-stroke"
              style={{ strokeWidth: '1.6px' }}
            />
          );
        })}
      </svg>

      {/* Live click/tap ink ripples from other active users */}
      {ripples.map((r) => (
        <div
          key={r.id}
          style={{
            left: `${Math.max(1, Math.min(99, r.x * 100))}vw`,
            top: `${Math.max(1, Math.min(99, r.y * 100))}vh`,
            borderColor: r.color,
          }}
          className="fixed -translate-x-1/2 -translate-y-1/2 w-8 h-8 rounded-full border-2 cursor-ink-ripple"
        />
      ))}

      {/* Hand-drawn fountain/ballpoint pen nib cursors with idle fade-out */}
      {remoteUsers.map((user) => {
        const leftPct = Math.max(0, Math.min(98, user.cursorX * 100));
        const topPct = Math.max(0, Math.min(98, user.cursorY * 100));
        const countryTag = user.countryCode && user.countryCode !== 'UNK' ? ` · ${user.countryCode}` : '';
        const idleMs = Math.max(0, nowTs - (user.lastMoveAt || user.lastSeen || nowTs));
        const opacity =
          idleMs <= CURSOR_FADE_START_MS
            ? 1
            : Math.max(0, 1 - (idleMs - CURSOR_FADE_START_MS) / (CURSOR_HIDE_AFTER_MS - CURSOR_FADE_START_MS));

        return (
          <div
            key={user.clientId || user.id}
            style={{
              transform: `translate3d(${leftPct}vw, ${topPct}vh, 0)`,
              transition: 'transform 60ms linear, opacity 400ms ease',
              opacity,
            }}
            className="fixed top-0 left-0 will-change-transform flex items-start"
          >
            <svg
              width="24"
              height="24"
              viewBox="0 0 28 28"
              fill="none"
              className="-translate-x-1 -translate-y-1 shrink-0"
              style={{ mixBlendMode: 'multiply' }}
            >
              <path
                d="M3 3 L12 23 L14.5 14.5 L23 12 Z"
                fill={user.color}
                fillOpacity="0.22"
                stroke={user.color}
                strokeWidth="2"
                strokeLinejoin="round"
                strokeLinecap="round"
              />
              <circle cx="3.5" cy="3.5" r="2" fill={user.color} />
            </svg>

            <div
              style={{
                color: user.color,
                borderColor: `${user.color}88`,
                textShadow: '0 0 4px #F4EBD8, 0 0 7px #F4EBD8',
              }}
              className="ml-0.5 mt-2 px-1.5 py-0.5 border-b border-dashed font-notes text-xs font-bold leading-none whitespace-nowrap flex items-center gap-1"
            >
              <span>{user.displayName}</span>
              {countryTag && <span className="opacity-80 text-[10px]">{countryTag}</span>}
              {user.authType === 'telegram' && <span className="opacity-90 text-[10px]">TG</span>}
            </div>
          </div>
        );
      })}
    </div>
  );
};
