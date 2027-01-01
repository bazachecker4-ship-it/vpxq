import React, { useMemo } from 'react';
import {
  Area,
  AreaChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  YAxis,
} from 'recharts';
import type { LatencyPoint, ProbeStatus } from '../types';

interface Props {
  latencyMs: number;
  probeStatus: ProbeStatus;
  lastChecked?: string;
  history?: LatencyPoint[];
  /** Compact sparkline for table rows; card mode renders taller chart with min/avg/last summary. */
  variant?: 'compact' | 'card';
  className?: string;
}

interface ChartDatum {
  idx: number;
  ts: string;
  timeLabel: string;
  latencyMs: number;
  status: ProbeStatus;
}

const STAGE_LABEL: Record<ProbeStatus, string> = {
  tunnel_ok: 'Tunnel OK',
  handshake_ok: 'TLS OK',
  reachable: 'TCP OK',
  untested: 'Не проверен',
  offline: 'Offline',
};

function formatClock(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function getStrokeColor(status: ProbeStatus, latencyMs: number): string {
  if (status === 'offline') return '#C34438';
  if (latencyMs > 350) return '#C34438';
  if (status === 'handshake_ok' || status === 'tunnel_ok') return '#397A55';
  if (status === 'reachable') return '#174A83';
  return '#174A83';
}

const CustomTooltip: React.FC<{ active?: boolean; payload?: Array<{ payload: ChartDatum }> }> = ({
  active,
  payload,
}) => {
  if (!active || !payload?.length) return null;
  const pt = payload[0].payload;
  const color = getStrokeColor(pt.status, pt.latencyMs);
  return (
    <div
      className="px-2 py-1 rounded border text-[10px] font-mono shadow-sm pointer-events-none"
      style={{
        backgroundColor: '#F4EBD8',
        borderColor: color,
        color: '#252525',
      }}
    >
      <div className="font-semibold tabular-nums" style={{ color }}>
        {pt.status === 'offline' ? 'Offline' : `${pt.latencyMs} ms`} · {STAGE_LABEL[pt.status]}
      </div>
      <div className="text-[9px] text-[#252525]/65 tabular-nums">{pt.timeLabel}</div>
    </div>
  );
};

export const NodeLatencySparkline: React.FC<Props> = ({
  latencyMs,
  probeStatus,
  lastChecked,
  history,
  variant = 'compact',
  className = '',
}) => {
  const { data, avgMs, minMs, maxMs, singlePoint } = useMemo(() => {
    const raw: LatencyPoint[] = Array.isArray(history) && history.length > 0
      ? history
      : latencyMs > 0 || probeStatus === 'offline'
      ? [{ ts: lastChecked || '', latencyMs: Math.max(0, latencyMs), status: probeStatus }]
      : [];

    const validForStats = raw.filter((p) => p.status !== 'offline' && p.latencyMs > 0).map((p) => p.latencyMs);
    const avg = validForStats.length > 0
      ? Math.round(validForStats.reduce((sum, v) => sum + v, 0) / validForStats.length)
      : null;
    const min = validForStats.length > 0 ? Math.min(...validForStats) : null;
    const max = validForStats.length > 0 ? Math.max(...validForStats) : null;

    // Recharts needs >=2 points to draw an area slope; if there is only 1 real measurement,
    // render a single honest marker rather than duplicating a synthetic line.
    const mapped: ChartDatum[] = raw.map((p, idx) => ({
      idx,
      ts: p.ts,
      timeLabel: formatClock(p.ts),
      latencyMs: p.status === 'offline' ? 0 : Math.max(0, Math.round(p.latencyMs)),
      status: p.status,
    }));

    return {
      data: mapped,
      avgMs: avg,
      minMs: min,
      maxMs: max,
      singlePoint: mapped.length === 1 ? mapped[0] : null,
    };
  }, [history, latencyMs, probeStatus, lastChecked]);

  const stroke = getStrokeColor(probeStatus, latencyMs);
  const gradId = `latGrad_${stroke.replace('#', '')}_${variant}`;
  const isCard = variant === 'card';
  const height = isCard ? 74 : 28;
  const widthClass = isCard ? 'w-full' : 'w-[86px]';

  // Empty state (untested node, no fabricated wave)
  if (data.length === 0) {
    return (
      <div
        className={`${widthClass} ${isCard ? 'h-[74px]' : 'h-[28px]'} flex flex-col items-center justify-center border border-dashed border-[#174A83]/25 rounded px-2 ${className}`}
        title="Узел ещё не проверялся — нажмите Probe для реального замера пинга"
      >
        <span className="font-mono text-[9px] text-[#252525]/50 whitespace-nowrap">
          {isCard ? 'Нет замеров (TCP/TLS)' : '— пинг —'}
        </span>
      </div>
    );
  }

  // Single real measurement state (honest point with hover tooltip via title)
  if (singlePoint) {
    const pct = singlePoint.status === 'offline' ? 12 : Math.max(18, Math.min(88, 100 - Math.round((singlePoint.latencyMs / 500) * 80)));
    return (
      <div className={`${widthClass} space-y-1 ${className}`}>
        <div
          className={`relative ${isCard ? 'h-[58px]' : 'h-[28px]'} border border-dashed border-[#174A83]/25 rounded flex items-center justify-center px-2`}
          title={`1 замер · ${singlePoint.status === 'offline' ? 'Offline' : `${singlePoint.latencyMs} ms`} (${STAGE_LABEL[singlePoint.status]}) · ${singlePoint.timeLabel}`}
        >
          <div className="w-full h-[1px] border-t border-dashed border-[#174A83]/25" />
          <span
            className="absolute w-2.5 h-2.5 rounded-full border-2 border-[#F4EBD8] shadow-sm"
            style={{ backgroundColor: stroke, top: `${100 - pct}%`, transform: 'translateY(-50%)' }}
          />
          {isCard && (
            <span className="absolute bottom-1 right-1.5 font-mono text-[9px] text-[#252525]/55 tabular-nums">
              1 замер · {singlePoint.status === 'offline' ? 'Offline' : `${singlePoint.latencyMs} ms`}
            </span>
          )}
        </div>
        {isCard && (
          <div className="flex items-center justify-between font-mono text-[9px] text-[#252525]/60 tabular-nums">
            <span>Посл.: {singlePoint.timeLabel}</span>
            <span>Повторите Probe для тренда</span>
          </div>
        )}
      </div>
    );
  }

  const yMax = Math.max(100, (maxMs || 100) * 1.25);

  return (
    <div className={`${widthClass} space-y-1 ${className}`}>
      <div style={{ width: '100%', height }}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart
            data={data}
            margin={{ top: 4, right: 3, bottom: 2, left: 3 }}
          >
            <defs>
              <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor={stroke} stopOpacity={0.28} />
                <stop offset="95%" stopColor={stroke} stopOpacity={0.03} />
              </linearGradient>
            </defs>
            <YAxis hide domain={[0, yMax]} />
            {avgMs !== null && isCard && (
              <ReferenceLine
                y={avgMs}
                stroke="#174A83"
                strokeDasharray="3 3"
                strokeOpacity={0.4}
              />
            )}
            <Tooltip
              content={<CustomTooltip />}
              cursor={{ stroke: '#174A83', strokeWidth: 1, strokeDasharray: '2 2' }}
            />
            <Area
              type="monotone"
              dataKey="latencyMs"
              stroke={stroke}
              strokeWidth={isCard ? 2 : 1.75}
              fill={`url(#${gradId})`}
              isAnimationActive={false}
              dot={{ r: isCard ? 2.5 : 1.5, fill: stroke, strokeWidth: 0 }}
              activeDot={{ r: isCard ? 4 : 3.5, fill: stroke, stroke: '#F4EBD8', strokeWidth: 1.5 }}
            />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      {isCard && (
        <div className="flex items-center justify-between font-mono text-[10px] text-[#252525]/65 tabular-nums">
          <span>min {minMs !== null ? `${minMs}ms` : '—'}</span>
          <span>avg {avgMs !== null ? `${avgMs}ms` : '—'}</span>
          <span>{data.length} замеров</span>
        </div>
      )}
    </div>
  );
};
