import { ALL_REAL_SOURCES } from '../data/realSourcesCatalog.ts';
import type { SchedulerStatus } from '../types/index.ts';
import { AgentOrchestrator } from './agents.ts';
import { probeNode, updateNodeWithProbe } from './probers.ts';
import { realtimeHub } from './realtime.ts';
import { storage } from './storage.ts';
import { workerPool } from './workerPool.ts';

/**
 * Honest in-container periodic scheduler (Stage 1 Worker).
 * Rotates through the 66 verified GitHub feeds and runs parallel 8-thread DNS/TCP/TLS probes
 * via AsyncWorkerPool with per-host locking, backoff skipping, and continuous Top-30 upkeep.
 */
class BackgroundScheduler {
  private timer: NodeJS.Timeout | null = null;
  private watchdogTimer: NodeJS.Timeout | null = null;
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
      intervalMinutes: storage.settings.probeIntervalMinutes || 10,
      lastRunAt: this.lastRunAt,
      nextRunAt: this.nextRunAt,
      runsCount: this.runsCount,
      sourceCursor: this.sourceCursor,
      totalCatalogSources: ALL_REAL_SOURCES.length,
      lastSummary: this.lastSummary,
      lastError: this.lastError,
      workerPool: workerPool.getStatus(),
      topPoolSize: storage.getMaterializedTop30(true).length,
    };
  }

  public start(): SchedulerStatus {
    if (this.active) {
      this.ensureWatchdog();
      if (!this.timer && !this.runningNow) this.scheduleNextTick();
      return this.getStatus();
    }
    this.active = true;
    this.scheduleNextTick();
    this.ensureWatchdog();
    realtimeHub.pushAgentEntry({
      kind: 'result',
      agent: 'SCHEDULER',
      title: 'Фоновый планировщик запущен (автономно)',
      message: `Интервал: каждые ${storage.settings.probeIntervalMinutes} мин · Пул до ${workerPool.getLimit()} потоков (4 фида + 12 проб/цикл) · Работает даже при 0 пользователей онлайн.`,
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
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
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

  private ensureWatchdog() {
    if (this.watchdogTimer) return;
    // Self-healing supervisor runs completely independently of connected browser clients
    this.watchdogTimer = setInterval(() => {
      if (!this.active) return;
      if (!this.timer && !this.runningNow) {
        this.scheduleNextTick();
      }
    }, 60_000);
  }

  private scheduleNextTick() {
    if (!this.active) return;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const mins = Math.max(1, Math.min(1440, storage.settings.probeIntervalMinutes || 10));
    const ms = mins * 60_000;
    this.nextRunAt = new Date(Date.now() + ms).toISOString();
    this.timer = setTimeout(async () => {
      this.timer = null;
      try {
        await this.runOnce('scheduled');
      } catch (err: any) {
        this.lastError = String(err?.message || 'Unexpected scheduler tick error').slice(0, 300);
      } finally {
        if (this.active) this.scheduleNextTick();
      }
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
        title: trigger === 'manual' ? 'Ручной параллельный цикл' : 'Плановый параллельный цикл',
        message: `Запускаю сбор 4 фидов (ETag 304 + backoff) и параллельную проверку 12 узлов в пуле (${workerPool.getLimit()} потоков).`,
      });

      // 1. Collect up to 4 eligible catalog feeds skipping hosts still in adaptive error backoff
      const nowMs = Date.now();
      const batch: typeof ALL_REAL_SOURCES = [];
      let scanned = 0;
      while (batch.length < 4 && scanned < ALL_REAL_SOURCES.length && ALL_REAL_SOURCES.length > 0) {
        const candidate = ALL_REAL_SOURCES[this.sourceCursor % ALL_REAL_SOURCES.length];
        this.sourceCursor = (this.sourceCursor + 1) % ALL_REAL_SOURCES.length;
        scanned++;
        const meta = storage.sourceFetchMeta.get(candidate.id);
        if (meta && meta.nextAllowedAt > nowMs) {
          continue;
        }
        batch.push(candidate);
      }

      let imported = 0;
      let cached304 = 0;
      let errors = 0;

      const fetchResults = await workerPool.mapConcurrent(
        batch,
        async (entry) => {
          const res = await AgentOrchestrator.ingestFromUrl(
            { id: entry.id, name: entry.name, url: entry.url },
            512 * 1024
          );
          const live = storage.sources.get(entry.id);
          if (live) {
            live.lastCheckedAt = res.run.timestamp;
            live.status = res.run.status === 'error' ? 'error' : 'active';
            if (res.run.detectedFormat !== 'http-304-cached') {
              live.totalNodes = res.run.importedCount;
              live.quarantinedNodes = res.run.quarantinedCount;
              live.duplicateNodes = res.run.duplicateCount;
            }
            live.lastError = res.run.errorMessage;
          }
          return res;
        },
        {
          priority: trigger === 'manual' ? 'high' : 'background',
          labelPrefix: 'sched-feed',
          getHostKey: (entry) => {
            try {
              return new URL(entry.url).hostname;
            } catch {
              return entry.id;
            }
          },
        }
      );

      for (const item of fetchResults) {
        if (!item.ok) {
          errors++;
        } else {
          if (item.value.run.status === 'error') errors++;
          if (item.value.run.detectedFormat === 'http-304-cached') cached304++;
          imported += item.value.run.importedCount;
        }
      }

      // 2. Probe up to 12 untested / oldest-checked / top candidates in parallel with per-host lock
      const candidates = Array.from(storage.nodes.values())
        .sort((a, b) => {
          if (a.probeStatus === 'untested' && b.probeStatus !== 'untested') return -1;
          if (a.probeStatus !== 'untested' && b.probeStatus === 'untested') return 1;
          if (a.probeStatus !== 'offline' && b.probeStatus === 'offline') return -1;
          if (a.probeStatus === 'offline' && b.probeStatus !== 'offline') return 1;
          return (a.lastChecked || '').localeCompare(b.lastChecked || '');
        })
        .slice(0, 12);

      let tlsOk = 0;
      let tcpOk = 0;
      let offCount = 0;

      const probeResults = await workerPool.mapConcurrent(
        candidates,
        async (node) => {
          const probeRes = await probeNode(node);
          const updated = updateNodeWithProbe(node, probeRes);
          storage.nodes.set(updated.id, updated);
          return updated;
        },
        {
          priority: trigger === 'manual' ? 'high' : 'background',
          labelPrefix: 'sched-probe',
          getHostKey: (node) => node.hostname,
        }
      );

      for (const r of probeResults) {
        if (!r.ok) continue;
        const updated = r.value;
        if (updated.probeStatus === 'handshake_ok' || updated.probeStatus === 'tunnel_ok') tlsOk++;
        else if (updated.probeStatus === 'reachable') tcpOk++;
        else if (updated.probeStatus === 'offline') offCount++;
      }

      storage.markPoolMutated();
      let pruned = 0;
      if (storage.settings.autoHealEnabled) {
        if (storage.curationPolicy.autoPruneOffline || storage.curationPolicy.autoPruneSlow) {
          const heal = storage.pruneBadNodes({
            removeOffline: storage.curationPolicy.autoPruneOffline,
            maxLatencyMs: storage.curationPolicy.autoPruneSlow ? storage.curationPolicy.maxLatencyMs : null,
            actor: 'SCHEDULER',
          });
          pruned += heal.totalRemoved;
        }
        pruned += storage.pruneOfflineNodes(2400);
      }
      const top30 = storage.getMaterializedTop30(true);

      this.runsCount += 1;
      this.lastRunAt = startedAt;
      this.lastSummary = `Фидов: ${batch.length} (+${imported}, 304: ${cached304}, err: ${errors}) · Пробы: ${candidates.length} (TLS ${tlsOk}, TCP ${tcpOk}, Off ${offCount}) · Топ-30: ${top30.length}${pruned > 0 ? ` · Очищено: ${pruned}` : ''}`;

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

