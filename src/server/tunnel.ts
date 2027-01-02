import net from 'net';
import localtunnel from 'localtunnel';
import { Client } from 'ssh2';
import { realtimeHub } from './realtime.ts';

export interface PublicTunnelStatus {
  provider: 'localtunnel' | 'localhost.run' | 'native-fallback';
  requestedSubdomain?: string;
  exactSubdomain?: boolean;
  verified?: boolean;
  verifiedAt?: string | null;
  tunnelPassword?: string | null;
  active: boolean;
  connecting: boolean;
  url: string | null;
  startedAt: string | null;
  lastConnectedAt: string | null;
  reconnectCount: number;
  lastError: string | null;
  localPort: number;
}

interface LocalTunnelInstance {
  url: string;
  close: () => void;
  on: (event: string, listener: (...args: any[]) => void) => void;
}

type UrlChangedListener = (url: string) => void;
type StatusChangedListener = (status: PublicTunnelStatus) => void;

const REQUESTED_SUBDOMAIN = 'nexus-vpn';
const MAX_TUNNEL_SOCKETS = 150;
const HEALTH_CHECK_INTERVAL_MS = 25_000;

class PublicTunnelManager {
  private desired = false;
  private active = false;
  private connecting = false;
  private preferredProvider: 'localtunnel' | 'localhost.run' = 'localtunnel';
  private provider: 'localtunnel' | 'localhost.run' | 'native-fallback' = 'localtunnel';
  private localPort = 3000;
  private publicUrl: string | null = null;
  private exactSubdomain = false;
  private verified = false;
  private verifiedAt: string | null = null;
  private tunnelPassword: string | null = null;
  private startedAt: string | null = null;
  private lastConnectedAt: string | null = null;
  private reconnectCount = 0;
  private consecutiveFailures = 0;
  private consecutiveHealthFails = 0;
  private lastHealthCheckAtMs = 0;
  private healthCheckInFlight = false;
  private nextRetryAtMs = 0;
  private lastError: string | null = null;

  private ltInstance: LocalTunnelInstance | null = null;
  private sshConn: Client | null = null;
  private pollTimer: NodeJS.Timeout | null = null;
  private keepaliveTimer: NodeJS.Timeout | null = null;
  private connectTimeoutTimer: NodeJS.Timeout | null = null;
  private watchdogTimer: NodeJS.Timeout | null = null;
  private activeSockets = 0;
  private connectSeq = 0;
  private onUrlChanged: UrlChangedListener | null = null;
  private onStatusChanged: StatusChangedListener | null = null;

  public setOnUrlChanged(listener: UrlChangedListener) {
    this.onUrlChanged = listener;
  }

  public setOnStatusChanged(listener: StatusChangedListener) {
    this.onStatusChanged = listener;
  }

  public getPublicUrl(): string | null {
    return this.active && this.verified && this.publicUrl ? this.publicUrl : null;
  }

  public getStatus(): PublicTunnelStatus {
    return {
      provider: this.provider,
      requestedSubdomain: REQUESTED_SUBDOMAIN,
      exactSubdomain: this.exactSubdomain,
      verified: this.verified,
      verifiedAt: this.verifiedAt,
      tunnelPassword: this.tunnelPassword,
      active: this.active,
      connecting: this.connecting,
      url: this.active && this.verified ? this.publicUrl : null,
      startedAt: this.startedAt,
      lastConnectedAt: this.lastConnectedAt,
      reconnectCount: this.reconnectCount,
      lastError: this.lastError,
      localPort: this.localPort,
    };
  }

  private emitStatus() {
    if (!this.onStatusChanged) return;
    try {
      this.onStatusChanged(this.getStatus());
    } catch {
      // ignore listener errors
    }
  }

  private async refreshTunnelPassword() {
    if (this.tunnelPassword) return;
    try {
      const res = await fetch('https://loca.lt/mytunnelpassword', {
        signal: AbortSignal.timeout(5000),
      });
      if (!res.ok) return;
      const ip = (await res.text()).trim();
      if (/^[0-9a-fA-F:.]{7,64}$/.test(ip)) {
        this.tunnelPassword = ip;
      }
    } catch {
      // optional hint only
    }
  }

