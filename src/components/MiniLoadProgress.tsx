import React, { useEffect, useState } from 'react';
import { usePreloadProgress } from '../lib/lazyPreload';

export const MiniLoadProgress: React.FC = () => {
  const progress = usePreloadProgress();
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    if (!progress.done) {
      setHidden(false);
      return;
    }
    const timer = window.setTimeout(() => setHidden(true), 1100);
    return () => window.clearTimeout(timer);
  }, [progress.done]);

  if (progress.total === 0 || hidden) return null;

  return (
    <div
      className={`fixed top-0 inset-x-0 z-50 pointer-events-none transition-opacity duration-500 ${
        progress.done ? 'opacity-0' : 'opacity-100'
      }`}
      aria-live="polite"
      aria-label={`Фоновая дозагрузка модулей: ${progress.percent}%`}
    >
      <div className="h-[3px] w-full bg-[#174A83]/12 overflow-hidden">
        <div
          className="h-full transition-all duration-300 ease-out"
          style={{
            width: `${Math.max(4, Math.min(100, progress.percent))}%`,
            backgroundColor: progress.done ? '#397A55' : '#174A83',
          }}
        />
      </div>
      <div className="flex justify-end px-2 sm:px-4 pt-0.5">
        <span className="font-mono text-[9px] sm:text-[10px] text-[#174A83]/85 bg-[#F4EBD8]/88 border border-dashed border-[#174A83]/30 rounded px-1.5 py-0.5 tabular-nums whitespace-nowrap max-w-[92vw] truncate">
          {progress.done
            ? `Модули готовы (${progress.loaded}/${progress.total})`
            : `Дозагрузка: ${progress.activeLabel || '…'} · ${progress.loaded}/${progress.total} (${progress.percent}%)`}
        </span>
      </div>
    </div>
  );
};
