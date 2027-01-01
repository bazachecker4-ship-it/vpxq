import React from 'react';
import type { CursorRipple, CursorTrailPoint } from '../hooks/useRealtime';
import type { LivePresenceUser } from '../types';

interface Props {
  users: LivePresenceUser[];
  selfId: string | null;
  ripples?: CursorRipple[];
  trails?: Record<string, CursorTrailPoint[]>;
  enabled?: boolean;
}

/**
 * Renders live multiplayer ballpoint-pen cursors, subtle ink trails,
 * and click/tap ink ripples of other users connected over WebSocket.
 */
export const LiveCursors: React.FC<Props> = ({
  users,
  selfId,
  ripples = [],
  trails = {},
  enabled = true,
}) => {
  if (!enabled) return null;

  const remoteUsers = users.filter((u) => u.id !== selfId && u.cursorVisible);
  const hasRipples = ripples.length > 0;
  if (remoteUsers.length === 0 && !hasRipples) return null;

  return (
    <div className="pointer-events-none fixed inset-0 z-[60] overflow-hidden" aria-hidden="true">
      {/* Real-time fading ink trails for moving remote pens */}
      <svg className="fixed inset-0 w-full h-full" viewBox="0 0 100 100" preserveAspectRatio="none">
        {remoteUsers.map((user) => {
          const pts = trails[user.id];
          if (!pts || pts.length < 2) return null;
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
              strokeOpacity="0.42"
              vectorEffect="non-scaling-stroke"
              style={{ strokeWidth: '1.6px' }}
            />
          );
        })}
      </svg>

      {/* Live click/tap ink ripples from other connected users */}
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

      {/* Hand-drawn fountain/ballpoint pen nib cursors with transparent handwritten ink labels */}
      {remoteUsers.map((user) => {
        const leftPct = Math.max(0, Math.min(98, user.cursorX * 100));
        const topPct = Math.max(0, Math.min(98, user.cursorY * 100));
        const countryTag = user.countryCode && user.countryCode !== 'UNK' ? ` · ${user.countryCode}` : '';

        return (
          <div
            key={user.id}
            style={{
              transform: `translate3d(${leftPct}vw, ${topPct}vh, 0)`,
              transition: 'transform 60ms linear',
            }}
            className="fixed top-0 left-0 will-change-transform flex items-start"
          >
            {/* Hand-drawn pen pointer SVG */}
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

            {/* Transparent handwritten name tag straight on the paper (readable paper-halo text-shadow) */}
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
