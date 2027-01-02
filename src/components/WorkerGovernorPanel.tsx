import React, { useEffect, useState } from 'react';
import { Activity, Cpu, Gauge, Pause, Play, RefreshCw, Trash2, Zap } from 'lucide-react';
import type { SchedulerStatus, WorkerPoolStatus } from '../types/index.ts';

interface WorkerGovernorPanelProps {
  initialStatus?: WorkerPoolStatus;
  schedulerStatus?: SchedulerStatus | null;
  onRefreshScheduler?: () => Promise<void> | void;
  onOpenMiniBrowser?: (url?: string) => void;
}

export const WorkerGovernorPanel: React.FC<WorkerGovernorPanelProps> = ({
  initialStatus,
  schedulerStatus,
  onRefreshScheduler,
  onOpenMiniBrowser,
}) => {
  const [poolStatus, setPoolStatus] = useState<WorkerPoolStatus | null>(
    initialStatus || schedulerStatus?.workerPool || null
  );
  const [loadingAction, setLoadingAction] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  const fetchTelemetry = async () => {
    try {
      const res = await fetch('/api/public/worker-pool/telemetry');
      if (res.ok) {
        const data = await res.json();
        if (data.status) setPoolStatus(data.status);
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    if (schedulerStatus?.workerPool) {
      setPoolStatus(schedulerStatus.workerPool);
    }
  }, [schedulerStatus]);

  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        void fetchTelemetry();
      }
    }, 20_000);
    return () => clearInterval(timer);
  }, []);

  const sendAction = async (payload: {
    action: 'concurrency' | 'governor' | 'pause' | 'resume' | 'drain';
    limit?: number;
    mode?: 'balanced' | 'turbo' | 'power_save';
  }) => {
    setLoadingAction(payload.action);
    setActionMessage(null);
    try {
      const res = await fetch('/api/public/worker-pool/action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Ошибка действия пула');
      if (data.status) setPoolStatus(data.status);
      setActionMessage('Настройки параллельного пула обновлены');
      setTimeout(() => setActionMessage(null), 3000);
      onRefreshScheduler?.();
    } catch (err: any) {
      setActionMessage(`Ошибка: ${err.message}`);
    } finally {
      setLoadingAction(null);
    }
  };

  const status = poolStatus || {
    concurrencyLimit: 8,
    activeWorkers: 0,
    highPriorityQueue: 0,
    backgroundQueue: 0,
    completedTasks: 0,
    failedTasks: 0,
    etagCacheHits: 0,
    averageTaskMs: 0,
    paused: false,
    throughputPerMin: 0,
    memoryRssMb: 0,
    adaptiveGovernorMode: 'balanced',
    activeHostLocks: 0,
  };

  return (
    <div className="notebook-card p-4 sm:p-5 space-y-4 font-notes text-sm text-[#002b80] relative overflow-hidden">
      {/* Title & Governor Mode Indicator */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#002b80]/20 pb-3">
        <div className="flex items-center gap-2">
          <Cpu className="w-4 h-4 text-[#002b80]" />
          <h3 className="font-handwriting text-xl sm:text-2xl font-bold text-[#002b80] leading-none">
            Диспетчер Потоков & Фоновых Задач
          </h3>
          <span className="font-mono text-xs px-2 py-0.5 rounded border border-[#002b80]/30 bg-white/60">
            {status.concurrencyLimit} потоков
          </span>
        </div>

        {/* Governor Mode Switcher */}
        <div className="flex items-center gap-1 text-xs">
          <span className="text-[#002b80]/70 mr-1 hidden sm:inline">Режим:</span>
          {(['balanced', 'turbo', 'power_save'] as const).map((mode) => (
            <button
              key={mode}
              onClick={() => sendAction({ action: 'governor', mode })}
              disabled={Boolean(loadingAction)}
              className={`px-2 py-0.5 rounded border cursor-pointer transition-all ${
                status.adaptiveGovernorMode === mode
                  ? 'bg-[#002b80] text-white border-[#002b80] font-bold shadow-sm'
                  : 'border-[#002b80]/40 text-[#002b80] hover:bg-[#002b80]/10'
              }`}
            >
              {mode === 'balanced' ? 'Сбалансир.' : mode === 'turbo' ? '⚡ Турбо' : 'Эко'}
            </button>
          ))}
        </div>
      </div>

      {actionMessage && (
        <div className="text-xs font-mono p-1.5 bg-blue-50 border border-blue-400 text-blue-800 rounded">
          {actionMessage}
        </div>
      )}

      {/* Real-time Metric Cards (Throughput, Memory, Cache Hits, Queues) */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-xs">
        <div className="p-2 border border-[#002b80]/20 bg-white/70 rounded">
          <span className="text-[#002b80]/60 block text-[10px]">Пропускная способность</span>
          <span className="font-bold text-sm text-[#002b80]">{status.throughputPerMin ?? 0}</span>
          <span className="text-[10px] text-[#002b80]/70 ml-1">задач/мин</span>
        </div>

        <div className="p-2 border border-[#002b80]/20 bg-white/70 rounded">
          <span className="text-[#002b80]/60 block text-[10px]">Память RSS процесса</span>
          <span className="font-bold text-sm text-[#002b80]">{status.memoryRssMb ?? 0}</span>
          <span className="text-[10px] text-[#002b80]/70 ml-1">МБ</span>
        </div>

        <div className="p-2 border border-[#002b80]/20 bg-white/70 rounded">
          <span className="text-[#002b80]/60 block text-[10px]">Экономия ETag / 304</span>
          <span className="font-bold text-sm text-emerald-700">{status.etagCacheHits}</span>
          <span className="text-[10px] text-[#002b80]/70 ml-1">хитов</span>
        </div>

        <div className="p-2 border border-[#002b80]/20 bg-white/70 rounded">
          <span className="text-[#002b80]/60 block text-[10px]">Очередь (High / BG)</span>
          <span className="font-bold text-sm text-[#002b80]">
            {status.highPriorityQueue} / {status.backgroundQueue}
          </span>
          <span className="text-[10px] text-[#002b80]/70 ml-1">в стеке</span>
        </div>
      </div>

      {/* Thread limit slider + Queue Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-[#002b80]/20">
        <div className="flex items-center gap-2">
          <span className="text-xs text-[#002b80]/80">Параллельность:</span>
          {[2, 4, 6, 8].map((lim) => (
            <button
              key={lim}
              onClick={() => sendAction({ action: 'concurrency', limit: lim })}
              disabled={Boolean(loadingAction)}
              className={`w-7 h-6 font-mono text-xs rounded border cursor-pointer ${
                status.concurrencyLimit === lim
                  ? 'bg-[#002b80] text-white font-bold'
                  : 'border-[#002b80]/40 text-[#002b80] hover:bg-[#002b80]/10'
              }`}
            >
              {lim}
            </button>
          ))}
          <span className="text-[11px] text-[#002b80]/60 hidden md:inline">потоков</span>
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {status.paused ? (
            <button
              onClick={() => sendAction({ action: 'resume' })}
              disabled={Boolean(loadingAction)}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs border border-emerald-600 text-emerald-700 bg-emerald-50 rounded hover:bg-emerald-100 cursor-pointer"
            >
              <Play className="w-3 h-3" />
              Возобновить очередь
            </button>
          ) : (
            <button
              onClick={() => sendAction({ action: 'pause' })}
              disabled={Boolean(loadingAction)}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs border border-amber-600 text-amber-800 bg-amber-50 rounded hover:bg-amber-100 cursor-pointer"
            >
              <Pause className="w-3 h-3" />
              Приостановить фоновые
            </button>
          )}

          <button
            onClick={() => sendAction({ action: 'drain' })}
            disabled={Boolean(loadingAction) || status.backgroundQueue === 0}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs border border-rose-500 text-rose-700 bg-rose-50 rounded hover:bg-rose-100 cursor-pointer disabled:opacity-40"
            title="Очистить фоновую очередь от скопившихся задач"
          >
            <Trash2 className="w-3 h-3" />
            Сброс очереди
          </button>

          {onOpenMiniBrowser && (
            <button
              onClick={() => onOpenMiniBrowser()}
              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs border border-[#002b80] text-[#002b80] rounded hover:bg-[#002b80]/10 cursor-pointer"
              title="Открыть встроенный мини-браузер"
            >
              <Zap className="w-3 h-3" />
              Мини-Браузер
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