  /**
   * End-to-end verification that the issued external URL actually proxies requests
   * through to this server and returns real subscription configs (never "This tunnel isn't connected").
   */
  public async verifyTunnelUrl(
    candidateUrl: string,
    attempts: number = 3
  ): Promise<{ ok: boolean; reason?: string }> {
    const base = candidateUrl.replace(/\/+$/, '');
    let lastReason = 'Туннель не ответил.';

    for (let i = 0; i < attempts; i++) {
      if (i > 0) {
        await new Promise((r) => setTimeout(r, 450));
      }
      const nonce = Date.now() + i;
      try {
        const pingRes = await fetch(`${base}/api/public/ping?ts=${nonce}`, {
          method: 'GET',
          headers: {
            'User-Agent': 'v2rayN/6.42',
            'Bypass-Tunnel-Reminder': 'true',
            'Cache-Control': 'no-store',
          },
          signal: AbortSignal.timeout(6500),
        });
        const pingBody = await pingRes.text();
        if (/this tunnel isn't connected|tunnel website ahead|503 service|bad gateway/i.test(pingBody)) {
          lastReason = `HTTP ${pingRes.status}: туннель не подключён к серверу`;
          continue;
        }
        if (pingRes.status !== 200) {
          lastReason = `HTTP ${pingRes.status} на /api/public/ping`;
          continue;
        }
        let parsed: { ts?: number; serverTime?: number } | null = null;
        try {
          parsed = JSON.parse(pingBody) as { ts?: number; serverTime?: number };
        } catch {
          parsed = null;
        }
        if (!parsed || Number(parsed.ts) !== nonce || !parsed.serverTime) {
          lastReason = 'Получен чужой или повреждённый ответ вместо /api/public/ping';
          continue;
        }

        const subRes = await fetch(`${base}/sub/live?limit=1`, {
          method: 'GET',
          headers: {
            'User-Agent': 'v2rayN/6.42',
            'Bypass-Tunnel-Reminder': 'true',
            'Cache-Control': 'no-store',
          },
          signal: AbortSignal.timeout(6500),
        });
        const subBody = await subRes.text();
        if (
          subRes.status !== 200 ||
          !subBody.trim() ||
          /<!doctype|<html|this tunnel isn't connected|tunnel website ahead/i.test(subBody)
        ) {
          lastReason = `Подписка /sub/live вернула некорректный ответ (HTTP ${subRes.status})`;
          continue;
        }

        return { ok: true };
      } catch (err: any) {
        lastReason = err?.message || 'Таймаут проверки внешнего домена';
      }
    }

    return { ok: false, reason: lastReason };
  }

  private async runLiveHealthCheck() {
    if (!this.desired || !this.active || !this.publicUrl || this.connecting || this.healthCheckInFlight) {
      return;
    }
    this.healthCheckInFlight = true;
    this.lastHealthCheckAtMs = Date.now();
    const targetUrl = this.publicUrl;
    try {
      const check = await this.verifyTunnelUrl(targetUrl, 1);
      if (!this.desired || this.publicUrl !== targetUrl) return;
      if (check.ok) {
        this.consecutiveHealthFails = 0;
        this.verified = true;
        this.verifiedAt = new Date().toISOString();
        return;
      }

      this.consecutiveHealthFails += 1;
      if (this.consecutiveHealthFails >= 2) {
        const failedHost = targetUrl.replace(/^https:\/\//, '');
        this.active = false;
        this.verified = false;
        this.publicUrl = null;
        this.exactSubdomain = false;
        this.lastError = `Внешний домен ${failedHost} перестал отвечать (${check.reason || 'не подключён'}) — переподключаю…`;
        this.closeCurrentConn();
        this.reconnectCount += 1;
        this.nextRetryAtMs = 0;
        this.emitStatus();
        realtimeHub.pushAgentEntry({
          kind: 'error',
          agent: 'TUNNEL',
          title: `Туннель ${failedHost} потерял связность — пересоздаю`,
          message: `${check.reason || 'This tunnel is not connected'}. Автоматически поднимаю новую проверенную ссылку…`,
        });
        void this.connectOnce();
      }
    } finally {
      this.healthCheckInFlight = false;
    }
  }

  private ensureWatchdog() {
    if (this.watchdogTimer) return;
    this.watchdogTimer = setInterval(() => {
      if (!this.desired) return;
      if (this.connecting) return;
      if (this.active) {
        if (Date.now() - this.lastHealthCheckAtMs >= HEALTH_CHECK_INTERVAL_MS) {
          void this.runLiveHealthCheck();
        }
        return;
      }
      if (Date.now() < this.nextRetryAtMs) return;
      void this.connectOnce();
    }, 5000);
    this.watchdogTimer.unref?.();
  }

  public enable(port: number = 3000): PublicTunnelStatus {
    this.localPort = port;
    this.desired = true;
    this.ensureWatchdog();

    if (!this.active && !this.connecting) {
      void this.connectOnce();
    }
    return this.getStatus();
  }

  public async restart(preferred?: 'localtunnel' | 'localhost.run'): Promise<PublicTunnelStatus> {
    this.desired = true;
    this.ensureWatchdog();
    this.connectSeq += 1;
    this.closeCurrentConn();
    this.active = false;
    this.verified = false;
    this.connecting = false;
    this.publicUrl = null;
    this.exactSubdomain = false;
    this.nextRetryAtMs = 0;
    this.consecutiveFailures = 0;
    this.consecutiveHealthFails = 0;
    this.preferredProvider = preferred || 'localtunnel';
    this.provider = this.preferredProvider;
    this.reconnectCount += 1;
    this.emitStatus();
    void this.connectOnce();

    // Wait up to 6.5s so an interactive click returns the newly verified URL immediately
    const deadline = Date.now() + 6500;
    while (Date.now() < deadline && !this.active && this.connecting) {
      await new Promise((r) => setTimeout(r, 150));
    }
    return this.getStatus();
  }

  public shutdown() {
    this.desired = false;
    this.connectSeq += 1;
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    this.closeCurrentConn();
    this.active = false;
    this.verified = false;
    this.connecting = false;
  }

  private closeCurrentConn() {
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.connectTimeoutTimer) {
      clearTimeout(this.connectTimeoutTimer);
      this.connectTimeoutTimer = null;
    }
    if (this.ltInstance) {
      try {
        this.ltInstance.close();
      } catch {
        // ignore
      }
      this.ltInstance = null;
    }
    if (this.sshConn) {
      try {
        this.sshConn.end();
      } catch {
        // ignore
      }
      try {
        this.sshConn.destroy();
      } catch {
        // ignore
      }
      this.sshConn = null;
    }
  }

