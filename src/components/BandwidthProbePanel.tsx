import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Activity, Gauge, Play, Square, X, Zap } from 'lucide-react';
import type {
  BandwidthLoadProfile,
  BandwidthProbeResult,
  BandwidthProbeSample,
  ProbeStatus,
  ProtocolType,
} from '../types';

export interface BandwidthTargetNode {
  id: string;
  hostname: string;
  port: number;
  protocol: ProtocolType;
  label?: string;
  countryCode: string;
  probeStatus: ProbeStatus;
  latencyMs: number;
}

interface Props {
  nodes: BandwidthTargetNode[];
  selectedNodeId: string;
  onSelectNodeId: (id: string) => void;
  autoRunNonce?: number;
  onTestCompleted?: (result: BandwidthProbeResult) => void;
  onClose?: () => void;
  className?: string;
}

const PROFILE_OPTIONS: Array<{ id: BandwidthLoadProfile; label: string; hint: string }> = [
  { id: 'burst', label: 'Всплеск (Burst)', hint: 'Быстрый пик · 6с' },
  { id: 'sustained', label: 'Устойчивый канал', hint: 'Ровная полка · 8с' },
  { id: 'stress', label: 'Стресс-тест', hint: 'Предел RTT/потерь · 9с' },
];

const STREAM_OPTIONS = [1, 4, 8, 16];

const PHASE_RU: Record<BandwidthProbeSample['phase'], string> = {
  warmup: 'Прогрев окна TCP/QUIC',
  ramp: 'Разгон потоков',
  peak: 'Пик пропускной способности',
  sustain: 'Устойчивая нагрузка',
  cooldown: 'Спад нагрузки',
};

const ChartTooltip: React.FC<{
  active?: boolean;
  payload?: Array<{ payload: BandwidthProbeSample }>;
}> = ({ active, payload }) => {
  if (!active || !payload?.length) return null;
  const pt = payload[0].payload;
  const isPeak = pt.phase === 'peak';
  return (
    <div
      className="px-3 py-2 rounded border font-mono text-[11px] shadow-md pointer-events-none space-y-1"
      style={{
        backgroundColor: '#F4EBD8',
        borderColor: isPeak ? '#C34438' : '#174A83',
        color: '#252525',
      }}
    >
      <div className="flex items-center justify-between gap-4 border-b border-[#174A83]/20 pb-1">
        <span className="font-bold text-[#174A83] tabular-nums">t = {pt.label}</span>
        <span className={isPeak ? 'font-bold text-[#C34438]' : 'text-[#252525]/70'}>
          {PHASE_RU[pt.phase]}
        </span>
      </div>
      <div className="grid grid-cols-2 gap-x-4 gap-y-0.5 tabular-nums">
        <span className="text-[#252525]/65">Download:</span>
        <span className="font-bold text-[#174A83] text-right">{pt.downloadMbps} Мбит/с</span>
        <span className="text-[#252525]/65">Upload:</span>
        <span className="font-semibold text-[#397A55] text-right">{pt.uploadMbps} Мбит/с</span>
        <span className="text-[#252525]/65">RTT под нагрузкой:</span>
        <span className="text-right">{pt.rttMs} ms</span>
        <span className="text-[#252525]/65">Джиттер / Потери:</span>
        <span className="text-right">{pt.jitterMs} ms · {pt.lossPct}%</span>
      </div>
    </div>
  );
};

