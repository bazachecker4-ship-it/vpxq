import { describe, it, expect } from 'vitest';
import { workerPool } from './workerPool.ts';

describe('Async Worker Pool & Node Background Probing Logic', () => {
  it('should initialize with correct default status and concurrency', () => {
    const status = workerPool.getStatus();
    expect(status).toBeDefined();
    expect(status.concurrencyLimit).toBeGreaterThan(0);
    expect(status.activeWorkers).toBe(0);
    expect(status.paused).toBe(false);
  });

  it('should execute tasks successfully and return results', async () => {
    const res = await workerPool.enqueue(async () => {
      return 'hello-worker';
    }, { priority: 'high', label: 'test-task' });

    expect(res).toBe('hello-worker');
    const status = workerPool.getStatus();
    expect(status.completedTasks).toBeGreaterThan(0);
  });

  it('should respect concurrency limits and governor modes', () => {
    workerPool.setGovernorMode('turbo');
    expect(workerPool.getStatus().adaptiveGovernorMode).toBe('turbo');
    expect(workerPool.getLimit()).toBe(8);

    workerPool.setGovernorMode('power_save');
    expect(workerPool.getStatus().adaptiveGovernorMode).toBe('power_save');
    expect(workerPool.getLimit()).toBe(2);

    workerPool.setGovernorMode('balanced');
    expect(workerPool.getStatus().adaptiveGovernorMode).toBe('balanced');
    expect(workerPool.getLimit()).toBe(6);
  });

  it('should handle mapConcurrent batch processing correctly', async () => {
    const items = [1, 2, 3, 4, 5];
    const results = await workerPool.mapConcurrent(
      items,
      async (n) => n * 10,
      { priority: 'high', labelPrefix: 'batch-test' }
    );

    expect(results.length).toBe(5);
    expect(results[0]).toEqual({ ok: true, value: 10 });
    expect(results[4]).toEqual({ ok: true, value: 50 });
  });

  it('should handle task timeouts safely', async () => {
    const slowTask = () =>
      new Promise((resolve) => {
        setTimeout(resolve, 500);
      });

    await expect(
      workerPool.enqueue(slowTask, { priority: 'high', timeoutMs: 50, label: 'timeout-test' })
    ).rejects.toThrow(/timeout exceeded/);
  });

  it('should pause and resume background queue', () => {
    workerPool.pauseBackground();
    expect(workerPool.getStatus().paused).toBe(true);

    workerPool.resumeBackground();
    expect(workerPool.getStatus().paused).toBe(false);
  });
});
