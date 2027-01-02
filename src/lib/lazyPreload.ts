import { lazy, useEffect, useState, type ComponentType } from 'react';

const CHUNK_RELOAD_KEY = 'nexus_chunk_reload_at';

export function triggerGuardedChunkReload(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const last = Number(sessionStorage.getItem(CHUNK_RELOAD_KEY) || '0');
    if (Date.now() - last < 25_000) {
      return false;
    }
    sessionStorage.setItem(CHUNK_RELOAD_KEY, String(Date.now()));
    window.location.reload();
    return true;
  } catch {
    return false;
  }
}

export function isChunkLoadError(err: unknown): boolean {
  const msg = String((err as { message?: string } | null)?.message || err || '');
  return /dynamically imported module|importing a module script|loading chunk|failed to fetch|429|rate\s*(limit\s*)?exceeded/i.test(
    msg
  );
}

export function lazyWithRetry<T extends ComponentType<any>>(
  factory: () => Promise<{ default: T }>
) {
  return lazy(async () => {
    try {
      return await factory();
    } catch (firstErr) {
      if (!isChunkLoadError(firstErr)) throw firstErr;
      await new Promise((r) => setTimeout(r, 2200));
      try {
        return await factory();
      } catch (secondErr) {
        if (isChunkLoadError(secondErr) && triggerGuardedChunkReload()) {
          // Suspend render briefly while page reloads cleanly
          return new Promise<{ default: T }>(() => {});
        }
        throw secondErr;
      }
    }
  });
}

export interface PreloadTask {
  id: string;
  label: string;
  load: () => Promise<unknown>;
}

export interface PreloadProgressState {
  total: number;
  loaded: number;
  failed: number;
  percent: number;
  activeLabel: string | null;
  done: boolean;
}

type Listener = (state: PreloadProgressState) => void;

const listeners = new Set<Listener>();
const completedIds = new Set<string>();
let started = false;
let currentState: PreloadProgressState = {
  total: 0,
  loaded: 0,
  failed: 0,
  percent: 0,
  activeLabel: null,
  done: false,
};

function notify() {
  for (const fn of listeners) {
    fn(currentState);
  }
}

function isRateLimitError(err: unknown): boolean {
  const msg = String((err as { message?: string } | null)?.message || err || '');
  return /429|rate\s*(limit\s*)?exceeded|too\s+many\s+requests/i.test(msg);
}

function waitUntilVisible(cb: () => void) {
  if (typeof document === 'undefined' || document.visibilityState === 'visible') {
    cb();
    return;
  }
  const onVisible = () => {
    if (document.visibilityState === 'visible') {
      document.removeEventListener('visibilitychange', onVisible);
      cb();
    }
  };
  document.addEventListener('visibilitychange', onVisible);
}

function scheduleIdle(cb: () => void, delayMs = 650) {
  if (typeof window === 'undefined') return;
  window.setTimeout(() => {
    waitUntilVisible(() => {
      const ric = (window as unknown as { requestIdleCallback?: (fn: () => void, opts?: { timeout: number }) => number })
        .requestIdleCallback;
      if (typeof ric === 'function') {
        ric(cb, { timeout: 1500 });
      } else {
        cb();
      }
    });
  }, delayMs);
}

export function startBackgroundPreload(tasks: PreloadTask[]) {
  if (started || tasks.length === 0) return;
  started = true;

  let index = 0;
  let rateLimitStrikes = 0;

  const runNext = () => {
    if (index >= tasks.length) {
      currentState = {
        ...currentState,
        activeLabel: null,
        percent: 100,
        done: true,
      };
      notify();
      return;
    }

    const task = tasks[index++];
    if (completedIds.has(task.id)) {
      const loaded = currentState.loaded + 1;
      currentState = {
        ...currentState,
        loaded,
        percent: Math.round(((loaded + currentState.failed) / currentState.total) * 100),
      };
      notify();
      scheduleIdle(runNext, 120);
      return;
    }

    currentState = {
      ...currentState,
      activeLabel: task.label,
    };
    notify();

    task
      .load()
      .then(() => {
        rateLimitStrikes = 0;
        completedIds.add(task.id);
        const loaded = currentState.loaded + 1;
        const doneCount = loaded + currentState.failed;
        currentState = {
          ...currentState,
          loaded,
          percent: Math.max(8, Math.round((doneCount / currentState.total) * 100)),
        };
        notify();
        scheduleIdle(runNext, 2000);
      })
      .catch((err) => {
        const failed = currentState.failed + 1;
        const doneCount = currentState.loaded + failed;
        currentState = {
          ...currentState,
          failed,
          percent: Math.max(8, Math.round((doneCount / currentState.total) * 100)),
        };
        notify();
        if (isRateLimitError(err)) {
          rateLimitStrikes += 1;
          // Stop background preloading immediately on repeated rate limits so user traffic stays free
          if (rateLimitStrikes >= 1) {
            currentState = {
              ...currentState,
              activeLabel: null,
              percent: 100,
              done: true,
            };
            notify();
            return;
          }
          scheduleIdle(runNext, 6000);
          return;
        }
        scheduleIdle(runNext, 2200);
      });
  };

  // Defer background preloading well past initial boot burst so reverse proxies never rate-limit page load
  const kickOff = () => {
    currentState = {
      total: tasks.length,
      loaded: 0,
      failed: 0,
      percent: 4,
      activeLabel: tasks[0]?.label || null,
      done: false,
    };
    notify();
    scheduleIdle(runNext, 900);
  };

  if (typeof window !== 'undefined') {
    if (document.readyState === 'complete') {
      window.setTimeout(kickOff, 5500);
    } else {
      window.addEventListener(
        'load',
        () => {
          window.setTimeout(kickOff, 5500);
        },
        { once: true }
      );
    }
  }
}

export function prefetchModule(id: string, load: () => Promise<unknown>) {
  if (completedIds.has(id)) return;
  load()
    .then(() => {
      completedIds.add(id);
    })
    .catch(() => {
      // ignore speculative hover prefetch error
    });
}

export function usePreloadProgress(): PreloadProgressState {
  const [state, setState] = useState<PreloadProgressState>(currentState);
  useEffect(() => {
    listeners.add(setState);
    setState(currentState);
    return () => {
      listeners.delete(setState);
    };
  }, []);
  return state;
}