  private async activateVerifiedUrl(
    seq: number,
    provider: 'localtunnel' | 'localhost.run',
    candidateUrl: string,
    closeOnFail: () => void
  ): Promise<boolean> {
    if (!this.desired || seq !== this.connectSeq) {
      closeOnFail();
      return false;
    }

    const check = await this.verifyTunnelUrl(candidateUrl, 3);
    if (!this.desired || seq !== this.connectSeq) {
      closeOnFail();
      return false;
    }

    if (!check.ok) {
      closeOnFail();
      this.scheduleRetry(`Ссылка ${candidateUrl.replace(/^https:\/\//, '')} не прошла проверку: ${check.reason}`);
      return false;
    }

    const prevUrl = this.publicUrl;
    const isExact = candidateUrl.toLowerCase().includes('nexus');
    this.provider = provider;
    this.publicUrl = candidateUrl;
    this.exactSubdomain = isExact;
    this.active = true;
    this.verified = true;
    this.verifiedAt = new Date().toISOString();
    this.lastHealthCheckAtMs = Date.now();
    this.consecutiveHealthFails = 0;
    this.connecting = false;
    this.consecutiveFailures = 0;
    this.lastConnectedAt = new Date().toISOString();
    this.lastError = null;

    if (provider === 'localtunnel') {
      void this.refreshTunnelPassword();

      // Start active keepalive ping so loca.lt never drops the tunnel due to idle timeout
      if (this.keepaliveTimer) {
        clearInterval(this.keepaliveTimer);
      }
      this.keepaliveTimer = setInterval(async () => {
        if (!this.desired || !this.active || !this.publicUrl) return;
        try {
          await fetch(`${this.publicUrl}/api/public/ping?keepalive=1`, {
            headers: {
              'Bypass-Tunnel-Reminder': 'true',
              'User-Agent': 'v2rayN/6.42',
              'Cache-Control': 'no-store',
            },
            signal: AbortSignal.timeout(4500),
          });
        } catch {
          // ignore transient keepalive ping errors
        }
      }, 12_000);
      this.keepaliveTimer.unref?.();
    }

    const hostOnly = candidateUrl.replace(/^https:\/\//, '');
    const subNote =
      provider === 'localtunnel' && !isExact
        ? ` (субдомен ${REQUESTED_SUBDOMAIN} занят на loca.lt — выдан свободный рабочий адрес)`
        : '';

    realtimeHub.pushAgentEntry({
      kind: 'result',
      agent: 'TUNNEL',
      title: `Проверенный домен ${provider === 'localtunnel' ? 'LocalTunnel' : 'localhost.run'} готов: ${hostOnly}`,
      message: `Сквозная проверка /api/public/ping и /sub/live пройдена (HTTP 200)${subNote}. Ссылка активна для VPN-клиентов, входа и Telegram Mini App.`,
    });

    this.emitStatus();
    if (prevUrl !== candidateUrl && this.onUrlChanged) {
      try {
        this.onUrlChanged(candidateUrl);
      } catch {
        // ignore callback errors
      }
    }
    return true;
  }

  private scheduleRetry(reason: string) {
    if (!this.desired) return;
    this.active = false;
    this.verified = false;
    this.publicUrl = null;
    this.exactSubdomain = false;
    this.connecting = false;
    this.lastError = reason;
    this.consecutiveFailures += 1;
    const delayMs = Math.min(5000, 1000 * Math.min(this.consecutiveFailures, 4));
    this.nextRetryAtMs = Date.now() + delayMs;
    this.closeCurrentConn();
    this.emitStatus();
  }

  private async connectOnce() {
    if (!this.desired || this.connecting || this.active) return;

    if (this.preferredProvider === 'localhost.run') {
      await this.connectLocalhostRun();
      return;
    }

    await this.connectLocalTunnel();
  }

  private async connectLocalTunnel() {
    const seq = ++this.connectSeq;
    this.provider = 'localtunnel';
    this.connecting = true;
    this.lastError = null;
    this.startedAt = new Date().toISOString();
    this.emitStatus();

    void this.refreshTunnelPassword();

    let settled = false;
    this.connectTimeoutTimer = setTimeout(() => {
      if (!settled && seq === this.connectSeq) {
        settled = true;
        this.scheduleRetry('Таймаут подключения LocalTunnel.');
      }
    }, 14_000);

    try {
      const tunnel = (await localtunnel({
        port: this.localPort,
        subdomain: REQUESTED_SUBDOMAIN,
      })) as unknown as LocalTunnelInstance;

      if (!this.desired || seq !== this.connectSeq) {
        try {
          tunnel.close();
        } catch {
          // ignore
        }
        return;
      }

      this.ltInstance = tunnel;
      if (this.connectTimeoutTimer) {
        clearTimeout(this.connectTimeoutTimer);
        this.connectTimeoutTimer = null;
      }

      tunnel.on('error', (err: any) => {
        if (seq !== this.connectSeq) return;
        const msg = err?.message || 'Ошибка соединения LocalTunnel.';
        if (!settled) {
          settled = true;
          this.scheduleRetry(msg);
        } else if (this.ltInstance === tunnel) {
          this.scheduleRetry(msg);
        }
      });

      tunnel.on('close', () => {
        if (seq !== this.connectSeq || this.ltInstance !== tunnel) return;
        this.closeCurrentConn();
        const hadActive = this.active;
        this.active = false;
        this.verified = false;
        this.publicUrl = null;
        this.exactSubdomain = false;
        this.connecting = false;
        if (!settled) {
          settled = true;
          this.scheduleRetry('LocalTunnel закрылся до проверки ссылки.');
        } else if (this.desired) {
          this.reconnectCount += 1;
          this.lastError = 'Соединение LocalTunnel закрылось — мгновенно восстанавливаю…';
          this.emitStatus();
          setTimeout(() => {
            if (this.desired && !this.active && !this.connecting) {
              void this.connectOnce();
            }
          }, 600);
        }
      });

      settled = true;
      await this.activateVerifiedUrl(seq, 'localtunnel', tunnel.url, () => {
        if (this.ltInstance === tunnel) this.ltInstance = null;
        try {
          tunnel.close();
        } catch {
          // ignore
        }
      });
    } catch (err: any) {
      if (this.connectTimeoutTimer) {
        clearTimeout(this.connectTimeoutTimer);
        this.connectTimeoutTimer = null;
      }
      if (!settled && seq === this.connectSeq) {
        settled = true;
        this.scheduleRetry(err?.message || 'Не удалось поднять LocalTunnel.');
      }
    }
  }

  private extractSshTunnelUrl(text: string): string | null {
    const clean = text.replace(/\x1b\[[0-9;?]*[a-zA-Z]/g, '');
    const direct = clean.match(
      /tunneled with tls termination,\s*(https:\/\/[a-zA-Z0-9.-]+\.(?:lhr\.life|localhost\.run))/i
    );
    if (direct?.[1]) return direct[1];

    const fallback = clean.match(
      /https:\/\/(?!admin\.|localhost\.run\b)[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*\.(?:lhr\.life|localhost\.run)\b/
    );
    return fallback?.[0] || null;
  }

  private async connectLocalhostRun() {
    const seq = ++this.connectSeq;
    this.provider = 'localhost.run';
    this.connecting = true;
    this.lastError = null;
    this.startedAt = new Date().toISOString();
    this.emitStatus();

    const conn = new Client();
    this.sshConn = conn;
    let bannerBuffer = '';
    let settled = false;

    this.connectTimeoutTimer = setTimeout(() => {
      if (!settled && seq === this.connectSeq) {
        settled = true;
        this.scheduleRetry('Таймаут резервного туннеля localhost.run.');
      }
    }, 18_000);

    conn.on('ready', () => {
      conn.forwardIn('localhost', 80, (err) => {
        if (err) {
          if (!settled && seq === this.connectSeq) {
            settled = true;
            this.scheduleRetry(`forwardIn error: ${err.message}`);
          }
          return;
        }

        conn.shell(false, () => {});

        this.pollTimer = setInterval(() => {
          const internal = conn as unknown as {
            _chanMgr?: { _channels?: Record<string, { read?: () => Buffer | null }> };
          };
          const channels = internal._chanMgr?._channels;
          if (!channels) return;

          for (const ch of Object.values(channels)) {
            if (!ch || typeof ch.read !== 'function') continue;
            let chunk: Buffer | null;
            while ((chunk = ch.read()) !== null) {
              bannerBuffer += chunk.toString('utf8');
              if (bannerBuffer.length > 32_768) {
                bannerBuffer = bannerBuffer.slice(-16_384);
              }
            }
          }

          if (!settled && bannerBuffer) {
            const url = this.extractSshTunnelUrl(bannerBuffer);
            if (url) {
              settled = true;
              if (this.connectTimeoutTimer) {
                clearTimeout(this.connectTimeoutTimer);
                this.connectTimeoutTimer = null;
              }
              void this.activateVerifiedUrl(seq, 'localhost.run', url, () => {
                if (this.sshConn === conn) this.sshConn = null;
                try {
                  conn.destroy();
                } catch {
                  // ignore
                }
              });
            }
          }
        }, 120);
      });
    });

    conn.on('tcp connection', (_info, accept, reject) => {
      if (this.activeSockets >= MAX_TUNNEL_SOCKETS) {
        reject();
        return;
      }
      const upstream = accept();
      const local = net.connect(this.localPort, '127.0.0.1');
      this.activeSockets += 1;
      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        this.activeSockets = Math.max(0, this.activeSockets - 1);
      };

      local.on('error', () => {
        try {
          upstream.end();
        } catch {
          // ignore
        }
        cleanup();
      });
      upstream.on('error', () => {
        try {
          local.end();
        } catch {
          // ignore
        }
        cleanup();
      });
      local.on('close', cleanup);
      upstream.on('close', cleanup);
      upstream.pipe(local).pipe(upstream);
    });

    conn.on('error', (err) => {
      if (seq !== this.connectSeq) return;
      if (!settled) {
        settled = true;
        this.scheduleRetry(err?.message || 'Ошибка SSH-соединения с localhost.run.');
      } else if (this.sshConn === conn) {
        this.scheduleRetry(err?.message || 'Резервный туннель localhost.run прервался.');
      }
    });

    conn.on('close', () => {
      if (seq !== this.connectSeq || this.sshConn !== conn) return;
      const hadActive = this.active;
      this.active = false;
      this.verified = false;
      this.publicUrl = null;
      this.connecting = false;
      this.closeCurrentConn();
      if (!settled) {
        settled = true;
        this.scheduleRetry('Резервный туннель закрылся до выдачи адреса.');
      } else if (this.desired && hadActive) {
        this.reconnectCount += 1;
        this.nextRetryAtMs = Date.now() + 2000;
        this.emitStatus();
      }
    });

    try {
      conn.connect({
        host: 'localhost.run',
        port: 22,
        username: 'nokey',
        keepaliveInterval: 15_000,
        keepaliveCountMax: 4,
        readyTimeout: 15_000,
      });
    } catch (err: any) {
      if (!settled && seq === this.connectSeq) {
        settled = true;
        this.scheduleRetry(err?.message || 'Не удалось инициировать резервный SSH-туннель.');
      }
    }
  }
}

export const tunnelManager = new PublicTunnelManager();
