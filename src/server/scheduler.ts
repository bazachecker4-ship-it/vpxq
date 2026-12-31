import { ALL_REAL_SOURCES } from '../data/realSourcesCatalog.js';
import type { SchedulerStatus } from '../types/index.js';
import { AgentOrchestrator } from './agents.js';
import { probeNode, updateNodeWithProbe } from './probers.js';
import { realtimeHub } from './realtime.js';
import { storage } from './storage.js';

/**
 * Honest in-container periodic scheduler (Stage 1 Worker).
 * Rotates through the 66 verified GitHub feeds and runs real DNS/TCP/TLS probes
 * without blocking HTTP requests or overlapping concurrent ticks.
 */
class BackgroundScheduler {
  private timer: NodeJS.Timeout | null = null;
  private active = false;
  private runningNow = false;
  private lastRunAt: string | null = null;
  private nextRunAt: string | null = null;
  private runsCount = 0;
  private sourceCursor = 0;
  private lastSummary: string | null = null;
  private lastError: string | null = null;

  public getStatus(): SchedulerStatus {
    return {
      mode: 'in-container',
      active: this.active,
      runningNow: this.runningNow,
      intervalMinutes: storage.settings.probeIntervalMinutes || 15,
      lastRunAt: this.lastRunAt,
      nextRunAt: this.nextRunAt,
      runsCount: this.runsCount,
      sourceCursor: this.sourceCursor,
      totalCatalogSources: ALL_REAL_SOURCES.length,
      lastSummary: this.lastSummary,
      lastError: this.lastError,
    };
  }

  public start(): SchedulerStatus {
    if (this.active) return this.getStatus();
    this.active = true;
    this.scheduleNextTick();
    realtimeHub.pushAgentEntry({
      kind: 'result',
      agent: 'SCHEDULER',
      title: 'Фоновый планировщик запущен',
      message: `Интервал: каждые ${storage.settings.probeIntervalMinutes} мин · Автосбор по 2 фида из ${ALL_REAL_SOURCES.length} + проверка 5 узлов.`,
    });
    return this.getStatus();
  }

  public stop(): SchedulerStatus {
    this.active = false;
    this.nextRunAt = null;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    realtimeHub.pushAgentEntry({
      kind: 'action',
      agent: 'SCHEDULER',
      title: 'Фоновый планировщик поставлен на паузу',
      message: `Выполнено циклов: ${this.runsCount}.`,
    });
    return this.getStatus();
  }

  public reschedule() {
    if (!this.active) return;
    if (this.timer) clearTimeout(this.timer);
    this.scheduleNextTick();
  }

  private scheduleNextTick() {
    if (!this.active) return;
    const mins = Math.max(1, Math.min(1440, storage.settings.probeIntervalMinutes || 15));
    const ms = mins * 60_000;
    this.nextRunAt = new Date(Date.now() + ms).toISOString();
    this.timer = setTimeout(async () => {
      await this.runOnce('scheduled');
      if (this.active) this.scheduleNextTick();
    }, ms);
  }

  public async runOnce(trigger: 'manual' | 'scheduled' = 'manual'): Promise<SchedulerStatus> {
    if (this.runningNow) {
      return this.getStatus();
    }
    this.runningNow = true;
    this.lastError = null;
    const startedAt = new Date().toISOString();

    try {
      realtimeHub.pushAgentEntry({
        kind: 'thought',
        agent: 'SCHEDULER',
        title: trigger === 'manual' ? 'Ручной цикл планировщика' : 'Плановый цикл обновления пула',
        message: 'Выбираю следующую пару источников из каталога и отбираю непроверенные узлы для DNS/TCP/TLS-зонда.',
      });

      // 1. Collect next 2 catalog feeds cleanly
      const batch: typeof ALL_REAL_SOURCES = [];
      for (let i = 0; i < 2 && ALL_REAL_SOURCES.length > 0; i++) {
        batch.push(ALL_REAL_SOURCES[this.sourceCursor % ALL_REAL_SOURCES.length]);
        this.sourceCursor = (this.sourceCursor + 1) % ALL_REAL_SOURCES.length;
      }

      let imported = 0;
      let errors = 0;
      for (const entry of batch) {
        const res = await AgentOrchestrator.ingestFromUrl(
          { id: entry.id, name: entry.name, url: entry.url },
          512 * 1024
        );
        const live = storage.sources.get(entry.id);
        if (live) {
          live.lastCheckedAt = res.run.timestamp;
          live.status = res.run.status === 'error' ? 'error' : 'active';
          live.totalNodes = res.run.importedCount;
          live.quarantinedNodes = res.run.quarantinedCount;
          live.duplicateNodes = res.run.duplicateCount;
          live.lastError = res.run.errorMessage;
        }
        if (res.run.status === 'error') errors++;
        imported += res.run.importedCount;
      }

      // 2. Probe up to 5 untested or oldest-checked non-offline nodes
      const candidates = Array.from(storage.nodes.values())
        .sort((a, b) => {
          if (a.probeStatus === 'untested' && b.probeStatus !== 'untested') return -1;
          if (a.probeStatus !== 'untested' && b.probeStatus === 'untested') return 1;
          return (a.lastChecked || '').localeCompare(b.lastChecked || '');
        })
        .slice(0, 5);

      let tlsOk = 0;
      let tcpOk = 0;
      let offCount = 0;
      for (const node of candidates) {
        const probeRes = await probeNode(node);
        const updated = updateNodeWithProbe(node, probeRes);
        storage.nodes.set(updated.id, updated);
        if (updated.probeStatus === 'handshake_ok') tlsOk++;
        else if (updated.probeStatus === 'reachable') tcpOk++;
        else if (updated.probeStatus === 'offline') offCount++;
      }

      this.runsCount += 1;
      this.lastRunAt = startedAt;
      this.lastSummary = `Фидов: ${batch.length} (+${imported} узлов, ошибок ${errors}) · Пробы: ${candidates.length} (TLS ${tlsOk}, TCP ${tcpOk}, Offline ${offCount})`;

      storage.emitEvent({
        type: 'agent',
        severity: errors > 0 ? 'warning' : 'info',
        message: `Scheduler cycle #${this.runsCount}: ${this.lastSummary}`,
      });
      realtimeHub.pushAgentEntry({
        kind: 'result',
        agent: 'SCHEDULER',
        title: `Цикл #${this.runsCount} завершён`,
        message: `${this.lastSummary}. Всего в пуле: ${storage.nodes.size} узлов.`,
      });
    } catch (err: any) {
      this.lastError = String(err?.message || 'Scheduler tick failed').slice(0, 300);
      realtimeHub.pushAgentEntry({
        kind: 'error',
        agent: 'SCHEDULER',
        title: 'Сбой цикла планировщика',
        message: this.lastError,
      });
    } finally {
      this.runningNow = false;
    }

    return this.getStatus();
  }
}

export const backgroundScheduler = new BackgroundScheduler();
