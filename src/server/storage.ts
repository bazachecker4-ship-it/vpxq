import type {
  Agent,
  AuditLog,
  FamilyProfile,
  MonitoringEvent,
  QuarantineItem,
  Source,
  SourceRun,
  Subscription,
  SystemSettings,
  VpnNode,
} from '../types/index.js';
import { ALL_REAL_SOURCES, catalogEntryToSource } from '../data/realSourcesCatalog.js';

/**
 * In-memory runtime cache and SSE event bus for backend compute workers.
 * NOTE: Authoritative persistent storage lives in Firebase Firestore.
 * Starts completely empty — never seeds fabricated nodes, latencies, or sources.
 */
export class NexusStorage {
  public sources: Map<string, Source> = new Map();
  public sourceRuns: SourceRun[] = [];
  public nodes: Map<string, VpnNode> = new Map();
  public quarantineItems: QuarantineItem[] = [];
  public agents: Map<string, Agent> = new Map();
  public subscriptions: Map<string, Subscription> = new Map();
  public profiles: Map<string, FamilyProfile> = new Map();
  public monitoringEvents: MonitoringEvent[] = [];
  public auditLogs: AuditLog[] = [];
  public settings: SystemSettings;

  private sseClients: Set<(data: string) => void> = new Set();

  constructor() {
    this.settings = {
      id: 'global_settings',
      autoHealEnabled: false,
      probeIntervalMinutes: 15,
      maxNodesPerSubscription: 30,
      maxFetchBytes: 2 * 1024 * 1024,
      rankingWeights: {
        connectionSuccess: 25,
        stability: 20,
        speed: 20,
        latency: 15,
        regionalAvailability: 10,
        freshness: 5,
        sourceReputation: 5,
      },
      updatedAt: new Date().toISOString(),
    };

    this.initializeAgents();
    this.initializeRealSources();
  }

  private initializeRealSources() {
    for (const entry of ALL_REAL_SOURCES) {
      const src = catalogEntryToSource(entry);
      src.category = entry.category;
      this.sources.set(src.id, src);
    }
  }

  public subscribeSse(client: (data: string) => void): () => void {
    this.sseClients.add(client);
    return () => this.sseClients.delete(client);
  }

  public emitEvent(event: Omit<MonitoringEvent, 'id' | 'timestamp'>) {
    const fullEvent: MonitoringEvent = {
      ...event,
      id: `ev_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
    };
    this.monitoringEvents.unshift(fullEvent);
    if (this.monitoringEvents.length > 500) {
      this.monitoringEvents = this.monitoringEvents.slice(0, 500);
    }

    const payload = JSON.stringify(fullEvent);
    for (const client of this.sseClients) {
      try {
        client(payload);
      } catch {
        this.sseClients.delete(client);
      }
    }
    return fullEvent;
  }

  public logAudit(actor: string, action: string, target: string, details?: string, actorUid?: string) {
    const entry: AuditLog = {
      id: `audit_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      actor,
      actorUid,
      action,
      target,
      details,
      timestamp: new Date().toISOString(),
    };
    this.auditLogs.unshift(entry);
    if (this.auditLogs.length > 200) {
      this.auditLogs = this.auditLogs.slice(0, 200);
    }
    return entry;
  }

