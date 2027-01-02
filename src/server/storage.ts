import type {
  Agent,
  AuditLog,
  CurationPolicy,
  FamilyProfile,
  MonitoringEvent,
  QuarantineItem,
  Source,
  SourceRun,
  Subscription,
  SystemSettings,
  VpnNode,
} from '../types/index.ts';
import { ALL_REAL_SOURCES, RUSSIA_WHITELIST_SOURCES, catalogEntryToSource } from '../data/realSourcesCatalog.ts';

const RU_SOURCE_IDS = new Set(RUSSIA_WHITELIST_SOURCES.map((s) => s.id));

export interface SourceFetchMeta {
  etag?: string;
  lastModified?: string;
  consecutiveErrors: number;
  nextAllowedAt: number;
  lastContentHash?: string;
}

/**
 * In-memory runtime cache and SSE event bus for backend compute workers.
 * NOTE: Authoritative persistent storage lives in Firebase Firestore.
 * Starts completely empty — never seeds fabricated nodes, latencies, or sources.
 */
export class NexusStorage {
  public sources: Map<string, Source> = new Map();
  public sourceFetchMeta: Map<string, SourceFetchMeta> = new Map();
  public sourceRuns: SourceRun[] = [];
  public nodes: Map<string, VpnNode> = new Map();
  public quarantineItems: QuarantineItem[] = [];
  public agents: Map<string, Agent> = new Map();
  public subscriptions: Map<string, Subscription> = new Map();
  public profiles: Map<string, FamilyProfile> = new Map();
  public monitoringEvents: MonitoringEvent[] = [];
  public auditLogs: AuditLog[] = [];
  public settings: SystemSettings;

  public poolVersion = 1;
  private cachedTop30Version = -1;
  private cachedTop30All: VpnNode[] = [];
  private cachedTop30Ru: VpnNode[] = [];
  public curationPolicy: CurationPolicy;

  private sseClients: Set<(data: string) => void> = new Set();

