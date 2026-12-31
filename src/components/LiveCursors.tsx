import React from 'react';
import type { LivePresenceUser } from '../types';

interface Props {
  users: LivePresenceUser[];
  selfId: string | null;
}

/**
 * Renders live multiplayer cursors of every other visitor currently connected
 * to the page over WebSocket. Pointer-events are disabled so clicks pass through.
 */
export const LiveCursors: React.FC<Props> = ({ users, selfId }) => {
  const remoteUsers = users.filter((u) => u.id !== selfId && u.cursorVisible);

  if (remoteUsers.length === 0) return null;

  return (
    <div className="pointer-events-none fixed inset-0 z-[60] overflow-hidden" aria-hidden="true">
      {remoteUsers.map((user) => {
        const leftPct = Math.max(0, Math.min(99, user.cursorX * 100));
        const topPct = Math.max(0, Math.min(99, user.cursorY * 100));
        const countryTag = user.countryCode && user.countryCode !== 'UNK' ? ` · ${user.countryCode}` : '';

        return (
          <div
            key={user.id}
            style={{
              transform: `translate3d(${leftPct}vw, ${topPct}vh, 0)`,
              transition: 'transform 65ms linear',
            }}
            className="fixed top-0 left-0 will-change-transform"
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill={user.color}
              stroke="#F4EBD8"
              strokeWidth="1.8"
              strokeLinejoin="round"
              className="drop-shadow-sm -translate-x-0.5 -translate-y-0.5"
            >
              <path d="M4 3 L20 11 L12 13 L9 21 Z" />
            </svg>
            <div
              style={{ backgroundColor: user.color }}
              className="ml-3 -mt-1 px-2 py-0.5 rounded-sm text-[10px] font-mono text-[#F4EBD8] whitespace-nowrap shadow-sm flex items-center gap-1"
            >
              <span>{user.displayName}</span>
              {countryTag && <span className="opacity-80">{countryTag}</span>}
              {user.authType === 'telegram' && <span className="opacity-90">TG</span>}
            </div>
          </div>
        );
      })}
    </div>
  );
};
