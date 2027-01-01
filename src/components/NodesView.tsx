import React, { useMemo, useRef, useState } from 'react';
import { Activity, Gauge, LayoutGrid, List, RefreshCw, Server, Trash2 } from 'lucide-react';
import { apiFetch } from '../lib/api';
import {
  deleteNodeById,
  recordMonitoringEvent,
  updateNodeProbeResult,
} from '../lib/firestoreStore';
import { BandwidthProbePanel } from './BandwidthProbePanel';
import { NodeLatencySparkline } from './NodeLatencySparkline';
import type { BandwidthProbeResult, LatencyPoint, ProbeStatus, ProtocolType, VpnNode } from '../types';

interface Props {
  nodes: VpnNode[];
  isAdmin: boolean;
  onDataChanged: () => Promise<void>;
}

const STAGE_COLOR: Record<ProbeStatus, string> = {
  tunnel_ok: 'text-[#397A55]',
  handshake_ok: 'text-[#397A55]',
  reachable: 'text-[#174A83]',
  offline: 'text-[#C34438]',
  untested: 'text-[#252525]/60',
};

export const NodesView: React.FC<Props> = ({ nodes, isAdmin, onDataChanged }) => {
  const [search, setSearch] = useState('');
  const [protocolFilter, setProtocolFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [viewMode, setViewMode] = useState<'cards' | 'table'>('cards');
  const [probingId, setProbingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [sessionHistory, setSessionHistory] = useState<Record<string, LatencyPoint[]>>({});
  const [bandwidthOpen, setBandwidthOpen] = useState(false);
  const [bandwidthNodeId, setBandwidthNodeId] = useState<string>('');
  const [bandwidthNonce, setBandwidthNonce] = useState(0);
  const [sessionSpeeds, setSessionSpeeds] = useState<Record<string, number>>({});
  const bwPanelRef = useRef<HTMLDivElement | null>(null);

  const openBandwidthProbeForNode = (nodeId: string, autoStart = true) => {
    setBandwidthNodeId(nodeId);
    setBandwidthOpen(true);
    if (autoStart) {
      setBandwidthNonce((n) => n + 1);
    }
    window.setTimeout(() => {
      bwPanelRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 60);
  };

  const getNodeHistory = (node: VpnNode): LatencyPoint[] => {
    const local = sessionHistory[node.id];
    if (local && local.length > 0) return local;
    return node.latencyHistory || [];
  };

  const filtered = useMemo(() => {
    return nodes.filter((n) => {
      if (protocolFilter !== 'all' && n.protocol !== protocolFilter) return false;
      if (statusFilter !== 'all' && n.probeStatus !== statusFilter) return false;
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        return (
          n.hostname.toLowerCase().includes(q) ||
          (n.label || '').toLowerCase().includes(q) ||
          n.country.toLowerCase().includes(q) ||
          n.configurationHash.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [nodes, protocolFilter, statusFilter, search]);

  const handleProbe = async (node: VpnNode) => {
    if (!isAdmin) return;
    setProbingId(node.id);
    setFeedback(null);
    try {
      const res = await apiFetch<{
        updatedStatus: ProbeStatus;
        latencyMs: number;
        latencyHistory?: LatencyPoint[];
        probeNote: string;
        probeResult: { checkedAt: string; errorMessage?: string };
      }>('/api/nodes/check', {
        method: 'POST',
        body: JSON.stringify({
          id: node.id,
          hostname: node.hostname,
          port: node.port,
          protocol: node.protocol,
        }),
      });

      setSessionHistory((prev) => {
        if (Array.isArray(res.latencyHistory) && res.latencyHistory.length > 0) {
          return { ...prev, [node.id]: res.latencyHistory };
        }
        const existing = prev[node.id] || node.latencyHistory || [];
        const next: LatencyPoint = {
          ts: res.probeResult.checkedAt,
          latencyMs: res.latencyMs,
          status: res.updatedStatus,
        };
        return { ...prev, [node.id]: [...existing, next].slice(-20) };
      });

      await updateNodeProbeResult(node, res.updatedStatus, res.latencyMs, res.probeResult.checkedAt);
      await recordMonitoringEvent({
        type: 'node',
        severity: res.updatedStatus === 'offline' ? 'warning' : 'info',
        message: `Probe ${node.hostname}:${node.port} → ${res.updatedStatus}${res.latencyMs ? ` (${res.latencyMs}ms)` : ''}`,
        details: res.probeNote,
      });
      setFeedback(`${node.hostname}:${node.port}: ${res.probeNote}`);
      await onDataChanged();
    } catch (err: any) {
      setFeedback(`Probe error: ${err?.message || 'failed'}`);
    } finally {
      setProbingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-[#174A83]/25 pb-4 flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <p className="font-script text-sm text-[#174A83]">Лист 03 · Дедуплицированная база узлов</p>
          <h2 className="font-handwriting text-4xl font-bold text-[#174A83]">Node Database</h2>
          <p className="font-notes text-sm text-[#252525]/80 mt-1">
            Секреты конфигураций скрыты. География без GeoIP-базы помечается как <span className="font-mono">inferred_label</span> или <span className="font-mono">unknown</span>. График задержки (Recharts) строится строго по реальным TCP/TLS замерам.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              if (!bandwidthOpen && !bandwidthNodeId && filtered[0]) {
                setBandwidthNodeId(filtered[0].id);
              }
              setBandwidthOpen((v) => !v);
            }}
            disabled={nodes.length === 0}
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded border font-notes text-sm cursor-pointer whitespace-nowrap disabled:opacity-40 ${
              bandwidthOpen
                ? 'border-[#C34438] text-[#C34438] font-semibold wavy-ink-underline-red'
                : 'border-dashed border-[#174A83]/45 text-[#174A83] hover:border-[#174A83]'
            }`}
          >
            <Gauge className="w-3.5 h-3.5" />
            Bandwidth Probe
          </button>
          <div className="inline-flex items-center border border-dashed border-[#174A83]/45 rounded overflow-hidden font-notes text-sm shrink-0">
            <button
              type="button"
              onClick={() => setViewMode('cards')}
              className={`inline-flex items-center gap-1.5 px-3 py-1 cursor-pointer ${
                viewMode === 'cards' ? 'text-[#174A83] font-semibold pen-underline' : 'text-[#174A83]/75 hover:text-[#174A83]'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              Карточки
            </button>
            <button
              type="button"
              onClick={() => setViewMode('table')}
              className={`inline-flex items-center gap-1.5 px-3 py-1 cursor-pointer ${
                viewMode === 'table' ? 'text-[#174A83] font-semibold pen-underline' : 'text-[#174A83]/75 hover:text-[#174A83]'
              }`}
            >
              <List className="w-3.5 h-3.5" />
              Таблица
            </button>
          </div>
        </div>
      </div>

      {bandwidthOpen && nodes.length > 0 && (
        <div ref={bwPanelRef}>
          <BandwidthProbePanel
            nodes={filtered.length > 0 ? filtered : nodes}
            selectedNodeId={bandwidthNodeId || filtered[0]?.id || nodes[0]?.id || ''}
            onSelectNodeId={setBandwidthNodeId}
            autoRunNonce={bandwidthNonce}
            onTestCompleted={(res: BandwidthProbeResult) => {
              setSessionSpeeds((prev) => ({ ...prev, [res.nodeId]: res.peakDownloadMbps }));
              void onDataChanged();
            }}
            onClose={() => setBandwidthOpen(false)}
          />
        </div>
      )}

      {/* Filters */}
      <div className="notebook-card p-4 flex flex-col sm:flex-row gap-3">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Поиск по hostname, метке, стране, hash..."
          className="flex-1 px-3 py-2 text-sm font-notes border border-dashed border-[#174A83]/50 rounded focus:outline-none focus:border-[#174A83]"
        />
        <select
          value={protocolFilter}
          onChange={(e) => setProtocolFilter(e.target.value)}
          className="px-3 py-2 text-sm font-notes border border-dashed border-[#174A83]/50 rounded"
        >
          <option value="all">All Protocols</option>
          {(['vless', 'vmess', 'trojan', 'shadowsocks', 'hysteria2', 'wireguard', 'socks5', 'http'] as ProtocolType[]).map((p) => (
            <option key={p} value={p}>{p.toUpperCase()}</option>
          ))}
        </select>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-3 py-2 text-sm font-notes border border-dashed border-[#174A83]/50 rounded"
        >
          <option value="all">All Probe Stages</option>
          <option value="untested">untested</option>
          <option value="reachable">reachable (TCP)</option>
          <option value="handshake_ok">handshake_ok (TLS)</option>
          <option value="offline">offline</option>
        </select>
      </div>

      {feedback && (
        <div className="notebook-card-dashed p-3 font-mono text-xs text-[#174A83] flex items-center justify-between">
          <span>{feedback}</span>
          <button onClick={() => setFeedback(null)} className="underline cursor-pointer">OK</button>
        </div>
      )}

      {filtered.length === 0 ? (
        <div className="notebook-card p-10 text-center">
          <Server className="w-8 h-8 text-[#174A83]/50 mx-auto mb-2" />
          <p className="font-notes text-base text-[#174A83]">Узлы не найдены</p>
          <p className="font-mono text-xs text-[#252525]/60 mt-1">
            Импортируйте конфигурации в разделе Source Manager.
          </p>
        </div>
      ) : viewMode === 'cards' ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {filtered.map((node) => {
            const history = getNodeHistory(node);
            return (
              <div
                key={node.id}
                className="notebook-card p-4 flex flex-col justify-between gap-3 hover:border-[#174A83] transition-colors"
              >
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2 font-mono text-[11px]">
                    <span className="uppercase font-bold text-[#174A83]">{node.protocol}</span>
                    <span className={`font-semibold ${STAGE_COLOR[node.probeStatus]}`}>
                      {node.probeStatus}
                    </span>
                  </div>
                  <div className="font-mono text-xs font-semibold text-[#252525] truncate" title={`${node.hostname}:${node.port}`}>
                    {node.hostname}:{node.port}
                  </div>
                  <div className="flex items-center justify-between gap-2 font-mono text-[10px] text-[#252525]/60">
                    <span className="truncate">#{node.configurationHash} · {node.label || '—'}</span>
                    <span className="shrink-0">
                      {node.countryCode} ({node.sourceIds?.length || 1} src)
                    </span>
                  </div>
                </div>

                {/* Interactive Recharts Latency Mini-Chart */}
                <div className="border-t border-b border-dashed border-[#174A83]/20 py-2.5 space-y-1">
                  <div className="flex items-center justify-between font-mono text-[10px]">
                    <span className="text-[#252525]/60 uppercase">Задержка (ping / RTT)</span>
                    <span className={`font-bold tabular-nums ${STAGE_COLOR[node.probeStatus]}`}>
                      {node.latencyMs > 0 ? `${node.latencyMs} ms` : '—'}
                    </span>
                  </div>
                  <NodeLatencySparkline
                    variant="card"
                    latencyMs={node.latencyMs}
                    probeStatus={node.probeStatus}
                    lastChecked={node.lastChecked}
                    history={history}
                  />
                </div>

                <div className="flex items-center justify-between gap-2 font-mono text-[10px]">
                  <span className="text-[#252525]/55 truncate">
                    {node.geoConfidence || 'unknown'} ·{' '}
                    {(sessionSpeeds[node.id] ?? node.speedMetrics?.downloadSpeedMbps)
                      ? `пик ${sessionSpeeds[node.id] ?? node.speedMetrics?.downloadSpeedMbps} Мбит/с`
                      : node.lastChecked
                      ? new Date(node.lastChecked).toLocaleTimeString('ru-RU')
                      : 'не проверялся'}
                  </span>
                  <div className="inline-flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => openBandwidthProbeForNode(node.id)}
                      title="Запустить нагрузочный Bandwidth Probe"
                      className="inline-flex items-center gap-1 px-2 py-0.5 border border-dashed border-[#C34438]/60 text-[#C34438] rounded hover:bg-[#C34438]/10 cursor-pointer whitespace-nowrap font-notes text-xs"
                    >
                      <Gauge className="w-3 h-3" />
                      Speed
                    </button>
                    {isAdmin && (
                      <>
                        <button
                          onClick={() => handleProbe(node)}
                          disabled={probingId === node.id}
                          className="ink-btn-secondary inline-flex items-center gap-1 px-2.5 py-0.5 text-xs cursor-pointer disabled:opacity-40"
                        >
                          {probingId === node.id ? (
                            <RefreshCw className="w-3 h-3 animate-spin" />
                          ) : (
                            <Activity className="w-3 h-3" />
                          )}
                          Probe
                        </button>
                        <button
                          onClick={async () => {
                            await deleteNodeById(node.id);
                            await onDataChanged();
                          }}
                          title="Delete"
                          className="px-2 py-0.5 border border-dashed border-[#C34438]/60 text-[#C34438] rounded hover:bg-[#C34438]/10 cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <div className="notebook-card overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs font-mono">
              <thead>
                <tr className="border-b border-[#174A83]/30 bg-[#174A83]/5 text-[#174A83]">
                  <th className="py-2.5 px-3">Endpoint</th>
                  <th className="py-2.5 px-3">Protocol</th>
                  <th className="py-2.5 px-3">Geo / Conf.</th>
                  <th className="py-2.5 px-3">Stage</th>
                  <th className="py-2.5 px-3">Ping (Recharts)</th>
                  <th className="py-2.5 px-3 text-right">RTT</th>
                  <th className="py-2.5 px-3 text-right">Origins</th>
                  <th className="py-2.5 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#174A83]/15">
                {filtered.map((node) => (
                  <tr key={node.id} className="hover:bg-[#E89A36]/10">
                    <td className="py-2.5 px-3 max-w-[260px]">
                      <div className="font-semibold text-[#252525] truncate">
                        {node.hostname}:{node.port}
                      </div>
                      <div className="text-[10px] text-[#252525]/60 truncate">
                        #{node.configurationHash} · {node.label || '—'}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 uppercase font-semibold text-[#174A83]">{node.protocol}</td>
                    <td className="py-2.5 px-3">
                      <div>{node.country}</div>
                      <div className="text-[10px] text-[#252525]/55">{node.geoConfidence || 'unknown'}</div>
                    </td>
                    <td className="py-2.5 px-3">
                      <span className={`font-semibold ${STAGE_COLOR[node.probeStatus]}`}>
                        {node.probeStatus}
                      </span>
                    </td>
                    <td className="py-2.5 px-3">
                      <NodeLatencySparkline
                        variant="compact"
                        latencyMs={node.latencyMs}
                        probeStatus={node.probeStatus}
                        lastChecked={node.lastChecked}
                        history={getNodeHistory(node)}
                      />
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums">
                      {node.latencyMs > 0 ? `${node.latencyMs} ms` : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums">
                      {(node.sourceIds?.length || 1)}
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openBandwidthProbeForNode(node.id)}
                          title="Запустить Bandwidth Probe"
                          className="inline-flex items-center gap-1 px-2 py-0.5 border border-dashed border-[#C34438]/60 text-[#C34438] rounded hover:bg-[#C34438]/10 cursor-pointer font-notes text-xs"
                        >
                          <Gauge className="w-3 h-3" />
                          Speed
                        </button>
                        {isAdmin && (
                          <>
                            <button
                              onClick={() => handleProbe(node)}
                              disabled={probingId === node.id}
                              className="ink-btn-secondary inline-flex items-center gap-1 px-2.5 py-0.5 text-xs cursor-pointer disabled:opacity-40"
                            >
                              {probingId === node.id ? (
                                <RefreshCw className="w-3 h-3 animate-spin" />
                              ) : (
                                <Activity className="w-3 h-3" />
                              )}
                              Probe
                            </button>
                            <button
                              onClick={async () => {
                                await deleteNodeById(node.id);
                                await onDataChanged();
                              }}
                              title="Delete"
                              className="px-2 py-0.5 border border-dashed border-[#C34438]/60 text-[#C34438] rounded hover:bg-[#C34438]/10 cursor-pointer"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
};
