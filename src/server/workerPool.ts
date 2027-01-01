import type { WorkerPoolStatus } from '../types/index.ts';

type Priority = 'high' | 'background';

interface QueuedTask<T> {
  id: number;
  priority: Priority;
  hostKey?: string;
  label: string;
  timeoutMs?: number;
  fn: () => Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
  enqueuedAt: number;
}

/**
 * Advanced Asynchronous Parallel Worker Pool:
 * - High vs Background priority preemption
 * - Per-host exclusivity locks (prevents rate-limit storms & RTT skew)
 * - Safe per-task timeout guards (no zombie workers)
 * - Adaptive Governor Modes (balanced / turbo / power_save)
 * - Real-time throughput (tasks/min) and RSS memory metrics
 */
class AsyncWorkerPool {
  private concurrencyLimit = 8;
  private activeWorkers = 0;
  private highQueue: QueuedTask<any>[] = [];
  private bgQueue: QueuedTask<any>[] = [];
  private activeHosts = new Set<string>();
  private paused = false;
  private nextId = 1;
  private governorMode: 'balanced' | 'turbo' | 'power_save' = 'balanced';

  private completedTasks = 0;
  private failedTasks = 0;
  private etagCacheHits = 0;
  private totalDurationMs = 0;
  private recentCompletions: number[] = []; // Timestamps of completions in last 60s

  public getLimit(): number {
    return this.concurrencyLimit;
  }

  public setLimit(limit: number): WorkerPoolStatus {
    const clamped = Math.max(1, Math.min(8, Math.round(limit)));
    this.concurrencyLimit = clamped;
    this.pump();
    return this.getStatus();
  }

  public setGovernorMode(mode: 'balanced' | 'turbo' | 'power_save'): WorkerPoolStatus {
    this.governorMode = mode;
    if (mode === 'turbo') {
      this.concurrencyLimit = 8;
    } else if (mode === 'power_save') {
      this.concurrencyLimit = 2;
    } else {
      this.concurrencyLimit = 6;
    }
    this.pump();
    return this.getStatus();
  }

  public pauseBackground(): WorkerPoolStatus {
    this.paused = true;
    return this.getStatus();
  }

  public resumeBackground(): WorkerPoolStatus {
    this.paused = false;
    this.pump();
    return this.getStatus();
  }

  public drainBackgroundQueue(): { dropped: number; status: WorkerPoolStatus } {
    const dropped = this.bgQueue.length;
    while (this.bgQueue.length > 0) {
      const task = this.bgQueue.shift();
      task?.reject(new Error('Background task cancelled by queue drain.'));
    }
    return { dropped, status: this.getStatus() };
  }

  public recordEtagHit() {
    this.etagCacheHits += 1;
  }

  private cleanOldThroughputTimestamps(now: number) {
    const cutoff = now - 60_000;
    while (this.recentCompletions.length > 0 && this.recentCompletions[0] < cutoff) {
      this.recentCompletions.shift();
    }
  }

  public getStatus(): WorkerPoolStatus {
    const now = Date.now();
    this.cleanOldThroughputTimestamps(now);
    let memRss = 0;
    try {
      memRss = Math.round(process.memoryUsage().rss / (1024 * 1024));
    } catch {
      memRss = 0;
    }

    return {
      concurrencyLimit: this.concurrencyLimit,
      activeWorkers: this.activeWorkers,
      highPriorityQueue: this.highQueue.length,
      backgroundQueue: this.bgQueue.length,
      completedTasks: this.completedTasks,
      failedTasks: this.failedTasks,
      etagCacheHits: this.etagCacheHits,
      averageTaskMs:
        this.completedTasks > 0 ? Math.round(this.totalDurationMs / this.completedTasks) : 0,
      paused: this.paused,
      throughputPerMin: this.recentCompletions.length,
      memoryRssMb: memRss,
      adaptiveGovernorMode: this.governorMode,
      activeHostLocks: this.activeHosts.size,
    };
  }

  public enqueue<T>(
    fn: () => Promise<T>,
    options: { priority?: Priority; hostKey?: string; label?: string; timeoutMs?: number } = {}
  ): Promise<T> {
    const priority: Priority = options.priority || 'background';
    return new Promise<T>((resolve, reject) => {
      const task: QueuedTask<T> = {
        id: this.nextId++,
        priority,
        hostKey: options.hostKey ? options.hostKey.toLowerCase().trim() : undefined,
        label: options.label || 'task',
        timeoutMs: options.timeoutMs ?? (priority === 'high' ? 12_000 : 28_000),
        fn,
        resolve,
        reject,
        enqueuedAt: Date.now(),
      };
      if (priority === 'high') {
        this.highQueue.push(task);
      } else {
        this.bgQueue.push(task);
      }
      this.pump();
    });
  }

  public async mapConcurrent<T, R>(
    items: T[],
    worker: (item: T, index: number) => Promise<R>,
    options: { priority?: Priority; getHostKey?: (item: T) => string; labelPrefix?: string; timeoutMs?: number } = {}
  ): Promise<Array<{ ok: true; value: R } | { ok: false; error: unknown }>> {
    const tasks = items.map((item, idx) =>
      this.enqueue(() => worker(item, idx), {
        priority: options.priority || 'background',
        hostKey: options.getHostKey ? options.getHostKey(item) : undefined,
        label: `${options.labelPrefix || 'batch'}#${idx}`,
        timeoutMs: options.timeoutMs,
      })
        .then((value) => ({ ok: true as const, value }))
        .catch((error) => ({ ok: false as const, error }))
    );
    return Promise.all(tasks);
  }

  private pickNextRunnableTask(queue: QueuedTask<any>[]): QueuedTask<any> | null {
    for (let i = 0; i < queue.length; i++) {
      const candidate = queue[i];
      if (!candidate.hostKey || !this.activeHosts.has(candidate.hostKey)) {
        queue.splice(i, 1);
        return candidate;
      }
    }
    return null;
  }

  private pump() {
    while (this.activeWorkers < this.concurrencyLimit) {
      let next = this.pickNextRunnableTask(this.highQueue);
      if (!next && !this.paused) {
        next = this.pickNextRunnableTask(this.bgQueue);
      }
      if (!next) break;

      this.activeWorkers += 1;
      if (next.hostKey) {
        this.activeHosts.add(next.hostKey);
      }
      const started = performance.now();

      void (async () => {
        let timer: NodeJS.Timeout | null = null;
        let timedOut = false;

        const timeoutPromise = new Promise<never>((_, rej) => {
          if (next.timeoutMs && next.timeoutMs > 0) {
            timer = setTimeout(() => {
              timedOut = true;
              rej(new Error(`Worker task timeout exceeded (${next.timeoutMs}ms) for ${next.label}`));
            }, next.timeoutMs);
          }
        });

        try {
          const val = await Promise.race([next.fn(), timeoutPromise]);
          if (timer) clearTimeout(timer);
          const duration = Math.max(1, Math.round(performance.now() - started));
          this.completedTasks += 1;
          this.totalDurationMs += duration;
          this.recentCompletions.push(Date.now());
          next.resolve(val);
        } catch (err) {
          if (timer) clearTimeout(timer);
          this.failedTasks += 1;
          next.reject(err);
        } finally {
          this.activeWorkers = Math.max(0, this.activeWorkers - 1);
          if (next.hostKey) {
            this.activeHosts.delete(next.hostKey);
          }
          this.pump();
        }
      })();
    }
  }
}

export const workerPool = new AsyncWorkerPool();