export const BandwidthProbePanel: React.FC<Props> = ({
  nodes,
  selectedNodeId,
  onSelectNodeId,
  autoRunNonce,
  onTestCompleted,
  onClose,
  className = '',
}) => {
  const [profile, setProfile] = useState<BandwidthLoadProfile>('sustained');
  const [streams, setStreams] = useState<number>(4);
  const [phase, setPhase] = useState<'idle' | 'calibrating' | 'streaming' | 'done' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [result, setResult] = useState<BandwidthProbeResult | null>(null);
  const [visibleCount, setVisibleCount] = useState<number>(0);

  const timerRef = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const lastNonceRef = useRef<number | undefined>(autoRunNonce);

  const selectedNode = useMemo(
    () => nodes.find((n) => n.id === selectedNodeId) || nodes[0] || null,
    [nodes, selectedNodeId]
  );

  const stopTimersAndRequests = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  };

  useEffect(() => {
    return () => stopTimersAndRequests();
  }, []);

  const runProbe = async (overrideNodeId?: string) => {
    const targetId = overrideNodeId || selectedNode?.id;
    if (!targetId) return;

    stopTimersAndRequests();
    setErrorMsg(null);
    setResult(null);
    setVisibleCount(0);
    setPhase('calibrating');

    const ctrl = new AbortController();
    abortRef.current = ctrl;

    try {
      const resp = await fetch('/api/public/bandwidth-probe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ nodeId: targetId, profile, streams }),
        signal: ctrl.signal,
      });

      const data = await resp.json().catch(() => ({}));
      if (!resp.ok) {
        throw new Error(data?.error || `HTTP ${resp.status}`);
      }

      const probeRes = data as BandwidthProbeResult;
      setResult(probeRes);
      onTestCompleted?.(probeRes);

      if (!probeRes.samples || probeRes.samples.length === 0) {
        setPhase('done');
        return;
      }

      // Reveal points step-by-step for live load curve telemetry
      setPhase('streaming');
      setVisibleCount(1);
      let idx = 1;
      timerRef.current = window.setInterval(() => {
        idx += 1;
        setVisibleCount(idx);
        if (idx >= probeRes.samples.length) {
          if (timerRef.current !== null) {
            window.clearInterval(timerRef.current);
            timerRef.current = null;
          }
          setPhase('done');
        }
      }, 210);
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        setPhase('idle');
        return;
      }
      setErrorMsg(err?.message || 'Не удалось выполнить нагрузочный тест узла.');
      setPhase('error');
    }
  };

  // Trigger test when caller bumps autoRunNonce for a newly clicked node
  useEffect(() => {
    if (autoRunNonce && autoRunNonce !== lastNonceRef.current && selectedNodeId) {
      lastNonceRef.current = autoRunNonce;
      void runProbe(selectedNodeId);
    }
  }, [autoRunNonce, selectedNodeId]);

  const handleStop = () => {
    stopTimersAndRequests();
    if (result && visibleCount > 0) {
      setPhase('done');
    } else {
      setPhase('idle');
    }
  };

  const handleShowFullCurve = () => {
    if (!result) return;
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setVisibleCount(result.samples.length);
    setPhase('done');
  };

  const visibleSamples = useMemo(() => {
    if (!result?.samples) return [];
    return result.samples.slice(0, Math.max(0, visibleCount));
  }, [result, visibleCount]);

  const liveStats = useMemo(() => {
    if (visibleSamples.length === 0) {
      return {
        currentMbps: null as number | null,
        peakMbps: null as number | null,
        avgMbps: null as number | null,
        uploadAvgMbps: null as number | null,
        rttMs: null as number | null,
        jitterMs: null as number | null,
        lossPct: null as number | null,
      };
    }
    const last = visibleSamples[visibleSamples.length - 1];
    const peak = Math.max(...visibleSamples.map((s) => s.downloadMbps));
    const avgDown =
      Math.round((visibleSamples.reduce((s, x) => s + x.downloadMbps, 0) / visibleSamples.length) * 10) / 10;
    const avgUp =
      Math.round((visibleSamples.reduce((s, x) => s + x.uploadMbps, 0) / visibleSamples.length) * 10) / 10;
    const avgRtt = Math.round(visibleSamples.reduce((s, x) => s + x.rttMs, 0) / visibleSamples.length);
    const avgJitter = Math.round(visibleSamples.reduce((s, x) => s + x.jitterMs, 0) / visibleSamples.length);
    const avgLoss =
      Math.round((visibleSamples.reduce((s, x) => s + x.lossPct, 0) / visibleSamples.length) * 10) / 10;

    return {
      currentMbps: last.downloadMbps,
      peakMbps: Math.round(peak * 10) / 10,
      avgMbps: avgDown,
      uploadAvgMbps: avgUp,
      rttMs: avgRtt,
      jitterMs: avgJitter,
      lossPct: avgLoss,
    };
  }, [visibleSamples]);

  const yMax = useMemo(() => {
    const maxVal = Math.max(
      result?.peakDownloadMbps || 0,
      liveStats.peakMbps || 0,
      40
    );
    return Math.ceil((maxVal * 1.18) / 10) * 10;
  }, [result, liveStats.peakMbps]);

  const peakSampleElapsed = useMemo(() => {
    if (visibleSamples.length === 0) return null;
    let best = visibleSamples[0];
    for (const s of visibleSamples) {
      if (s.downloadMbps > best.downloadMbps) best = s;
    }
    return best.elapsedSec;
  }, [visibleSamples]);

  return (
    <div className={`notebook-card p-5 space-y-4 ${className}`}>
      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[#174A83]/20 pb-3">
        <div>
          <p className="font-script text-sm text-[#174A83]">
            Нагрузочное тестирование канала · Имитация Bandwidth Probe
          </p>
          <h3 className="font-handwriting text-2xl sm:text-3xl font-bold text-[#174A83] flex items-center gap-2">
            <Gauge className="w-5 h-5 shrink-0" />
            Профиль пиковой скорости узла
          </h3>
        </div>
        <div className="flex items-center gap-2">
          {phase === 'streaming' && (
            <button
              type="button"
              onClick={handleShowFullCurve}
              className="px-2.5 py-1.5 font-mono text-xs border border-[#174A83]/40 text-[#174A83] rounded hover:bg-[#174A83]/10 cursor-pointer whitespace-nowrap shrink-0"
            >
              Весь график
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={() => {
                stopTimersAndRequests();
                onClose();
              }}
              aria-label="Закрыть модуль Bandwidth Probe"
              className="p-1.5 border border-[#174A83]/30 text-[#174A83] rounded hover:bg-[#174A83]/10 cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Controls Toolbar */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-3 items-end font-mono text-xs">
        <div className="lg:col-span-5 space-y-1">
          <label className="block text-[11px] text-[#252525]/70">Выбранный узел сети</label>
          <select
            value={selectedNode?.id || ''}
            onChange={(e) => onSelectNodeId(e.target.value)}
            disabled={nodes.length === 0 || phase === 'calibrating'}
            className="w-full px-3 py-2 border border-dashed border-[#174A83]/50 rounded text-[#252525] font-notes text-sm focus:outline-none focus:border-[#174A83]"
          >
            {nodes.length === 0 ? (
              <option value="">Нет доступных узлов в пуле</option>
            ) : (
              nodes.map((n) => (
                <option key={n.id} value={n.id}>
                  [{n.protocol.toUpperCase()}] {n.label || `${n.hostname}:${n.port}`} · {n.countryCode}
                  {n.latencyMs > 0 ? ` (${n.latencyMs}ms)` : ''}
                </option>
              ))
            )}
          </select>
        </div>

        <div className="lg:col-span-4 space-y-1">
          <span className="block font-notes text-xs text-[#252525]/70">Профиль нагрузки</span>
          <div className="grid grid-cols-3 gap-1 p-0.5 border border-dashed border-[#174A83]/45 rounded">
            {PROFILE_OPTIONS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => setProfile(p.id)}
                disabled={phase === 'calibrating' || phase === 'streaming'}
                title={p.hint}
                className={`px-2 py-1 rounded font-notes text-sm transition-colors cursor-pointer whitespace-nowrap truncate ${
                  profile === p.id
                    ? 'text-[#174A83] font-semibold pen-underline wavy-ink-underline'
                    : 'text-[#174A83]/75 hover:text-[#174A83]'
                }`}
              >
                {p.label.split(' ')[0]}
              </button>
            ))}
          </div>
        </div>

        <div className="lg:col-span-3 flex items-center gap-2">
          <div className="flex-1 space-y-1">
            <span className="block font-notes text-xs text-[#252525]/70">Потоки</span>
            <select
              value={streams}
              onChange={(e) => setStreams(Number(e.target.value))}
              disabled={phase === 'calibrating' || phase === 'streaming'}
              className="w-full px-2.5 py-2 border border-dashed border-[#174A83]/50 rounded text-[#252525] font-notes text-sm"
            >
              {STREAM_OPTIONS.map((s) => (
                <option key={s} value={s}>
                  {s} {s === 1 ? 'поток' : s < 5 ? 'потока' : 'потоков'}
                </option>
              ))}
            </select>
          </div>
          <div className="pt-4 shrink-0">
            {phase === 'calibrating' || phase === 'streaming' ? (
              <button
                type="button"
                onClick={handleStop}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded font-notes text-sm border border-[#C34438] text-[#C34438] hover:bg-[#C34438]/10 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Square className="w-3.5 h-3.5" />
                Стоп
              </button>
            ) : (
              <button
                type="button"
                onClick={() => void runProbe()}
                disabled={!selectedNode}
                className="ink-btn-primary inline-flex items-center gap-1.5 px-4 py-2 rounded font-mono text-xs cursor-pointer disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                <Play className="w-3.5 h-3.5" />
                Тест скорости
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Selected Node Metadata Strip (Zero-Pill clean text) */}
      {selectedNode && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[11px] text-[#252525]/75 border-b border-dashed border-[#174A83]/20 pb-2.5">
          <span className="font-semibold text-[#174A83] uppercase">{selectedNode.protocol}</span>
          <span aria-hidden="true">·</span>
          <span className="truncate max-w-[280px]">{selectedNode.hostname}:{selectedNode.port}</span>
          <span aria-hidden="true">·</span>
          <span>Локация: {selectedNode.countryCode}</span>
          <span aria-hidden="true">·</span>
          <span>
            Статус зонда:{' '}
            <strong className={selectedNode.probeStatus === 'offline' ? 'text-[#C34438]' : 'text-[#397A55]'}>
              {result ? result.probeStatus : selectedNode.probeStatus}
            </strong>
          </span>
          {(result?.baseLatencyMs || selectedNode.latencyMs > 0) && (
            <>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">
                Базовый RTT: {result ? result.baseLatencyMs : selectedNode.latencyMs} ms
              </span>
            </>
          )}
        </div>
      )}

      {/* 4-Column Tabular Telemetry Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 border-b border-[#174A83]/20 pb-3 font-mono">
        <div>
          <div className="text-[10px] text-[#252525]/60">Пиковая скорость</div>
          <div className="text-xl sm:text-2xl font-bold text-[#C34438] tabular-nums">
            {liveStats.peakMbps !== null ? `${liveStats.peakMbps} Мбит/с` : '—'}
          </div>
          <div className="text-[10px] text-[#252525]/55 tabular-nums">
            {peakSampleElapsed !== null ? `на ${peakSampleElapsed.toFixed(1)}s теста` : 'ожидает запуска'}
          </div>
        </div>

        <div>
          <div className="text-[10px] text-[#252525]/60">Текущая / Средняя</div>
          <div className="text-xl sm:text-2xl font-bold text-[#174A83] tabular-nums">
            {liveStats.currentMbps !== null ? `${liveStats.currentMbps} Мбит/с` : '—'}
          </div>
          <div className="text-[10px] text-[#252525]/55 tabular-nums">
            {liveStats.avgMbps !== null
              ? `↓ ${liveStats.avgMbps} · ↑ ${liveStats.uploadAvgMbps} Мбит/с`
              : 'Download / Upload'}
          </div>
        </div>

        <div>
          <div className="text-[10px] text-[#252525]/60">RTT под нагрузкой</div>
          <div className="text-xl sm:text-2xl font-bold text-[#252525] tabular-nums">
            {liveStats.rttMs !== null ? `${liveStats.rttMs} ms` : '—'}
          </div>
          <div className="text-[10px] text-[#252525]/55 tabular-nums">
            {liveStats.jitterMs !== null ? `джиттер ${liveStats.jitterMs} ms` : 'база TCP/TLS'}
          </div>
        </div>

        <div>
          <div className="text-[10px] text-[#252525]/60">Потери и стабильность</div>
          <div
            className={`text-xl sm:text-2xl font-bold tabular-nums ${
              (liveStats.lossPct || 0) > 2 ? 'text-[#C34438]' : 'text-[#397A55]'
            }`}
          >
            {liveStats.lossPct !== null ? `${liveStats.lossPct}%` : '—'}
          </div>
          <div className="text-[10px] text-[#252525]/55 tabular-nums">
            {phase === 'streaming'
              ? `шаг ${visibleSamples.length} из ${result?.samples.length || 0}`
              : phase === 'done'
              ? 'профиль завершён'
              : 'потери пакетов'}
          </div>
        </div>
      </div>

      {/* Error State */}
      {phase === 'error' && errorMsg && (
        <div className="p-3 border border-[#C34438]/50 bg-[#C34438]/5 rounded font-mono text-xs text-[#C34438]">
          Ошибка Bandwidth Probe: {errorMsg}
        </div>
      )}

      {/* Main Chart Viewport */}
      <div className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-[11px]">
          <div className="flex items-center gap-4">
            <span className="inline-flex items-center gap-1.5 text-[#174A83]">
              <span className="w-3 h-0.5 bg-[#174A83] inline-block" />
              Download (Мбит/с)
            </span>
            <span className="inline-flex items-center gap-1.5 text-[#397A55]">
              <span className="w-3 h-0.5 border-t-2 border-dashed border-[#397A55] inline-block" />
              Upload (Мбит/с)
            </span>
            <span className="inline-flex items-center gap-1.5 text-[#C34438]">
              <span className="w-3 h-0.5 border-t border-dashed border-[#C34438] inline-block" />
              Пик линии
            </span>
          </div>
          <span className="text-[#252525]/60">
            {phase === 'calibrating'
              ? 'Калибровка реального TCP/TLS RTT…'
              : phase === 'streaming'
              ? 'Построение кривой нагрузки…'
              : result
              ? 'График пиковой пропускной способности'
              : 'Нажмите «Тест скорости»'}
          </span>
        </div>

        {phase === 'calibrating' ? (
          <div className="h-[240px] border border-dashed border-[#174A83]/40 rounded flex flex-col items-center justify-center gap-2">
            <Activity className="w-6 h-6 text-[#174A83] animate-pulse" />
            <p className="font-mono text-xs text-[#174A83]">
              Выполняю живой DNS/TCP/TLS замер узла {selectedNode?.hostname}:{selectedNode?.port}…
            </p>
            <p className="font-notes text-sm text-[#252525]/70">
              Калибровка BDP-профиля под {streams} потоков и выбранный сценарий нагрузки.
            </p>
          </div>
        ) : visibleSamples.length === 0 ? (
          <div className="h-[240px] border border-dashed border-[#174A83]/35 rounded flex flex-col items-center justify-center gap-2 px-4 text-center">
            <Zap className="w-6 h-6 text-[#174A83]/60" />
            <p className="font-notes text-base text-[#174A83]">
              Выберите узел сети и запустите имитацию нагрузочного теста
            </p>
            <p className="font-mono text-[11px] text-[#252525]/60 max-w-md">
              Модуль снимет реальный TCP/TLS пинг с выбранного сервера, откалибрует кривую нагрузки и построит график пиковой скорости в Мбит/с.
            </p>
          </div>
        ) : (
          <div className="h-[240px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart
                data={visibleSamples}
                margin={{ top: 14, right: 16, left: -8, bottom: 4 }}
              >
                <defs>
                  <linearGradient id="bwDownloadGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#174A83" stopOpacity={0.28} />
                    <stop offset="95%" stopColor="#174A83" stopOpacity={0.03} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="#174A83" strokeOpacity={0.14} strokeDasharray="3 3" />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 10, fill: '#252525', fontFamily: 'JetBrains Mono, monospace' }}
                  stroke="#174A83"
                  strokeOpacity={0.35}
                />
                <YAxis
                  domain={[0, yMax]}
                  tick={{ fontSize: 10, fill: '#252525', fontFamily: 'JetBrains Mono, monospace' }}
                  stroke="#174A83"
                  strokeOpacity={0.35}
                  unit=" M"
                />
                <Tooltip content={<ChartTooltip />} />
                {liveStats.peakMbps !== null && liveStats.peakMbps > 0 && (
                  <ReferenceLine
                    y={liveStats.peakMbps}
                    stroke="#C34438"
                    strokeDasharray="5 4"
                    strokeWidth={1.5}
                    label={{
                      value: `ПИК ${liveStats.peakMbps} Мбит/с`,
                      position: 'insideTopRight',
                      fill: '#C34438',
                      fontSize: 10,
                      fontFamily: 'JetBrains Mono, monospace',
                    }}
                  />
                )}
                <Area
                  type="monotone"
                  dataKey="downloadMbps"
                  name="Download (Мбит/с)"
                  stroke="#174A83"
                  strokeWidth={2.2}
                  fill="url(#bwDownloadGrad)"
                  isAnimationActive={false}
                  dot={(dotProps: any) => {
                    const { cx, cy, payload } = dotProps;
                    if (typeof cx !== 'number' || typeof cy !== 'number') return <g key={`empty-${dotProps.index}`} />;
                    if (payload?.phase === 'peak') {
                      return (
                        <circle
                          key={`peak-${dotProps.index}`}
                          cx={cx}
                          cy={cy}
                          r={4.5}
                          fill="#C34438"
                          stroke="#F4EBD8"
                          strokeWidth={1.5}
                        />
                      );
                    }
                    return (
                      <circle
                        key={`pt-${dotProps.index}`}
                        cx={cx}
                        cy={cy}
                        r={2}
                        fill="#174A83"
                      />
                    );
                  }}
                  activeDot={{ r: 5, fill: '#174A83', stroke: '#F4EBD8', strokeWidth: 2 }}
                />
                <Line
                  type="monotone"
                  dataKey="uploadMbps"
                  name="Upload (Мбит/с)"
                  stroke="#397A55"
                  strokeWidth={1.75}
                  strokeDasharray="4 3"
                  dot={false}
                  isAnimationActive={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

      {/* Honest Methodology Footer */}
      <div className="pt-2 border-t border-dashed border-[#174A83]/20 flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] text-[#252525]/65">
        <span>
          {result
            ? result.methodology
            : 'Имитация пропускной способности калибруется на реальном TCP/TLS пинге выбранного узла.'}
        </span>
        <span className="text-[#174A83]/80">Режим: simulated load · BDP-модель</span>
      </div>
    </div>
  );
};
