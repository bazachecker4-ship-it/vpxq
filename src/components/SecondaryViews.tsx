import React, { useState } from 'react';
import { Bot, Play, RefreshCw, Save, Send } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { recordAuditLog, saveGlobalSettings } from '../lib/firestoreStore';
import type { Agent, AuditLog, MonitoringEvent, SchedulerStatus, Source, SystemSettings, VpnNode } from '../types';

export const AgentsView: React.FC<{
  agents: Agent[];
  isAdmin: boolean;
  onRefreshAgents: () => Promise<void>;
}> = ({ agents, isAdmin, onRefreshAgents }) => {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const runAgent = async (agent: Agent) => {
    if (!isAdmin) return;
    setBusyId(agent.id);
    setMessage(null);
    try {
      const res = await apiFetch<{ success: boolean; message: string }>(`/api/agents/${agent.id}/run`, {
        method: 'POST',
      });
      setMessage(`${agent.name}: ${res.message}`);
      await onRefreshAgents();
    } catch (err: any) {
      setMessage(`${agent.name}: ${err?.message || 'Error'}`);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-[#174A83]/25 pb-4">
        <p className="font-script text-sm text-[#174A83]">Лист 04 · Оркестрация агентов</p>
        <h2 className="font-handwriting text-4xl font-bold text-[#174A83]">AI & Pipeline Agents</h2>
        <p className="font-notes text-sm text-[#252525]/80 mt-1">
          Агенты будущих фаз явно отмечены как <span className="font-mono">NOT IMPLEMENTED</span> — имитация выполнения отключена.
        </p>
      </div>

      {message && (
        <div className="notebook-card-dashed p-3 font-mono text-xs text-[#174A83] flex justify-between gap-3">
          <span>{message}</span>
          <button onClick={() => setMessage(null)} className="underline cursor-pointer">OK</button>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {agents.map((ag) => (
          <div key={ag.id} className="notebook-card p-4 flex flex-col justify-between gap-3">
            <div>
              <div className="flex items-center justify-between gap-2">
                <div className="font-handwriting text-2xl font-bold text-[#174A83]">{ag.name}</div>
                <span
                  className={`font-mono text-[11px] font-semibold whitespace-nowrap ${
                    ag.status === 'not_implemented'
                      ? 'text-[#C34438]'
                      : ag.status === 'completed'
                      ? 'text-[#397A55]'
                      : ag.status === 'error'
                      ? 'text-[#C34438]'
                      : 'text-[#174A83]'
                  }`}
                >
                  {ag.status.toUpperCase()}
                </span>
              </div>
              <div className="font-mono text-[10px] text-[#252525]/60">
                {ag.code} · {ag.phase || 'PHASE ?'} · runs: {ag.processedCount} · errors: {ag.errorCount}
              </div>
              <p className="font-notes text-sm text-[#252525]/85 mt-2">{ag.description}</p>
            </div>
            <div className="flex items-center justify-between pt-2 border-t border-[#174A83]/15">
              <span className="font-mono text-[10px] text-[#252525]/60">
                Last run: {ag.lastRunAt ? new Date(ag.lastRunAt).toLocaleTimeString() : 'Never'}
              </span>
              <button
                onClick={() => runAgent(ag)}
                disabled={!isAdmin || ag.status === 'not_implemented' || busyId === ag.id}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-mono border border-[#174A83] text-[#174A83] rounded hover:bg-[#174A83] hover:text-[#F4EBD8] disabled:opacity-40 cursor-pointer"
              >
                {busyId === ag.id ? <RefreshCw className="w-3 h-3 animate-spin" /> : <Play className="w-3 h-3" />}
                {ag.status === 'not_implemented' ? 'Pending Phase' : 'Run'}
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};

export const AiControlView: React.FC<{
  sources: Source[];
  nodes: VpnNode[];
  isAdmin: boolean;
}> = ({ sources, nodes, isAdmin }) => {
  const [prompt, setPrompt] = useState('');
  const [loading, setLoading] = useState(false);
  const [history, setHistory] = useState<Array<{ q: string; a: string; error?: boolean }>>([]);

  const handleAsk = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim() || !isAdmin) return;
    const q = prompt.trim();
    setLoading(true);
    setPrompt('');
    try {
      const res = await apiFetch<{ response: string }>('/api/ai/ask', {
        method: 'POST',
        body: JSON.stringify({
          prompt: q,
          context: {
            sourcesCount: sources.length,
            nodesCount: nodes.length,
            protocols: nodes.reduce<Record<string, number>>((acc, n) => {
              acc[n.protocol] = (acc[n.protocol] || 0) + 1;
              return acc;
            }, {}),
            probeStatuses: nodes.reduce<Record<string, number>>((acc, n) => {
              acc[n.probeStatus] = (acc[n.probeStatus] || 0) + 1;
              return acc;
            }, {}),
          },
        }),
      });
      setHistory((prev) => [{ q, a: res.response }, ...prev]);
    } catch (err: any) {
      setHistory((prev) => [{ q, a: err?.message || 'AI request failed', error: true }, ...prev]);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-[#174A83]/25 pb-4">
        <p className="font-script text-sm text-[#174A83]">Лист 05 · Gemini Control Center</p>
        <h2 className="font-handwriting text-4xl font-bold text-[#174A83]">AI Engineering Assistant</h2>
        <p className="font-notes text-sm text-[#252525]/80 mt-1">
          Серверный вызов Gemini API получает реальную сводку из Firestore. При недоступности ключа ошибка показывается явно, без имитации ответа.
        </p>
      </div>

      <form onSubmit={handleAsk} className="notebook-card p-5 space-y-3">
        <textarea
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          rows={3}
          placeholder="Спросите о состоянии источников, качестве парсинга, карантине или архитектуре..."
          className="w-full px-3 py-2 text-xs font-mono bg-[#F4EBD8] border border-[#174A83]/40 rounded focus:outline-none focus:border-[#174A83]"
        />
        <button
          type="submit"
          disabled={!isAdmin || loading || !prompt.trim()}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-mono bg-[#174A83] text-[#F4EBD8] rounded hover:bg-[#174A83]/90 disabled:opacity-40 cursor-pointer"
        >
          {loading ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
          Analyze Real Data
        </button>
      </form>

      {history.length === 0 ? (
        <div className="notebook-card-dashed p-8 text-center">
          <Bot className="w-8 h-8 text-[#174A83]/50 mx-auto mb-2" />
          <p className="font-notes text-sm text-[#174A83]">Запросов пока нет.</p>
        </div>
      ) : (
        <div className="space-y-4">
          {history.map((item, idx) => (
            <div key={idx} className={`notebook-card p-4 space-y-2 ${item.error ? 'border-[#C34438]' : ''}`}>
              <div className="font-mono text-xs font-semibold text-[#174A83]">Q: {item.q}</div>
              <pre className={`font-notes text-sm whitespace-pre-wrap break-words ${item.error ? 'text-[#C34438]' : 'text-[#252525]'}`}>
                {item.a}
              </pre>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export const MonitoringView: React.FC<{
  events: MonitoringEvent[];
  auditLogs: AuditLog[];
  isAdmin: boolean;
}> = ({ events, auditLogs, isAdmin }) => {
  const [severityFilter, setSeverityFilter] = useState('all');
  const filtered = events.filter((e) => severityFilter === 'all' || e.severity === severityFilter);

  return (
    <div className="space-y-6">
      <div className="border-b border-[#174A83]/25 pb-4 flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <p className="font-script text-sm text-[#174A83]">Лист 06 · Телеметрия и аудит</p>
          <h2 className="font-handwriting text-4xl font-bold text-[#174A83]">Monitoring & Audit Logs</h2>
        </div>
        <select
          value={severityFilter}
          onChange={(e) => setSeverityFilter(e.target.value)}
          className="px-3 py-2 text-xs font-mono bg-[#F4EBD8] border border-[#174A83]/40 rounded"
        >
          <option value="all">All Severities</option>
          <option value="info">info</option>
          <option value="warning">warning</option>
          <option value="error">error</option>
          <option value="critical">critical</option>
        </select>
      </div>

      <div className="notebook-card p-5">
        <h3 className="font-handwriting text-2xl font-bold text-[#174A83] mb-3">Monitoring Events</h3>
        {filtered.length === 0 ? (
          <p className="font-notes text-sm text-[#252525]/60">События отсутствуют.</p>
        ) : (
          <div className="divide-y divide-[#174A83]/15 max-h-[340px] overflow-y-auto">
            {filtered.map((ev) => (
              <div key={ev.id} className="py-2.5 text-xs">
                <div className="font-mono text-[11px] flex justify-between text-[#252525]/60">
                  <span>{ev.severity.toUpperCase()} · {ev.type}</span>
                  <span className="tabular-nums">{new Date(ev.timestamp).toLocaleString()}</span>
                </div>
                <div className="font-notes text-sm text-[#252525] mt-0.5">{ev.message}</div>
                {ev.details && <div className="font-mono text-[11px] text-[#252525]/65 mt-0.5">{ev.details}</div>}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="notebook-card p-5">
        <h3 className="font-handwriting text-2xl font-bold text-[#174A83] mb-3">Admin Audit Logs</h3>
        {!isAdmin ? (
          <p className="font-mono text-xs text-[#C34438]">Доступ к журналу аудита разрешён только администратору (защищено Firestore Rules).</p>
        ) : auditLogs.length === 0 ? (
          <p className="font-notes text-sm text-[#252525]/60">Записи аудита пока отсутствуют.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs font-mono">
              <thead>
                <tr className="border-b border-[#174A83]/30 text-[#174A83]">
                  <th className="py-2 px-2">Time</th>
                  <th className="py-2 px-2">Actor</th>
                  <th className="py-2 px-2">Action</th>
                  <th className="py-2 px-2">Target</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#174A83]/15">
                {auditLogs.map((log) => (
                  <tr key={log.id}>
                    <td className="py-2 px-2 tabular-nums whitespace-nowrap">{new Date(log.timestamp).toLocaleString()}</td>
                    <td className="py-2 px-2 truncate max-w-[160px]">{log.actor}</td>
                    <td className="py-2 px-2 font-semibold">{log.action}</td>
                    <td className="py-2 px-2 truncate max-w-[200px]">{log.target}</td>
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

export const SettingsView: React.FC<{
  settings: SystemSettings | null;
  scheduler?: SchedulerStatus | null;
  isAdmin: boolean;
  actorEmail: string;
  actorUid: string;
  onSaved: () => Promise<void>;
}> = ({ settings, scheduler, isAdmin, actorEmail, actorUid, onSaved }) => {
  const [autoHealEnabled, setAutoHealEnabled] = useState(settings?.autoHealEnabled ?? false);
  const [probeIntervalMinutes, setProbeIntervalMinutes] = useState(settings?.probeIntervalMinutes ?? 15);
  const [maxNodesPerSubscription, setMaxNodesPerSubscription] = useState(settings?.maxNodesPerSubscription ?? 30);
  const [maxFetchBytes, setMaxFetchBytes] = useState(settings?.maxFetchBytes ?? 2 * 1024 * 1024);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);

  React.useEffect(() => {
    if (!settings) return;
    setAutoHealEnabled(settings.autoHealEnabled);
    setProbeIntervalMinutes(settings.probeIntervalMinutes);
    setMaxNodesPerSubscription(settings.maxNodesPerSubscription);
    setMaxFetchBytes(settings.maxFetchBytes);
  }, [settings]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    setSaving(true);
    setMsg(null);
    try {
      await saveGlobalSettings({
        autoHealEnabled,
        probeIntervalMinutes,
        maxNodesPerSubscription,
        maxFetchBytes,
      });
      await apiFetch('/api/settings', {
        method: 'POST',
        body: JSON.stringify({
          autoHealEnabled,
          probeIntervalMinutes,
          maxNodesPerSubscription,
          maxFetchBytes,
        }),
      });
      await recordAuditLog(actorEmail, actorUid, 'UPDATE_SETTINGS', 'global_settings');
      await onSaved();
      setMsg('Настройки сохранены в Firestore и синхронизированы с backend.');
    } catch (err: any) {
      setMsg(err?.message || 'Ошибка сохранения настроек.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-[#174A83]/25 pb-4">
        <p className="font-script text-sm text-[#174A83]">Лист 07 · Системная конфигурация</p>
        <h2 className="font-handwriting text-4xl font-bold text-[#174A83]">Settings & Integrations</h2>
      </div>

      <form onSubmit={handleSave} className="notebook-card p-5 space-y-4">
        <label className="flex items-center gap-3 font-mono text-xs cursor-pointer">
          <input
            type="checkbox"
            checked={autoHealEnabled}
            onChange={(e) => setAutoHealEnabled(e.target.checked)}
            disabled={!isAdmin}
            className="w-4 h-4 accent-[#174A83]"
          />
          <span>Auto-Heal Flag (in-container scheduler {scheduler?.active ? 'ACTIVE' : 'PAUSED'})</span>
        </label>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <label className="block space-y-1 font-mono text-xs">
            <span>Probe Interval (minutes)</span>
            <input
              type="number"
              min={1}
              max={1440}
              value={probeIntervalMinutes}
              onChange={(e) => setProbeIntervalMinutes(Number(e.target.value))}
              disabled={!isAdmin}
              className="w-full px-3 py-2 bg-[#F4EBD8] border border-[#174A83]/40 rounded tabular-nums"
            />
          </label>
          <label className="block space-y-1 font-mono text-xs">
            <span>Max Nodes / Subscription</span>
            <input
              type="number"
              min={1}
              max={200}
              value={maxNodesPerSubscription}
              onChange={(e) => setMaxNodesPerSubscription(Number(e.target.value))}
              disabled={!isAdmin}
              className="w-full px-3 py-2 bg-[#F4EBD8] border border-[#174A83]/40 rounded tabular-nums"
            />
          </label>
          <label className="block space-y-1 font-mono text-xs">
            <span>Max Fetch Size (bytes)</span>
            <input
              type="number"
              min={1024}
              max={20000000}
              value={maxFetchBytes}
              onChange={(e) => setMaxFetchBytes(Number(e.target.value))}
              disabled={!isAdmin}
              className="w-full px-3 py-2 bg-[#F4EBD8] border border-[#174A83]/40 rounded tabular-nums"
            />
          </label>
        </div>

        <button
          type="submit"
          disabled={!isAdmin || saving}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-mono bg-[#174A83] text-[#F4EBD8] rounded hover:bg-[#174A83]/90 disabled:opacity-40 cursor-pointer"
        >
          <Save className="w-3.5 h-3.5" />
          Save Settings
        </button>

        {msg && <div className="font-mono text-xs text-[#174A83]">{msg}</div>}
      </form>

      <div className="notebook-card-dashed p-5 space-y-2 font-mono text-xs">
        <div className="font-semibold text-[#174A83]">External Integrations Status (Honest Check)</div>
        <div className="flex justify-between"><span>Firebase Firestore & Auth</span><span className="text-[#397A55]">CONFIGURED</span></div>
        <div className="flex justify-between">
          <span>In-Container Background Scheduler</span>
          <span className={scheduler?.active ? 'text-[#397A55]' : 'text-[#E89A36]'}>
            {scheduler?.active ? `ACTIVE (${scheduler.intervalMinutes}m)` : 'PAUSED'}
          </span>
        </div>
        <div className="flex justify-between"><span>Cloud Run Jobs / External Worker</span><span className="text-[#C34438]">NOT CONFIGURED</span></div>
        <div className="flex justify-between"><span>Telegram Bot & Auth</span><span className="text-[#174A83]">SEE TELEGRAM TAB</span></div>
        <div className="flex justify-between"><span>GeoIP / ASN Provider</span><span className="text-[#C34438]">NOT CONFIGURED</span></div>
        <div className="flex justify-between"><span>Full VPN Tunnel Worker (xray/sing-box)</span><span className="text-[#C34438]">NOT CONFIGURED</span></div>
      </div>
    </div>
  );
};

export const NotImplementedView: React.FC<{ title: string; phase: string; description: string }> = ({
  title,
  phase,
  description,
}) => (
  <div className="notebook-card p-10 text-center space-y-3">
    <div className="inline-block red-stamp px-3 py-1 text-lg">NOT IMPLEMENTED · {phase}</div>
    <h2 className="font-handwriting text-4xl font-bold text-[#174A83]">{title}</h2>
    <p className="font-notes text-base text-[#252525]/80 max-w-xl mx-auto">{description}</p>
    <p className="font-mono text-xs text-[#252525]/60">
      Фиктивные данные и заглушки отключены. Этот раздел будет подключён на соответствующей фазе разработки.
    </p>
  </div>
);