  private initializeAgents() {
    const now = '';
    const agentSpecs: Array<{ id: string; code: string; name: string; task: string; phase: string; status: Agent['status'] }> = [
      { id: 'agent_1', code: 'SOURCE_HUNTER', name: 'Source Hunter', task: 'Search public GitHub repositories for open VPN configuration lists (read-only API).', phase: 'PHASE 2', status: 'idle' },
      { id: 'agent_2', code: 'COLLECTOR', name: 'Collector', task: 'Fetch raw payloads via SSRF-guarded HTTP/HTTPS with byte limits and format detection.', phase: 'PHASE 2', status: 'idle' },
      { id: 'agent_3', code: 'PARSER', name: 'Multi-Protocol Parser', task: 'Parse VLESS, VMess, Trojan, Shadowsocks, Hysteria2, SOCKS5, HTTP, WireGuard, Clash YAML, and sing-box JSON.', phase: 'PHASE 2', status: 'idle' },
      { id: 'agent_4', code: 'PROBE', name: 'Endpoint Prober', task: 'Run DNS, TCP connectivity, and TLS handshake checks (does not claim full VPN tunneling).', phase: 'PHASE 3', status: 'idle' },
      { id: 'agent_5', code: 'NETWORK_INTEL', name: 'Network Intelligence', task: 'Analyze historical probe series and failure trends.', phase: 'PHASE 4', status: 'not_implemented' },
      { id: 'agent_6', code: 'RANKING_ENGINE', name: 'Ranking Engine', task: 'Calculate weighted scores with confidence reduction for missing probe data.', phase: 'PHASE 3', status: 'idle' },
      { id: 'agent_7', code: 'PERSONAL_ROUTER', name: 'Personal Router', task: 'Build personalized pools per region, client format, and profile limits.', phase: 'PHASE 5', status: 'not_implemented' },
      { id: 'agent_8', code: 'MONITORING', name: 'Continuous Monitor', task: 'Scheduled background re-probing via Cloud Run Jobs / Scheduler.', phase: 'PHASE 4', status: 'not_implemented' },
      { id: 'agent_9', code: 'SELF_HEALING', name: 'Self-Healing Engine', task: 'Automatically rotate degraded nodes out of subscription pools and keep history.', phase: 'PHASE 4', status: 'not_implemented' },
      { id: 'agent_10', code: 'AI_ASSISTANT', name: 'Gemini AI Assistant', task: 'Read-only network diagnostics and configuration analysis via server-side Gemini API.', phase: 'PHASE 1+', status: 'idle' },
    ];

    for (const spec of agentSpecs) {
      this.agents.set(spec.id, {
        id: spec.id,
        name: spec.name,
        code: spec.code,
        description: spec.task,
        task: spec.task,
        phase: spec.phase,
        status: spec.status,
        lastRunAt: now,
        processedCount: 0,
        errorCount: 0,
        logs: [],
      });
    }
  }

  public stripNodeSecrets(node: VpnNode): VpnNode {
    const { rawConfig: _raw, ...safe } = node;
    return safe;
  }

  public getDashboardMetrics() {
    const allNodes = Array.from(this.nodes.values());
    const verifiedHandshake = allNodes.filter((n) => n.probeStatus === 'tunnel_ok' || n.probeStatus === 'handshake_ok');
    const reachableOnly = allNodes.filter((n) => n.probeStatus === 'reachable');
    const untested = allNodes.filter((n) => n.probeStatus === 'untested');
    const offlineNodes = allNodes.filter((n) => n.probeStatus === 'offline');
    const measured = [...verifiedHandshake, ...reachableOnly].filter((n) => n.latencyMs > 0);
    const avgLatency = measured.length > 0
      ? Math.round(measured.reduce((acc, n) => acc + n.latencyMs, 0) / measured.length)
      : null;
    const testedTotal = verifiedHandshake.length + reachableOnly.length + offlineNodes.length;
    const health = testedTotal > 0
      ? Math.round(((verifiedHandshake.length + reachableOnly.length) / testedTotal) * 100)
      : null;

    return {
      totalNodes: allNodes.length,
      onlineNodes: verifiedHandshake.length,
      reachableOnlyNodes: reachableOnly.length,
      untestedNodes: untested.length,
      offlineNodes: offlineNodes.length,
      quarantinedCount: this.quarantineItems.length,
      activeSources: Array.from(this.sources.values()).filter((s) => s.status === 'active').length,
      activeSubscriptions: this.subscriptions.size,
      activeProbes: Array.from(this.agents.values()).filter((a) => a.code === 'PROBE' && a.status === 'running').length,
      averageLatencyMs: avgLatency,
      networkHealthPct: health,
    };
  }
}

export const storage = new NexusStorage();
