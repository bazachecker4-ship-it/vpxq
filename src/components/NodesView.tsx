import React, { useMemo, useState } from 'react';
import { Activity, RefreshCw, Server, Trash2 } from 'lucide-react';
import { apiFetch } from '../lib/api';
import {
  deleteNodeById,
  recordMonitoringEvent,
  updateNodeProbeResult,
} from '../lib/firestoreStore';
import type { ProbeStatus, ProtocolType, VpnNode } from '../types';

interface Props {
  nodes: VpnNode[];
  isAdmin: boolean;
  onDataChanged: () => Promise<void>;
}

export const NodesView: React.FC<Props> = ({ nodes, isAdmin, onDataChanged }) => {
  const [search, setSearch] = useState('');
  const [protocolFilter, setProtocolFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [probingId, setProbingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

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
      <div className="border-b border-[#174A83]/25 pb-4">
        <p className="font-script text-sm text-[#174A83]">Лист 03 · Дедуплицированная база узлов</p>
        <h2 className="font-handwriting text-4xl font-bold text-[#174A83]">Node Database</h2>
        <p className="font-notes text-sm text-[#252525]/80 mt-1">
          Секреты конфигураций скрыты. География без GeoIP-базы помечается как <span className="font-mono">inferred_label</span> или <span className="font-mono">unknown</span>. Проверка TCP/TLS не помечается как подтверждённый VPN-туннель.
        </p>
      </div>

      {/* Filters */}
      <div className="notebook-card p-4 flex flex-col sm:flex-row gap-3">
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Поиск по hostname, метке, стране, hash..."
          className="flex-1 px-3 py-2 text-xs font-mono bg-[#F4EBD8] border border-[#174A83]/40 rounded focus:outline-none focus:border-[#174A83]"
        />
        <select
          value={protocolFilter}
          onChange={(e) => setProtocolFilter(e.target.value)}
          className="px-3 py-2 text-xs font-mono bg-[#F4EBD8] border border-[#174A83]/40 rounded"
        >
          <option value="all">All Protocols</option>
          {(['vless', 'vmess', 'trojan', 'shadowsocks', 'hysteria2', 'wireguard', 'socks5', 'http'] as ProtocolType[]).map((p) => (
            <option key={p} value={p}>{p.toUpperCase()}</option>
          ))}
        </select>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-3 py-2 text-xs font-mono bg-[#F4EBD8] border border-[#174A83]/40 rounded"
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

      <div className="notebook-card overflow-hidden">
        {filtered.length === 0 ? (
          <div className="p-10 text-center">
            <Server className="w-8 h-8 text-[#174A83]/50 mx-auto mb-2" />
            <p className="font-notes text-base text-[#174A83]">Узлы не найдены</p>
            <p className="font-mono text-xs text-[#252525]/60 mt-1">
              Импортируйте конфигурации в разделе Source Manager.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs font-mono">
              <thead>
                <tr className="border-b border-[#174A83]/30 bg-[#174A83]/5 text-[#174A83]">
                  <th className="py-2.5 px-3">Endpoint</th>
                  <th className="py-2.5 px-3">Protocol</th>
                  <th className="py-2.5 px-3">Geo / Conf.</th>
                  <th className="py-2.5 px-3">Stage</th>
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
                      <span
                        className={`font-semibold ${
                          node.probeStatus === 'handshake_ok' || node.probeStatus === 'tunnel_ok'
                            ? 'text-[#397A55]'
                            : node.probeStatus === 'reachable'
                            ? 'text-[#174A83]'
                            : node.probeStatus === 'offline'
                            ? 'text-[#C34438]'
                            : 'text-[#252525]/60'
                        }`}
                      >
                        {node.probeStatus}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums">
                      {node.latencyMs > 0 ? `${node.latencyMs} ms` : '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums">
                      {(node.sourceIds?.length || 1)}
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      {isAdmin && (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            onClick={() => handleProbe(node)}
                            disabled={probingId === node.id}
                            className="inline-flex items-center gap-1 px-2.5 py-1 border border-[#174A83] text-[#174A83] rounded hover:bg-[#174A83] hover:text-[#F4EBD8] cursor-pointer disabled:opacity-40"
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
                            className="px-2 py-1 border border-[#C34438]/60 text-[#C34438] rounded hover:bg-[#C34438] hover:text-[#F4EBD8] cursor-pointer"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
