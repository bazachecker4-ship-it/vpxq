import dns from 'dns';
import http from 'http';
import https from 'https';
import net from 'net';
import tls from 'tls';
import { URL } from 'url';
import type { MiniBrowserProbeRequest, MiniBrowserProbeResult } from '../types/index.ts';
import { isBlockedHostname, isBlockedIpAddress, resolveAndValidateHost } from './netGuard.ts';
import { parseRawSubscriptionContent } from './parsers.ts';

const USER_AGENT_PRESETS: Record<string, string> = {
  nexus: 'NEXUS-Handwritten-Engine/3.0 (Cyrillic; Russian-Engineer; vless/trojan/ss/hy2)',
  clash: 'ClashforWindows/0.20.39 Clash.Meta/v1.18.1',
  shadowrocket: 'Shadowrocket/2.2.34 (iOS 17.5.1; iPhone15,2)',
  singbox: 'sing-box/1.9.0-rc.3 (universal-sub; rule-set)',
  v2rayn: 'v2rayN/6.42 (Windows NT 10.0; Win64; x64)',
  chrome_android:
    'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Mobile Safari/537.36',
  safari_ios:
    'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  telegram_bot: 'TelegramBot (like TwitterBot)',
  curl: 'curl/8.7.1',
};

export async function executeMiniBrowserProbe(
  params: MiniBrowserProbeRequest
): Promise<MiniBrowserProbeResult> {
  const rawUrl = (params.url || '').trim();
  if (!rawUrl) {
    throw new Error('URL не может быть пустым.');
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Некорректный синтаксис URL.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Поддерживаются только протоколы HTTP и HTTPS.');
  }

  // 1. SSRF host validation
  if (isBlockedHostname(parsed.hostname)) {
    throw new Error(`Доступ к хосту запрещён (SSRF фильтр): ${parsed.hostname}`);
  }

  const userAgent =
    params.customUserAgent ||
    USER_AGENT_PRESETS[params.userAgentPreset || 'nexus'] ||
    USER_AGENT_PRESETS.nexus;

  // Build clean cURL command representation for copying
  const curlHeaders = Object.entries(params.customHeaders || {})
    .map(([k, v]) => `-H "${k}: ${v}"`)
    .join(' ');
  const curlCommand = `curl -i -s -L -A "${userAgent}" ${curlHeaders ? curlHeaders + ' ' : ''}"${rawUrl}"`;

  const isHttps = parsed.protocol === 'https:';
  const defaultPort = isHttps ? 443 : 80;
  const targetPort = parsed.port ? parseInt(parsed.port, 10) : defaultPort;

  // 2. Measure DNS resolution time
  const dnsStart = process.hrtime.bigint();
  let resolvedIp: string;
  try {
    resolvedIp = await resolveAndValidateHost(parsed.hostname);
  } catch (err: any) {
    throw new Error(`DNS ошибка: ${err?.message || 'Не удалось разрешить имя хоста.'}`);
  }
  const dnsEnd = process.hrtime.bigint();
  const dnsMs = Math.max(1, Number(dnsEnd - dnsStart) / 1_000_000);

  if (isBlockedIpAddress(resolvedIp)) {
    throw new Error(`Хост разрешился в приватный/заблокированный IP (${resolvedIp}).`);
  }

  // 3. Measure TCP Connect Time
  const tcpStart = process.hrtime.bigint();
  const tcpSocket = new net.Socket();
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      tcpSocket.destroy();
      reject(new Error(`Превышен таймаут TCP подключения к ${resolvedIp}:${targetPort}`));
    }, 6000);

    tcpSocket.connect(targetPort, resolvedIp, () => {
      clearTimeout(timer);
      resolve();
    });
    tcpSocket.on('error', (err) => {
      clearTimeout(timer);
      reject(new Error(`TCP ошибка: ${err.message}`));
    });
  });
  const tcpEnd = process.hrtime.bigint();
  const tcpMs = Math.max(1, Number(tcpEnd - tcpStart) / 1_000_000);

  let tlsMs = 0;
  let tlsCipher: string | undefined;
  let protocolVersion = 'HTTP/1.1';

  // 4. Measure TLS Handshake Time (if HTTPS)
  let secureSocket: tls.TLSSocket | undefined;
  if (isHttps) {
    const tlsStart = process.hrtime.bigint();
    secureSocket = await new Promise<tls.TLSSocket>((resolve, reject) => {
      const timer = setTimeout(() => {
        tcpSocket.destroy();
        reject(new Error(`Превышен таймаут TLS рукопожатия с ${parsed.hostname}`));
      }, 6000);

      const tlsSock = tls.connect({
        socket: tcpSocket,
        servername: parsed.hostname,
        rejectUnauthorized: false, // honest diagnostics: allow inspecting self-signed or test certs
      });

      tlsSock.on('secureConnect', () => {
        clearTimeout(timer);
        resolve(tlsSock);
      });
      tlsSock.on('error', (err) => {
        clearTimeout(timer);
        reject(new Error(`TLS ошибка: ${err.message}`));
      });
    });
    const tlsEnd = process.hrtime.bigint();
    tlsMs = Math.max(1, Number(tlsEnd - tlsStart) / 1_000_000);

    const cipher = secureSocket.getCipher();
    if (cipher) {
      tlsCipher = `${cipher.name} (${cipher.version})`;
    }
    const proto = secureSocket.getProtocol();
    if (proto) {
      protocolVersion = proto;
    }
  }

  // Close the raw diagnostic socket before performing the full HTTP request
  try {
    if (secureSocket) {
      secureSocket.destroy();
    } else {
      tcpSocket.destroy();
    }
  } catch {
    // Ignore close errors
  }

  // 5. Measure HTTP Request (TTFB and Download)
  const reqStart = process.hrtime.bigint();
  let ttfbEnd = reqStart;
  const requestHeaders: Record<string, string> = {
    'User-Agent': userAgent,
    Accept:
      'text/html,application/xhtml+xml,application/xml;q=0.9,application/json,text/plain,text/yaml,*/*;q=0.8',
    'Accept-Language': 'ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7',
    'Cache-Control': 'no-cache',
    ...(params.customHeaders || {}),
  };

  const httpModule = isHttps ? https : http;
  const probeResponse = await new Promise<{
    statusCode: number;
    statusMessage: string;
    headers: Record<string, string>;
    body: string;
    ttfbMs: number;
    downloadMs: number;
  }>((resolve, reject) => {
    const reqTimeout = setTimeout(() => {
      reject(new Error('Превышен таймаут ожидания ответа сервера (10 сек).'));
    }, 10_000);

    const request = httpModule.request(
      parsed.toString(),
      {
        method: 'GET',
        headers: requestHeaders,
        timeout: 10_000,
      },
      (res) => {
        ttfbEnd = process.hrtime.bigint();
        const headerMap: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) {
          if (v !== undefined) {
            headerMap[k.toLowerCase()] = Array.isArray(v) ? v.join(', ') : v;
          }
        }

        const chunks: Buffer[] = [];
        let totalBytes = 0;
        const maxLimit = 256 * 1024; // 256 KB preview snippet

        res.on('data', (chunk: Buffer) => {
          totalBytes += chunk.length;
          if (chunks.reduce((acc, c) => acc + c.length, 0) < maxLimit) {
            chunks.push(chunk);
          }
        });

        res.on('end', () => {
          clearTimeout(reqTimeout);
          const dlEnd = process.hrtime.bigint();
          const ttfbMs = Math.max(1, Number(ttfbEnd - reqStart) / 1_000_000);
          const downloadMs = Math.max(1, Number(dlEnd - ttfbEnd) / 1_000_000);
          const merged = Buffer.concat(chunks).toString('utf-8');

          resolve({
            statusCode: res.statusCode || 200,
            statusMessage: res.statusMessage || 'OK',
            headers: headerMap,
            body: merged,
            ttfbMs,
            downloadMs,
          });
        });

        res.on('error', (err) => {
          clearTimeout(reqTimeout);
          reject(err);
        });
      }
    );

    request.on('timeout', () => {
      clearTimeout(reqTimeout);
      request.destroy();
      reject(new Error('Превышен таймаут ожидания ответа сервера (10 сек).'));
    });

    request.on('error', (err) => {
      clearTimeout(reqTimeout);
      reject(err);
    });

    request.end();
  });

  const totalWaterfall = Math.round(
    dnsMs + tcpMs + tlsMs + probeResponse.ttfbMs + probeResponse.downloadMs
  );

  // 6. Content classification and node parsing
  const rawBody = probeResponse.body;
  const trimmed = rawBody.trim();
  let snippetType: MiniBrowserProbeResult['bodySnippetType'] = 'plain';
  let parsedNodesFound: number | undefined;

  if (
    trimmed.startsWith('<!DOCTYPE html') ||
    trimmed.startsWith('<html') ||
    probeResponse.headers['content-type']?.includes('text/html')
  ) {
    snippetType = 'html';
  } else if (
    (trimmed.startsWith('{') && trimmed.endsWith('}')) ||
    (trimmed.startsWith('[') && trimmed.endsWith(']'))
  ) {
    snippetType = 'json';
    try {
      const parsedSubs = parseRawSubscriptionContent(rawBody, 'minibrowser');
      if (parsedSubs.totalFound > 0) {
        parsedNodesFound = parsedSubs.totalFound;
      }
    } catch {
      // not a node config
    }
  } else if (trimmed.startsWith('proxies:') || trimmed.startsWith('port:') || trimmed.includes('\nproxies:')) {
    snippetType = 'yaml';
    try {
      const parsedSubs = parseRawSubscriptionContent(rawBody, 'minibrowser');
      if (parsedSubs.totalFound > 0) {
        parsedNodesFound = parsedSubs.totalFound;
      }
    } catch {
      // ignore
    }
  } else if (
    trimmed.includes('vless://') ||
    trimmed.includes('vmess://') ||
    trimmed.includes('trojan://') ||
    trimmed.includes('ss://') ||
    trimmed.includes('hysteria2://')
  ) {
    snippetType = 'subscription_uris';
    try {
      const parsedSubs = parseRawSubscriptionContent(rawBody, 'minibrowser');
      parsedNodesFound = parsedSubs.totalFound;
    } catch {
      // ignore
    }
  } else {
    // Check if base64 subscription
    try {
      const decoded = Buffer.from(trimmed.replace(/\s+/g, ''), 'base64').toString('utf-8');
      if (
        decoded.includes('vmess://') ||
        decoded.includes('vless://') ||
        decoded.includes('trojan://') ||
        decoded.includes('ss://')
      ) {
        snippetType = 'base64';
        const parsedSubs = parseRawSubscriptionContent(rawBody, 'minibrowser');
        parsedNodesFound = parsedSubs.totalFound;
      }
    } catch {
      snippetType = 'plain';
    }
  }

  return {
    url: rawUrl,
    finalUrl: rawUrl,
    httpStatus: probeResponse.statusCode,
    statusText: probeResponse.statusMessage,
    ok: probeResponse.statusCode >= 200 && probeResponse.statusCode < 400,
    contentType: probeResponse.headers['content-type'] || 'text/plain',
    contentLength: rawBody.length,
    etag: probeResponse.headers['etag'],
    lastModified: probeResponse.headers['last-modified'],
    cacheControl: probeResponse.headers['cache-control'],
    cacheHit: probeResponse.headers['x-nexus-cache'] === 'HIT',
    waterfallMs: {
      dns: Math.round(dnsMs),
      tcp: Math.round(tcpMs),
      tls: Math.round(tlsMs),
      ttfb: Math.round(probeResponse.ttfbMs),
      download: Math.round(probeResponse.downloadMs),
      total: totalWaterfall,
    },
    headers: probeResponse.headers,
    bodyPreview: rawBody.slice(0, 16_000), // First 16KB for safe rendering in browser
    bodySnippetType: snippetType,
    parsedNodesFound,
    security: {
      isHttps,
      ipAddress: resolvedIp,
      protocolVersion,
      tlsCipher,
    },
    curlCommand,
    timestamp: new Date().toISOString(),
  };
}