  constructor() {
    this.settings = {
      id: 'global_settings',
      autoHealEnabled: true,
      probeIntervalMinutes: 10,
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

    this.curationPolicy = {
      maxLatencyMs: 900,
      autoPruneOffline: true,
      autoPruneSlow: true,
      preferredCountries: [],
      lastCuratedAt: null,
      lastCuratedSummary: null,
      removedCountTotal: 0,
      addedCountTotal: 0,
    };

    this.initializeAgents();
    this.initializeRealSources();
  }

  public markPoolMutated() {
    this.poolVersion += 1;
  }

  /**
   * Removes dead/offline nodes and optionally nodes slower than maxLatencyMs.
   * Used by both the AI Agent and the background self-healing scheduler.
   */
  public pruneBadNodes(options: {
    removeOffline?: boolean;
    maxLatencyMs?: number | null;
    countryCode?: string;
    actor?: string;
  } = {}): { removedOffline: number; removedSlow: number; totalRemoved: number; remaining: number } {
    const removeOffline = options.removeOffline !== false;
    const maxLat =
      typeof options.maxLatencyMs === 'number' && options.maxLatencyMs > 0
        ? options.maxLatencyMs
        : this.curationPolicy.autoPruneSlow
        ? this.curationPolicy.maxLatencyMs
        : null;
    const targetCountry = (options.countryCode || '').trim().toUpperCase();

    let removedOffline = 0;
    let removedSlow = 0;

    for (const [id, n] of this.nodes.entries()) {
      if (targetCountry && targetCountry !== 'ALL' && (n.countryCode || '').toUpperCase() !== targetCountry) {
        continue;
      }
      if (removeOffline && n.probeStatus === 'offline') {
        this.nodes.delete(id);
        removedOffline++;
        continue;
      }
      if (
        maxLat !== null &&
        n.probeStatus !== 'untested' &&
        n.latencyMs > 0 &&
        n.latencyMs > maxLat
      ) {
        this.nodes.delete(id);
        removedSlow++;
      }
    }

    const totalRemoved = removedOffline + removedSlow;
    if (totalRemoved > 0) {
      this.curationPolicy.removedCountTotal += totalRemoved;
      this.curationPolicy.lastCuratedAt = new Date().toISOString();
      this.curationPolicy.lastCuratedSummary = `${options.actor || 'AI'}: удалено ${totalRemoved} (offline: ${removedOffline}, >${maxLat ?? '—'}ms: ${removedSlow})`;
      this.markPoolMutated();
    }

    return {
      removedOffline,
      removedSlow,
      totalRemoved,
      remaining: this.nodes.size,
    };
  }

  public isNodeRuWhitelist(node: VpnNode): boolean {
    if (RU_SOURCE_IDS.has(node.sourceId)) return true;
    return (node.sourceIds || []).some((sid) => RU_SOURCE_IDS.has(sid));
  }

  /**
   * Rebuilds and caches materialized Top-30 slices only when `poolVersion` changed.
   * Ensures host/IP diversity so Top-30 is not monopolized by identical endpoints.
   */
  public getMaterializedTop30(ruPriority: boolean = true): VpnNode[] {
    if (this.cachedTop30Version !== this.poolVersion) {
      this.rebuildTop30Indexes();
    }
    return ruPriority ? this.cachedTop30Ru : this.cachedTop30All;
  }

  private rebuildTop30Indexes() {
    const usable = Array.from(this.nodes.values()).filter(
      (n) => n.probeStatus !== 'offline' && Boolean(n.rawConfig) && Boolean(n.hostname) && n.port >= 1 && n.port <= 65535
    );

    const statusWeight = (s: VpnNode['probeStatus']) =>
      s === 'tunnel_ok' ? 4 : s === 'handshake_ok' ? 3 : s === 'reachable' ? 2 : 1;

    const pickDiverseTop = (list: VpnNode[], maxCount: number): VpnNode[] => {
      const result: VpnNode[] = [];
      const hostCounts = new Map<string, number>();
      const overflow: VpnNode[] = [];

      for (const n of list) {
        const hostKey = n.hostname.toLowerCase();
        const used = hostCounts.get(hostKey) || 0;
        if (used < 2) {
          hostCounts.set(hostKey, used + 1);
          result.push(n);
          if (result.length >= maxCount) return result;
        } else {
          overflow.push(n);
        }
      }

      for (const n of overflow) {
        if (result.length >= maxCount) break;
        result.push(n);
      }
      return result;
    };

    const sortedAll = [...usable].sort((a, b) => {
      const diff = statusWeight(b.probeStatus) - statusWeight(a.probeStatus);
      if (diff !== 0) return diff;
      const latA = a.latencyMs > 0 ? a.latencyMs : 99999;
      const latB = b.latencyMs > 0 ? b.latencyMs : 99999;
      return latA - latB;
    });

    const sortedRuFirst = [...usable].sort((a, b) => {
      const ruA = this.isNodeRuWhitelist(a) ? 1 : 0;
      const ruB = this.isNodeRuWhitelist(b) ? 1 : 0;
      const scoreA = statusWeight(a.probeStatus) * 2 + ruA;
      const scoreB = statusWeight(b.probeStatus) * 2 + ruB;
      if (scoreB !== scoreA) return scoreB - scoreA;
      const latA = a.latencyMs > 0 ? a.latencyMs : 99999;
      const latB = b.latencyMs > 0 ? b.latencyMs : 99999;
      return latA - latB;
    });

    this.cachedTop30All = pickDiverseTop(sortedAll, 30);
    this.cachedTop30Ru = pickDiverseTop(sortedRuFirst, 30);
    this.cachedTop30Version = this.poolVersion;
  }

  /**
   * Prunes dead offline nodes when pool exceeds maxRetained so memory stays bounded.
   */
  public pruneOfflineNodes(maxRetained: number = 2400): number {
    if (this.nodes.size <= maxRetained) return 0;
    const offline = Array.from(this.nodes.values())
      .filter((n) => n.probeStatus === 'offline')
      .sort((a, b) => (a.lastChecked || '').localeCompare(b.lastChecked || ''));

    let removed = 0;
    for (const n of offline) {
      if (this.nodes.size <= maxRetained) break;
      this.nodes.delete(n.id);
      removed++;
    }
    if (removed > 0) this.markPoolMutated();
    return removed;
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
      { id: 'agent_2', code: 'COLLECTOR', name: 'Collector', task: 'Fetch raw payloads via SSRF-guarded HTTP/HTTPS with ETag 304 cache and 8-thread pool.', phase: 'PHASE 2', status: 'idle' },
      { id: 'agent_3', code: 'PARSER', name: 'Multi-Protocol Parser', task: 'Chunked non-blocking parser for VLESS, VMess, Trojan, SS, Hysteria2, Clash, sing-box.', phase: 'PHASE 2', status: 'idle' },
      { id: 'agent_4', code: 'PROBE', name: 'Endpoint Prober', task: 'Run 8-thread parallel DNS, TCP, and TLS handshake checks with per-host lock.', phase: 'PHASE 3', status: 'idle' },
      { id: 'agent_5', code: 'NETWORK_INTEL', name: 'Network Intelligence', task: 'Analyze historical probe series and failure trends.', phase: 'PHASE 4', status: 'not_implemented' },
      { id: 'agent_6', code: 'RANKING_ENGINE', name: 'Ranking Engine', task: 'Calculate weighted scores and maintain materialized Top-30 pool index.', phase: 'PHASE 3', status: 'idle' },
      { id: 'agent_7', code: 'PERSONAL_ROUTER', name: 'Personal Router', task: 'Build personalized pools per region, client format, and profile limits.', phase: 'PHASE 5', status: 'not_implemented' },
      { id: 'agent_8', code: 'MONITORING', name: 'Continuous Monitor', task: 'Scheduled background re-probing via Cloud Run Jobs / Scheduler.', phase: 'PHASE 4', status: 'idle' },
      { id: 'agent_9', code: 'SELF_HEALING', name: 'Self-Healing Engine', task: 'Automatically rotate degraded nodes out of Top-30 subscription pool.', phase: 'PHASE 4', status: 'idle' },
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
