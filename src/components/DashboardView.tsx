import React from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Activity, ArrowRight, Cpu, Pause, Play, RefreshCw, ShieldCheck, Trash2, Zap } from 'lucide-react';
import type { MonitoringEvent, QuarantineItem, SchedulerStatus, Source, VpnNode } from '../types';
import { CircuitDrawn } from './NotebookSketch';

interface Props {
  sources: Source[];
  nodes: VpnNode[];
  quarantineItems: QuarantineItem[];
  events: MonitoringEvent[];
  scheduler: SchedulerStatus | null;
  healthStatus: {
    status: string;
    uptimeSeconds?: number;
    geminiConfigured?: boolean;
    backgroundWorkersConfigured?: boolean;
  } | null;
  isAdmin: boolean;
  onRefresh: () => void;
  onNavigate: (tab: string) => void;
  onSchedulerAction?: (action: 'start' | 'stop' | 'run-now') => Promise<void>;
  onWorkerPoolAction?: (action: 'pause-queue' | 'resume-queue' | 'drain-queue' | 'concurrency', limit?: number) => Promise<void>;
}

export const DashboardView: React.FC<Props> = ({
  sources,
  nodes,
  quarantineItems,
  events,
  scheduler,
  healthStatus,
  isAdmin,
  onRefresh,
  onNavigate,
  onSchedulerAction,
  onWorkerPoolAction,
}) => {
  const [schedBusy, setSchedBusy] = React.useState(false);

  const triggerSched = async (action: 'start' | 'stop' | 'run-now') => {
    if (!onSchedulerAction || !isAdmin) return;
    setSchedBusy(true);
    try {
      await onSchedulerAction(action);
    } finally {
      setSchedBusy(false);
    }
  };

  const triggerQueue = async (
    action: 'pause-queue' | 'resume-queue' | 'drain-queue' | 'concurrency',
    limit?: number
  ) => {
    if (!onWorkerPoolAction || !isAdmin) return;
    setSchedBusy(true);
    try {
      await onWorkerPoolAction(action, limit);
    } finally {
      setSchedBusy(false);
    }
  };
  const handshakeOk = nodes.filter((n) => n.probeStatus === 'handshake_ok' || n.probeStatus === 'tunnel_ok');
  const reachableOnly = nodes.filter((n) => n.probeStatus === 'reachable');
  const offline = nodes.filter((n) => n.probeStatus === 'offline');
  const untested = nodes.filter((n) => n.probeStatus === 'untested');
  const activeSources = sources.filter((s) => s.status === 'active').length;

  const measuredNodes = [...handshakeOk, ...reachableOnly].filter((n) => n.latencyMs > 0);
  const avgLatency = measuredNodes.length > 0
    ? Math.round(measuredNodes.reduce((sum, n) => sum + n.latencyMs, 0) / measuredNodes.length)
    : null;

  const testedTotal = handshakeOk.length + reachableOnly.length + offline.length;
  const networkHealth = testedTotal > 0
    ? Math.round(((handshakeOk.length + reachableOnly.length) / testedTotal) * 100)
    : null;

  // Protocol breakdown from real Firestore nodes
  const protocolMap = new Map<string, number>();
  for (const n of nodes) {
    protocolMap.set(n.protocol, (protocolMap.get(n.protocol) || 0) + 1);
  }
  const protocolData = Array.from(protocolMap.entries()).map(([name, count]) => ({
    name: name.toUpperCase(),
    count,
  }));

  const probeStageData = [
    { stage: 'Untested', count: untested.length },
    { stage: 'TCP OK', count: reachableOnly.length },
    { stage: 'TLS OK', count: handshakeOk.length },
    { stage: 'Offline', count: offline.length },
  ];

  const kpis = [
    { label: 'Total Nodes', value: String(nodes.length), hint: 'Firestore deduplicated', color: 'text-[#174A83]' },
    { label: 'TLS Handshake OK', value: String(handshakeOk.length), hint: 'Tunnel not yet tested', color: 'text-[#397A55]' },
    { label: 'TCP Reachable', value: String(reachableOnly.length), hint: 'L4 endpoint only', color: 'text-[#174A83]' },
    { label: 'Offline Nodes', value: String(offline.length), hint: 'Failed DNS/TCP check', color: 'text-[#C34438]' },
    { label: 'Active Sources', value: String(activeSources), hint: `${sources.length} total registered`, color: 'text-[#174A83]' },
    { label: 'Quarantined', value: String(quarantineItems.length), hint: 'Invalid / unsupported', color: 'text-[#C34438]' },
    { label: 'Average Latency', value: avgLatency !== null ? `${avgLatency} ms` : '—', hint: measuredNodes.length ? `${measuredNodes.length} measured` : 'No probes run', color: 'text-[#252525]' },
    { label: 'Reachability Ratio', value: networkHealth !== null ? `${networkHealth}%` : '—', hint: testedTotal ? `${testedTotal} tested` : 'Empty state', color: 'text-[#397A55]' },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-[#174A83]/25 pb-4">
        <div>
          <p className="font-script text-sm text-[#174A83]">Лист 01 · Центр управления сетью</p>
          <h2 className="font-handwriting text-4xl font-bold text-[#174A83] leading-tight">
            NEXUS Control Center
          </h2>
          <p className="font-notes text-sm text-[#252525]/80 mt-1">
            Данные поступают напрямую из Firebase Firestore и реальных проверок backend. При отсутствии данных отображается честный пустой статус.
          </p>
        </div>
        <div className="flex items-center gap-3 shrink-0">
          <button
            onClick={onRefresh}
            className="ink-btn-secondary inline-flex items-center gap-2 px-3.5 py-1.5 text-sm whitespace-nowrap shrink-0 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh Data
          </button>
          <button
            onClick={() => onNavigate('sources')}
            className="ink-btn-primary inline-flex items-center gap-2 px-4 py-1.5 text-sm whitespace-nowrap shrink-0 cursor-pointer"
          >
            Source Engine
            <ArrowRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* 8 KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        {kpis.map((item) => (
          <div key={item.label} className="notebook-card p-4">
            <div className="text-[11px] font-mono text-[#252525]/70">{item.label}</div>
            <div className={`font-digital text-4xl tabular-nums mt-1 ${item.color}`}>
              {item.value}
            </div>
            <div className="text-[11px] font-notes text-[#252525]/60 mt-1">{item.hint}</div>
          </div>
        ))}
      </div>

      {/* Charts & Phase Architecture */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        <div className="notebook-card p-5 flex flex-col">
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-handwriting text-2xl font-bold text-[#174A83]">
              Распределение протоколов
            </h3>
            <span className="font-mono text-[11px] text-[#252525]/60">
              {nodes.length} records
            </span>
          </div>
          {protocolData.length === 0 ? (
            <div className="flex-1 min-h-[200px] flex flex-col items-center justify-center text-center border border-dashed border-[#174A83]/30 rounded p-6">
              <CircuitDrawn className="w-28 h-14 opacity-70 mb-2" />
              <p className="font-notes text-base text-[#174A83]">Узлы ещё не импортированы</p>
              <p className="font-mono text-xs text-[#252525]/60 mt-1">
                Перейдите в Source Manager и добавьте источник или вставьте конфигурации вручную.
              </p>
            </div>
          ) : (
            <div className="h-[220px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={protocolData} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#C8D5D9" />
                  <XAxis dataKey="name" tick={{ fontSize: 11, fontFamily: 'JetBrains Mono', fill: '#252525' }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fontFamily: 'JetBrains Mono', fill: '#252525' }} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#F4EBD8',
                      border: '1.5px solid #174A83',
                      fontFamily: 'JetBrains Mono',
                      fontSize: '12px',
                    }}
                  />
                  <Bar dataKey="count" fill="#174A83" radius={[2, 2, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        <div className="notebook-card p-5 flex flex-col">
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-handwriting text-2xl font-bold text-[#174A83]">
              Стадии проверки узлов
            </h3>
            <span className="font-mono text-[11px] text-[#252525]/60">
              DNS / TCP / TLS
            </span>
          </div>
          {nodes.length === 0 ? (
            <div className="flex-1 min-h-[200px] flex flex-col items-center justify-center text-center border border-dashed border-[#174A83]/30 rounded p-6">
              <Activity className="w-8 h-8 text-[#174A83]/50 mb-2" />
              <p className="font-notes text-base text-[#174A83]">Нет результатов проверок</p>
              <p className="font-mono text-xs text-[#252525]/60 mt-1">
                Пробы не подменяют TCP-доступность проверкой VPN-туннеля.
              </p>
            </div>
          ) : (
            <div className="h-[220px] w-full">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={probeStageData} margin={{ top: 8, right: 8, left: -18, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#C8D5D9" />
                  <XAxis dataKey="stage" tick={{ fontSize: 11, fontFamily: 'JetBrains Mono', fill: '#252525' }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fontFamily: 'JetBrains Mono', fill: '#252525' }} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#F4EBD8',
                      border: '1.5px solid #174A83',
                      fontFamily: 'JetBrains Mono',
                      fontSize: '12px',
                    }}
                  />
                  <Bar dataKey="count" fill="#397A55" radius={[2, 2, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      {/* Phase Readiness & Recent Events */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        <div className="notebook-card p-5 space-y-4">
          <div>
            <div className="flex items-center gap-2 mb-3">
              <ShieldCheck className="w-5 h-5 text-[#174A83]" />
              <h3 className="font-handwriting text-2xl font-bold text-[#174A83]">
                Статус реализации фаз и планировщика
              </h3>
            </div>
            <div className="divide-y divide-[#174A83]/15 font-mono text-xs">
              {[
                { name: 'PHASE 1 · Foundation, Firebase Auth, Rules', status: 'VERIFIED', tone: 'text-[#397A55]' },
                { name: 'PHASE 2 · Source Manager, Collector, Parser, Dedup', status: 'READY', tone: 'text-[#397A55]' },
                { name: 'PHASE 3 · DNS/TCP/TLS Prober (no tunnel claim)', status: 'PARTIAL', tone: 'text-[#E89A36]' },
                {
                  name: 'PHASE 4 · Background Scheduler (in-container)',
                  status: scheduler?.active ? 'ACTIVE' : 'PAUSED',
                  tone: scheduler?.active ? 'text-[#397A55]' : 'text-[#E89A36]',
                },
                { name: 'PHASE 5 · Family Subscriptions & Profiles Sync', status: 'NOT IMPLEMENTED', tone: 'text-[#C34438]' },
                { name: 'PHASE 6 · Global Map (GeoIP) & Network Lab', status: 'NOT IMPLEMENTED', tone: 'text-[#C34438]' },
              ].map((row) => (
                <div key={row.name} className="flex items-center justify-between py-2 gap-3">
                  <span className="text-[#252525]">{row.name}</span>
                  <span className={`font-semibold whitespace-nowrap shrink-0 ${row.tone}`}>{row.status}</span>
                </div>
              ))}
            </div>
          </div>

          {/* In-Container Scheduler Telemetry & Admin Controls */}
          <div className="p-3.5 border border-dashed border-[#174A83]/45 rounded space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-mono text-xs font-semibold text-[#174A83]">
                Авто-планировщик цикла (In-Container)
              </div>
              <span
                className={`font-mono text-[11px] font-semibold ${
                  scheduler?.runningNow
                    ? 'text-[#174A83]'
                    : scheduler?.active
                    ? 'text-[#397A55]'
                    : 'text-[#C34438]'
                }`}
              >
                {scheduler?.runningNow ? 'RUNNING CYCLE…' : scheduler?.active ? 'ACTIVE' : 'PAUSED'}
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-[11px] text-[#252525]/80">
              <div>
                <div className="text-[#252525]/55">Интервал</div>
                <div className="tabular-nums font-semibold">{scheduler?.intervalMinutes ?? 15} мин</div>
              </div>
              <div>
                <div className="text-[#252525]/55">Выполнено циклов</div>
                <div className="tabular-nums font-semibold">{scheduler?.runsCount ?? 0}</div>
              </div>
              <div>
                <div className="text-[#252525]/55">Курсор каталога</div>
                <div className="tabular-nums font-semibold">{scheduler?.sourceCursor ?? 0} / 66</div>
              </div>
              <div>
                <div className="text-[#252525]/55">Следующий цикл</div>
                <div className="tabular-nums font-semibold">
                  {scheduler?.nextRunAt ? new Date(scheduler.nextRunAt).toLocaleTimeString() : '—'}
                </div>
              </div>
            </div>

            {scheduler?.lastSummary && (
              <div className="font-mono text-[11px] text-[#252525]/75 border-t border-dashed border-[#174A83]/20 pt-2">
                Последний цикл: {scheduler.lastSummary}
              </div>
            )}

            {scheduler?.workerPool && (
              <div className="border-t border-dashed border-[#174A83]/20 pt-2 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
                  <span className="inline-flex items-center gap-1.5 text-[#174A83] font-semibold">
                    <Cpu className="w-3.5 h-3.5" />
                    Пул потоков: {scheduler.workerPool.activeWorkers} / {scheduler.workerPool.concurrencyLimit}
                  </span>
                  <span className={scheduler.workerPool.paused ? 'text-[#C34438] font-semibold' : 'text-[#397A55]'}>
                    {scheduler.workerPool.paused ? 'BG QUEUE PAUSED' : 'BALANCED POOL'}
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-[10px] text-[#252525]/75">
                  <div>High/BG: <strong className="tabular-nums">{scheduler.workerPool.highPriorityQueue}/{scheduler.workerPool.backgroundQueue}</strong></div>
                  <div>ETag 304: <strong className="tabular-nums text-[#397A55]">{scheduler.workerPool.etagCacheHits}</strong></div>
                  <div>Средн. таск: <strong className="tabular-nums">{scheduler.workerPool.averageTaskMs} ms</strong></div>
                  <div>Топ-30 индекс: <strong className="tabular-nums">{scheduler.topPoolSize ?? 0}</strong></div>
                </div>
                {isAdmin && onWorkerPoolAction && (
                  <div className="flex flex-wrap items-center gap-1.5 pt-1">
                    {[2, 4, 8].map((lim) => (
                      <button
                        key={lim}
                        onClick={() => void triggerQueue('concurrency', lim)}
                        disabled={schedBusy}
                        className={`px-2 py-0.5 text-xs font-notes rounded border cursor-pointer ${
                          scheduler.workerPool?.concurrencyLimit === lim
                            ? 'border-[#174A83] text-[#174A83] font-semibold pen-underline'
                            : 'border-dashed border-[#174A83]/35 text-[#174A83]/85 hover:border-[#174A83]'
                        }`}
                      >
                        {lim} потоков
                      </button>
                    ))}
                    <button
                      onClick={() => void triggerQueue(scheduler.workerPool?.paused ? 'resume-queue' : 'pause-queue')}
                      disabled={schedBusy}
                      className="px-2 py-0.5 text-[10px] font-mono rounded border border-[#E89A36] text-[#252525] hover:bg-[#E89A36]/15 cursor-pointer"
                    >
                      {scheduler.workerPool.paused ? 'Возобновить BG' : 'Пауза BG'}
                    </button>
                    <button
                      onClick={() => void triggerQueue('drain-queue')}
                      disabled={schedBusy || scheduler.workerPool.backgroundQueue === 0}
                      className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-mono rounded border border-[#C34438]/50 text-[#C34438] hover:bg-[#C34438]/10 disabled:opacity-40 cursor-pointer"
                    >
                      <Trash2 className="w-3 h-3" />
                      Сбросить очередь
                    </button>
                  </div>
                )}
              </div>
            )}

            {isAdmin && onSchedulerAction && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                {scheduler?.active ? (
                  <button
                    onClick={() => void triggerSched('stop')}
                    disabled={schedBusy}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono border border-[#C34438]/60 text-[#C34438] rounded hover:bg-[#C34438]/10 disabled:opacity-40 cursor-pointer whitespace-nowrap"
                  >
                    <Pause className="w-3.5 h-3.5" />
                    Пауза
                  </button>
                ) : (
                  <button
                    onClick={() => void triggerSched('start')}
                    disabled={schedBusy}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono border border-[#397A55] text-[#397A55] rounded hover:bg-[#397A55]/10 disabled:opacity-40 cursor-pointer whitespace-nowrap"
                  >
                    <Play className="w-3.5 h-3.5" />
                    Запустить
                  </button>
                )}
                <button
                  onClick={() => void triggerSched('run-now')}
                  disabled={schedBusy || Boolean(scheduler?.runningNow)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono ink-btn-primary rounded disabled:opacity-40 cursor-pointer whitespace-nowrap"
                >
                  <Zap className={`w-3.5 h-3.5 ${scheduler?.runningNow ? 'animate-pulse' : ''}`} />
                  Запустить цикл сейчас
                </button>
              </div>
            )}
          </div>

          <div className="pt-2 border-t border-dashed border-[#174A83]/30 font-mono text-[11px] text-[#252525]/70 space-y-1">
            <div>Backend API: {healthStatus?.status === 'ok' ? 'Connected' : 'Pending'} · Uptime: {healthStatus?.uptimeSeconds ?? 0}s</div>
            <div>Gemini Server API: {healthStatus?.geminiConfigured ? 'CONFIGURED' : 'NOT CONFIGURED'}</div>
            <div>External Cloud Run Jobs: NOT CONFIGURED (работает локальный планировщик контейнера)</div>
            <div>Role: {isAdmin ? 'ADMIN (verified)' : 'VIEWER (read-only)'}</div>
          </div>
        </div>

        <div className="notebook-card p-5">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-handwriting text-2xl font-bold text-[#174A83]">
              Журнал событий (Firestore)
            </h3>
            <button
              onClick={() => onNavigate('monitoring')}
              className="text-xs font-mono text-[#174A83] underline hover:text-[#C34438] cursor-pointer"
            >
              View All
            </button>
          </div>
          {events.length === 0 ? (
            <div className="py-10 text-center border border-dashed border-[#174A83]/30 rounded">
              <p className="font-notes text-base text-[#174A83]">Журнал пока пуст</p>
              <p className="font-mono text-xs text-[#252525]/60 mt-1">
                События появятся после добавления источников, импорта или запуска проверок.
              </p>
            </div>
          ) : (
            <div className="divide-y divide-[#174A83]/15 max-h-[260px] overflow-y-auto pr-1">
              {events.slice(0, 8).map((ev) => (
                <div key={ev.id} className="py-2.5 text-xs">
                  <div className="flex items-center justify-between gap-2 font-mono text-[11px] text-[#252525]/60">
                    <span>
                      <span className={ev.severity === 'error' || ev.severity === 'critical' ? 'text-[#C34438] font-semibold' : ev.severity === 'warning' ? 'text-[#E89A36] font-semibold' : 'text-[#174A83]'}>
                        {ev.severity.toUpperCase()}
                      </span>
                      {' · '}
                      {ev.type}
                    </span>
                    <span className="tabular-nums">{new Date(ev.timestamp).toLocaleTimeString()}</span>
                  </div>
                  <p className="font-notes text-sm text-[#252525] mt-0.5">{ev.message}</p>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
