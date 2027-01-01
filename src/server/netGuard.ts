import dns from 'dns';
import net from 'net';

/**
 * Checks whether an IPv4 or IPv6 literal belongs to loopback, private,
 * link-local, metadata, carrier-grade NAT, multicast, or unspecified ranges.
 */
export function isBlockedIpAddress(ip: string): boolean {
  const normalized = ip.trim().toLowerCase();

  // Handle IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1
  if (normalized.startsWith('::ffff:')) {
    const mapped = normalized.slice(7);
    if (net.isIPv4(mapped)) {
      return isBlockedIpAddress(mapped);
    }
  }

  if (net.isIPv4(normalized)) {
    const parts = normalized.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a === 127) return true; // 127.0.0.0/8 loopback
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local & cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0.0/24
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 benchmarking
    if (a >= 224) return true; // multicast & reserved
    return false;
  }

  if (net.isIPv6(normalized)) {
    if (normalized === '::' || normalized === '::1') return true;
    if (normalized.startsWith('fc') || normalized.startsWith('fd')) return true; // fc00::/7 ULA
    if (normalized.startsWith('fe8') || normalized.startsWith('fe9') || normalized.startsWith('fea') || normalized.startsWith('feb')) {
      return true; // fe80::/10 link-local
    }
    if (normalized.startsWith('ff')) return true; // multicast
    return false;
  }

  return true;
}

export function isBlockedHostname(hostname: string): boolean {
  const lower = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!lower) return true;
  if (
    lower === 'localhost' ||
    lower === 'metadata.google.internal' ||
    lower.endsWith('.local') ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }
  if (net.isIP(lower)) {
    return isBlockedIpAddress(lower);
  }
  return false;
}

/**
 * Resolves a hostname and rejects if ANY returned address is private/internal.
 * Returns the first safe resolved IP string.
 */
export async function resolveAndValidateHost(hostname: string): Promise<string> {
  const cleanHost = hostname.trim().replace(/^\[|\]$/g, '');
  if (isBlockedHostname(cleanHost)) {
    throw new Error(`Blocked restricted destination host: ${cleanHost}`);
  }

  if (net.isIP(cleanHost)) {
    if (isBlockedIpAddress(cleanHost)) {
      throw new Error(`Blocked private or reserved IP address: ${cleanHost}`);
    }
    return cleanHost;
  }

  const results = await dns.promises.lookup(cleanHost, { all: true, verbatim: true });
  if (!results || results.length === 0) {
    throw new Error(`DNS lookup returned no addresses for ${cleanHost}`);
  }

  for (const record of results) {
    if (isBlockedIpAddress(record.address)) {
      throw new Error(`Blocked destination resolving to restricted IP (${record.address})`);
    }
  }

  return results[0].address;
}

/**
 * Safe HTTP/HTTPS fetcher enforcing scheme allowlist, DNS private-IP validation,
 * manual redirect hop checks, timeout, and byte-size cap.
 */
export async function safeFetchText(
  targetUrl: string,
  options: {
    maxBytes?: number;
    timeoutMs?: number;
    maxRedirects?: number;
    headers?: Record<string, string>;
    ifNoneMatch?: string;
    ifModifiedSince?: string;
  } = {}
): Promise<{
  text: string;
  httpStatus: number;
  bytesFetched: number;
  finalUrl: string;
  notModified: boolean;
  etag?: string;
  lastModified?: string;
}> {
  const maxBytes = options.maxBytes ?? 2 * 1024 * 1024;
  const timeoutMs = options.timeoutMs ?? 8000;
  const maxRedirects = options.maxRedirects ?? 3;

  let currentUrl = targetUrl.trim();
  for (let hop = 0; hop <= maxRedirects; hop++) {
    let parsed: URL;
    try {
      parsed = new URL(currentUrl);
    } catch {
      throw new Error('Invalid URL syntax.');
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error('Only HTTP and HTTPS schemes are permitted.');
    }

    await resolveAndValidateHost(parsed.hostname);

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const reqHeaders: Record<string, string> = {
        'User-Agent': 'NEXUS-VPN-Intelligence/2.0',
        Accept: 'text/plain, application/json, application/yaml, text/yaml, */*',
        ...(options.headers || {}),
      };
      if (options.ifNoneMatch) reqHeaders['If-None-Match'] = options.ifNoneMatch;
      if (options.ifModifiedSince) reqHeaders['If-Modified-Since'] = options.ifModifiedSince;

      const response = await fetch(parsed.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: reqHeaders,
      });

      if (response.status === 304) {
        return {
          text: '',
          httpStatus: 304,
          bytesFetched: 0,
          finalUrl: parsed.toString(),
          notModified: true,
          etag: response.headers.get('etag') || options.ifNoneMatch,
          lastModified: response.headers.get('last-modified') || options.ifModifiedSince,
        };
      }

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location');
        if (!location) {
          throw new Error(`Redirect response (${response.status}) missing Location header.`);
        }
        currentUrl = new URL(location, parsed).toString();
        continue;
      }

      if (!response.ok) {
        throw new Error(`Upstream returned HTTP ${response.status} ${response.statusText}`);
      }

      const contentLengthHeader = response.headers.get('content-length');
      if (contentLengthHeader && Number(contentLengthHeader) > maxBytes) {
        throw new Error(`Payload exceeds maximum permitted size (${maxBytes} bytes).`);
      }

      const etag = response.headers.get('etag') || undefined;
      const lastModified = response.headers.get('last-modified') || undefined;

      if (!response.body) {
        return {
          text: '',
          httpStatus: response.status,
          bytesFetched: 0,
          finalUrl: parsed.toString(),
          notModified: false,
          etag,
          lastModified,
        };
      }

      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let totalBytes = 0;

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel();
          throw new Error(`Response stream exceeded ${maxBytes} bytes limit.`);
        }
        chunks.push(value);
      }

      const merged = Buffer.concat(chunks.map((c) => Buffer.from(c)));
      return {
        text: merged.toString('utf8'),
        httpStatus: response.status,
        bytesFetched: totalBytes,
        finalUrl: parsed.toString(),
        notModified: false,
        etag,
        lastModified,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  throw new Error('Exceeded maximum allowed HTTP redirects.');
}
