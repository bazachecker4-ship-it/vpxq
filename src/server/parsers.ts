import crypto from 'crypto';
import type { GeoConfidence, ProtocolType, VpnNode } from '../types/index.ts';

export interface ParseResult {
  nodes: VpnNode[];
  quarantined: Array<{ raw: string; reason: string; detectedScheme: string }>;
  totalFound: number;
  duplicateCount: number;
  detectedFormat: string;
}

function buildCompatibility(protocol: ProtocolType): VpnNode['compatibility'] {
  switch (protocol) {
    case 'wireguard':
      return { clash: true, singBox: true, v2ray: false, shadowrocket: true, hiddify: true, nekobox: true };
    case 'hysteria2':
      return { clash: true, singBox: true, v2ray: false, shadowrocket: true, hiddify: true, nekobox: true };
    case 'socks5':
    case 'http':
      return { clash: true, singBox: true, v2ray: true, shadowrocket: true, hiddify: true, nekobox: true };
    default:
      return { clash: true, singBox: true, v2ray: true, shadowrocket: true, hiddify: true, nekobox: true };
  }
}

function maskUriSecret(uri: string): string {
  try {
    if (uri.startsWith('vmess://')) {
      return 'vmess://[base64-payload-redacted]';
    }
    const url = new URL(uri);
    const maskedUser = url.username ? `${url.username.slice(0, 3)}***` : '';
    const maskedPass = url.password ? ':***' : '';
    const hash = url.hash ? url.hash.slice(0, 48) : '';
    return `${url.protocol}//${maskedUser}${maskedPass}${maskedUser ? '@' : ''}${url.hostname}${url.port ? `:${url.port}` : ''}${url.search ? '?...' : ''}${hash}`;
  } catch {
    return `${uri.slice(0, 24)}...[redacted]`;
  }
}

function sanitizeLabel(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[\r\n\t]+/g, ' ').trim();
  return (cleaned || fallback).slice(0, 140);
}

function isValidPort(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

function makeHash(parts: string): string {
  return crypto.createHash('sha256').update(parts).digest('hex').slice(0, 16);
}

function inferGeoFromLabel(hostname: string, remarks: string = ''): {
  country: string;
  countryCode: string;
  geoConfidence: GeoConfidence;
} {
  // Explicitly honest: NEVER fabricate cities or ASNs without a verified GeoIP database lookup.
  const text = `${remarks}`.toLowerCase();
  const patterns: Array<{ regex: RegExp; name: string; iso: string }> = [
    { regex: /\b(germany|deutschland|frankfurt|berlin|munich)\b|🇩🇪/i, name: 'Germany', iso: 'DE' },
    { regex: /\b(netherlands|holland|amsterdam)\b|🇳🇱/i, name: 'Netherlands', iso: 'NL' },
    { regex: /\b(finland|helsinki)\b|🇫🇮/i, name: 'Finland', iso: 'FI' },
    { regex: /\b(sweden|stockholm)\b|🇸🇪/i, name: 'Sweden', iso: 'SE' },
    { regex: /\b(united states|usa|new york|los angeles|dallas|seattle|miami|chicago)\b|🇺🇸/i, name: 'United States', iso: 'US' },
    { regex: /\b(united kingdom|britain|london)\b|🇬🇧/i, name: 'United Kingdom', iso: 'GB' },
    { regex: /\b(france|paris|strasbourg)\b|🇫🇷/i, name: 'France', iso: 'FR' },
    { regex: /\b(japan|tokyo|osaka)\b|🇯🇵/i, name: 'Japan', iso: 'JP' },
    { regex: /\b(singapore)\b|🇸🇬/i, name: 'Singapore', iso: 'SG' },
    { regex: /\b(switzerland|zurich|geneva)\b|🇨🇭/i, name: 'Switzerland', iso: 'CH' },
    { regex: /\b(poland|warsaw)\b|🇵🇱/i, name: 'Poland', iso: 'PL' },
    { regex: /\b(austria|vienna)\b|🇦🇹/i, name: 'Austria', iso: 'AT' },
    { regex: /\b(kazakhstan|almaty|astana)\b|🇰🇿/i, name: 'Kazakhstan', iso: 'KZ' },
    { regex: /\b(turkey|istanbul|ankara)\b|🇹🇷/i, name: 'Turkey', iso: 'TR' },
    { regex: /\b(canada|toronto|montreal|vancouver)\b|🇨🇦/i, name: 'Canada', iso: 'CA' },
    { regex: /\b(hong kong)\b|🇭🇰/i, name: 'Hong Kong', iso: 'HK' },
    { regex: /\b(russia|moscow|spb)\b|🇷🇺/i, name: 'Russia', iso: 'RU' },
  ];

  // Also check explicit prefix like DE-Frankfurt or NL_01
  const prefixMatch = `${remarks} ${hostname}`.match(/(?:^|[\s._\-[])(DE|NL|FI|SE|US|GB|UK|FR|JP|SG|CH|PL|AT|KZ|TR|CA|HK|RU)(?:[\s._\-:\]]|$)/i);

  for (const item of patterns) {
    if (item.regex.test(text)) {
      return { country: item.name, countryCode: item.iso, geoConfidence: 'inferred_label' };
    }
  }

  if (prefixMatch) {
    const isoRaw = prefixMatch[1].toUpperCase();
    const iso = isoRaw === 'UK' ? 'GB' : isoRaw;
    const map: Record<string, string> = {
      DE: 'Germany', NL: 'Netherlands', FI: 'Finland', SE: 'Sweden',
      US: 'United States', GB: 'United Kingdom', FR: 'France', JP: 'Japan',
      SG: 'Singapore', CH: 'Switzerland', PL: 'Poland', AT: 'Austria',
      KZ: 'Kazakhstan', TR: 'Turkey', CA: 'Canada', HK: 'Hong Kong', RU: 'Russia',
    };
    if (map[iso]) {
      return { country: map[iso], countryCode: iso, geoConfidence: 'inferred_label' };
    }
  }

  return {
    country: 'Unknown',
    countryCode: 'UNK',
    geoConfidence: 'unknown',
  };
}

function makeBaseNode(params: {
  idPrefix: string;
  configHash: string;
  sourceId: string;
  protocol: ProtocolType;
  hostname: string;
  port: number;
  label: string;
  rawConfig: string;
  configPreview: string;
}): VpnNode {
  const now = new Date().toISOString();
  const geo = inferGeoFromLabel(params.hostname, params.label);

  return {
    id: `node_${params.idPrefix}_${params.configHash}`,
    sourceId: params.sourceId,
    sourceIds: [params.sourceId],
    protocol: params.protocol,
    hostname: params.hostname,
    port: params.port,
    label: sanitizeLabel(params.label, `${params.hostname}:${params.port}`),
    country: geo.country,
    countryCode: geo.countryCode,
    geoConfidence: geo.geoConfidence,
    configurationHash: params.configHash,
    validationStatus: 'valid',
    probeStatus: 'untested',
    latencyMs: 0,
    stabilityScore: 0,
    overallScore: 0,
    compatibility: buildCompatibility(params.protocol),
    firstSeen: now,
    lastSeen: now,
    lastChecked: '',
    rawConfig: params.rawConfig,
    configPreview: params.configPreview.slice(0, 480),
  };
}

export function parseVlessUri(uri: string, sourceId: string): VpnNode | null {
  try {
    const url = new URL(uri);
    if (url.protocol !== 'vless:') return null;

    const uuid = url.username;
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    const port = parseInt(url.port, 10);
    const label = url.hash ? decodeURIComponent(url.hash.slice(1)) : `${hostname}:${port}`;
    const security = url.searchParams.get('security') || 'none';
    const type = url.searchParams.get('type') || 'tcp';

    if (!uuid || !hostname || !isValidPort(port)) return null;

    const configHash = makeHash(`vless:${uuid}@${hostname}:${port}:${type}:${security}`);
    return makeBaseNode({
      idPrefix: 'vless',
      configHash,
      sourceId,
      protocol: 'vless',
      hostname,
      port,
      label,
      rawConfig: uri,
      configPreview: maskUriSecret(uri),
    });
  } catch {
    return null;
  }
}

export function parseVmessUri(uri: string, sourceId: string): VpnNode | null {
  try {
    if (!uri.startsWith('vmess://')) return null;
    const base64Data = uri.slice(8).trim();
    const jsonStr = Buffer.from(base64Data, 'base64').toString('utf8');
    const data = JSON.parse(jsonStr);

    const hostname = String(data.add || '').trim();
    const port = parseInt(String(data.port), 10);
    const uuid = String(data.id || '').trim();
    const label = String(data.ps || `${hostname}:${port}`);

    if (!hostname || !uuid || !isValidPort(port)) return null;

    const configHash = makeHash(`vmess:${uuid}@${hostname}:${port}:${data.net || 'tcp'}:${data.tls || 'none'}`);
    return makeBaseNode({
      idPrefix: 'vmess',
      configHash,
      sourceId,
      protocol: 'vmess',
      hostname,
      port,
      label,
      rawConfig: uri,
      configPreview: `vmess://***@${hostname}:${port} (${data.net || 'tcp'})${label ? ` #${label.slice(0, 40)}` : ''}`,
    });
  } catch {
    return null;
  }
}

export function parseTrojanUri(uri: string, sourceId: string): VpnNode | null {
  try {
    const url = new URL(uri);
    if (url.protocol !== 'trojan:') return null;

    const password = url.username;
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    const port = url.port ? parseInt(url.port, 10) : 443;
    const label = url.hash ? decodeURIComponent(url.hash.slice(1)) : `${hostname}:${port}`;

    if (!password || !hostname || !isValidPort(port)) return null;

    const configHash = makeHash(`trojan:${password}@${hostname}:${port}:${url.searchParams.get('sni') || ''}`);
    return makeBaseNode({
      idPrefix: 'trojan',
      configHash,
      sourceId,
      protocol: 'trojan',
      hostname,
      port,
      label,
      rawConfig: uri,
      configPreview: maskUriSecret(uri),
    });
  } catch {
    return null;
  }
}

export function parseShadowsocksUri(uri: string, sourceId: string): VpnNode | null {
  try {
    if (!uri.startsWith('ss://')) return null;
    let mainPart = uri.slice(5);
    let label = '';
    const hashIndex = mainPart.indexOf('#');
    if (hashIndex !== -1) {
      label = decodeURIComponent(mainPart.slice(hashIndex + 1));
      mainPart = mainPart.slice(0, hashIndex);
    }
    const queryIdx = mainPart.indexOf('?');
    if (queryIdx !== -1) {
      mainPart = mainPart.slice(0, queryIdx);
    }

    let hostname = '';
    let port = 0;
    let method = '';

    if (mainPart.includes('@')) {
      const atIdx = mainPart.lastIndexOf('@');
      const userinfo = mainPart.slice(0, atIdx);
      const hostport = mainPart.slice(atIdx + 1);
      try {
        const decodedUser = Buffer.from(userinfo, 'base64').toString('utf8');
        method = decodedUser.includes(':') ? decodedUser.split(':')[0] : userinfo.split(':')[0];
      } catch {
        method = userinfo.split(':')[0];
      }
      const lastColon = hostport.lastIndexOf(':');
      if (lastColon === -1) return null;
      hostname = hostport.slice(0, lastColon).replace(/^\[|\]$/g, '');
      port = parseInt(hostport.slice(lastColon + 1), 10);
    } else {
      const decoded = Buffer.from(mainPart, 'base64').toString('utf8');
      const match = decoded.match(/^([^:]+):([^@]+)@([^:]+):(\d+)$/);
      if (match) {
        method = match[1];
        hostname = match[3].replace(/^\[|\]$/g, '');
        port = parseInt(match[4], 10);
      }
    }

    if (!hostname || !isValidPort(port)) return null;

    const configHash = makeHash(`ss:${method}@${hostname}:${port}`);
    return makeBaseNode({
      idPrefix: 'ss',
      configHash,
      sourceId,
      protocol: 'shadowsocks',
      hostname,
      port,
      label: label || `${hostname}:${port}`,
      rawConfig: uri,
      configPreview: `ss://***@${hostname}:${port}${label ? ` #${label.slice(0, 40)}` : ''}`,
    });
  } catch {
    return null;
  }
}

export function parseHysteria2Uri(uri: string, sourceId: string): VpnNode | null {
  try {
    const normalized = uri.replace(/^hy2:\/\//i, 'hysteria2://');
    const url = new URL(normalized);
    if (url.protocol !== 'hysteria2:') return null;

    const authToken = url.username;
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    const port = url.port ? parseInt(url.port, 10) : 443;
    const label = url.hash ? decodeURIComponent(url.hash.slice(1)) : `${hostname}:${port}`;

    if (!authToken || !hostname || !isValidPort(port)) return null;

    const configHash = makeHash(`hysteria2:${authToken}@${hostname}:${port}:${url.searchParams.get('sni') || ''}`);
    return makeBaseNode({
      idPrefix: 'hy2',
      configHash,
      sourceId,
      protocol: 'hysteria2',
      hostname,
      port,
      label,
      rawConfig: uri,
      configPreview: maskUriSecret(normalized),
    });
  } catch {
    return null;
  }
}

export function parseGenericProxyUri(uri: string, sourceId: string, kind: 'socks5' | 'http'): VpnNode | null {
  try {
    const url = new URL(uri);
    const hostname = url.hostname.replace(/^\[|\]$/g, '');
    const port = url.port ? parseInt(url.port, 10) : url.protocol === 'https:' ? 443 : kind === 'socks5' ? 1080 : 80;
    const label = url.hash ? decodeURIComponent(url.hash.slice(1)) : `${hostname}:${port}`;
    if (!hostname || !isValidPort(port)) return null;

    const configHash = makeHash(`${kind}:${url.username || ''}@${hostname}:${port}`);
    return makeBaseNode({
      idPrefix: kind,
      configHash,
      sourceId,
      protocol: kind,
      hostname,
      port,
      label,
      rawConfig: uri,
      configPreview: maskUriSecret(uri),
    });
  } catch {
    return null;
  }
}

export function parseWireguardConfig(raw: string, sourceId: string): VpnNode | null {
  try {
    const endpointMatch = raw.match(/Endpoint\s*=\s*([^\s:]+|\[[^\]]+\]):(\d+)/i);
    if (!endpointMatch) return null;

    const hostname = endpointMatch[1].replace(/^\[|\]$/g, '');
    const port = parseInt(endpointMatch[2], 10);
    const pubkeyMatch = raw.match(/PublicKey\s*=\s*([A-Za-z0-9+/=]+)/i);
    const pubkey = pubkeyMatch ? pubkeyMatch[1] : '';

    if (!hostname || !isValidPort(port) || !pubkey) return null;

    const configHash = makeHash(`wireguard:${pubkey}@${hostname}:${port}`);
    return makeBaseNode({
      idPrefix: 'wg',
      configHash,
      sourceId,
      protocol: 'wireguard',
      hostname,
      port,
      label: `WireGuard ${hostname}:${port}`,
      rawConfig: raw,
      configPreview: `wireguard://[pubkey-redacted]@${hostname}:${port}`,
    });
  } catch {
    return null;
  }
}

export function parseSingBoxJson(rawJson: string, sourceId: string): ParseResult {
  const nodes: VpnNode[] = [];
  const quarantined: ParseResult['quarantined'] = [];
  const seen = new Set<string>();
  let duplicateCount = 0;
  let totalFound = 0;

  try {
    const parsed = JSON.parse(rawJson);
    const outbounds = Array.isArray(parsed?.outbounds) ? parsed.outbounds : [];
    for (const out of outbounds) {
      if (!out || typeof out !== 'object') continue;
      const type = String(out.type || '').toLowerCase();
      if (['direct', 'block', 'dns', 'selector', 'urltest'].includes(type)) continue;

      totalFound++;
      const server = String(out.server || '').trim();
      const port = parseInt(String(out.server_port || ''), 10);
      const tag = String(out.tag || `${server}:${port}`);

      if (!server || !isValidPort(port)) {
        quarantined.push({ raw: JSON.stringify(out).slice(0, 120), reason: 'Invalid server or server_port in sing-box outbound', detectedScheme: 'sing-box' });
        continue;
      }

      let protocol: ProtocolType | null = null;
      if (['vless', 'vmess', 'trojan', 'shadowsocks', 'socks5', 'http', 'wireguard', 'hysteria2'].includes(type)) {
        protocol = type as ProtocolType;
      } else if (type === 'socks') {
        protocol = 'socks5';
      }

      if (!protocol) {
        quarantined.push({ raw: tag.slice(0, 100), reason: `Unsupported sing-box outbound type: ${type}`, detectedScheme: 'sing-box' });
        continue;
      }

      const secret = String(out.uuid || out.password || out.peer_public_key || '');
      const configHash = makeHash(`singbox:${protocol}:${secret}@${server}:${port}`);
      if (seen.has(configHash)) {
        duplicateCount++;
        continue;
      }
      seen.add(configHash);

      nodes.push(
        makeBaseNode({
          idPrefix: protocol === 'shadowsocks' ? 'ss' : protocol,
          configHash,
          sourceId,
          protocol,
          hostname: server,
          port,
          label: tag,
          rawConfig: JSON.stringify(out),
          configPreview: `sing-box:${protocol}://***@${server}:${port} #${tag.slice(0, 36)}`,
        })
      );
    }
  } catch {
    quarantined.push({ raw: rawJson.slice(0, 100), reason: 'Invalid JSON syntax for sing-box configuration', detectedScheme: 'json' });
  }

  return { nodes, quarantined, totalFound, duplicateCount, detectedFormat: 'sing-box-json' };
}

export function parseClashYamlProxies(yamlText: string, sourceId: string): ParseResult {
  const nodes: VpnNode[] = [];
  const quarantined: ParseResult['quarantined'] = [];
  const seen = new Set<string>();
  let duplicateCount = 0;
  let totalFound = 0;

  const extractInline = (block: string, field: string): string => {
    const m = block.match(new RegExp(`(?:^|[,{\\s])${field}\\s*:\\s*["']?([^"',}\\n]+)["']?`, 'i'));
    return m ? m[1].trim() : '';
  };

  // Format A: inline flow mappings `- { name: ..., type: ..., server: ..., port: ... }`
  const inlineRegex = /-\s*\{([^}]+)\}/g;
  let inlineMatch: RegExpExecArray | null;
  const processedInline = new Set<string>();
  while ((inlineMatch = inlineRegex.exec(yamlText)) !== null) {
    processedInline.add(inlineMatch[0]);
    const content = inlineMatch[1];
    totalFound++;
    const type = extractInline(content, 'type').toLowerCase();
    const server = extractInline(content, 'server');
    const port = parseInt(extractInline(content, 'port'), 10);
    const name = extractInline(content, 'name') || `${server}:${port}`;
    const secret = extractInline(content, 'uuid') || extractInline(content, 'password') || '';

    if (!server || !isValidPort(port)) {
      quarantined.push({ raw: content.slice(0, 100), reason: 'Missing server or invalid port in Clash proxy entry', detectedScheme: 'clash-yaml' });
      continue;
    }

    const protocol: ProtocolType | null =
      type === 'ss' ? 'shadowsocks' :
      type === 'hy2' ? 'hysteria2' :
      ['vless', 'vmess', 'trojan', 'shadowsocks', 'socks5', 'http', 'wireguard', 'hysteria2'].includes(type)
        ? (type as ProtocolType)
        : null;

    if (!protocol) {
      quarantined.push({ raw: name.slice(0, 100), reason: `Unsupported Clash proxy type: ${type || 'unknown'}`, detectedScheme: 'clash-yaml' });
      continue;
    }

    const configHash = makeHash(`clash:${protocol}:${secret}@${server}:${port}`);
    if (seen.has(configHash)) {
      duplicateCount++;
      continue;
    }
    seen.add(configHash);

    nodes.push(
      makeBaseNode({
        idPrefix: protocol === 'shadowsocks' ? 'ss' : protocol,
        configHash,
        sourceId,
        protocol,
        hostname: server,
        port,
        label: name,
        rawConfig: inlineMatch[0],
        configPreview: `clash:${protocol}://***@${server}:${port} #${name.slice(0, 36)}`,
      })
    );
  }

  // Format B: multi-line YAML block items under `proxies:`
  if (nodes.length === 0) {
    const proxiesSection = yamlText.split(/^proxies:\s*$/m)[1];
    if (proxiesSection) {
      const endSection = proxiesSection.split(/^[a-zA-Z0-9_-]+:\s*$/m)[0] || proxiesSection;
      const itemBlocks = endSection.split(/\n\s*-\s+/).slice(1);
      for (const block of itemBlocks) {
        const type = extractInline(block, 'type').toLowerCase();
        const server = extractInline(block, 'server');
        const port = parseInt(extractInline(block, 'port'), 10);
        if (!type && !server) continue;
        totalFound++;
        const name = extractInline(block, 'name') || `${server}:${port}`;
        const secret = extractInline(block, 'uuid') || extractInline(block, 'password') || '';

        if (!server || !isValidPort(port)) {
          quarantined.push({ raw: block.replace(/\s+/g, ' ').slice(0, 100), reason: 'Invalid server/port in Clash YAML block', detectedScheme: 'clash-yaml' });
          continue;
        }
        const protocol: ProtocolType | null =
          type === 'ss' ? 'shadowsocks' :
          type === 'hy2' ? 'hysteria2' :
          ['vless', 'vmess', 'trojan', 'shadowsocks', 'socks5', 'http', 'wireguard', 'hysteria2'].includes(type)
            ? (type as ProtocolType)
            : null;
        if (!protocol) {
          quarantined.push({ raw: name.slice(0, 100), reason: `Unsupported Clash proxy type: ${type}`, detectedScheme: 'clash-yaml' });
          continue;
        }
        const configHash = makeHash(`clash:${protocol}:${secret}@${server}:${port}`);
        if (seen.has(configHash)) {
          duplicateCount++;
          continue;
        }
        seen.add(configHash);
        nodes.push(
          makeBaseNode({
            idPrefix: protocol === 'shadowsocks' ? 'ss' : protocol,
            configHash,
            sourceId,
            protocol,
            hostname: server,
            port,
            label: name,
            rawConfig: `- ${block.trim()}`.slice(0, 2000),
            configPreview: `clash:${protocol}://***@${server}:${port} #${name.slice(0, 36)}`,
          })
        );
      }
    }
  }

  return { nodes, quarantined, totalFound, duplicateCount, detectedFormat: 'clash-yaml' };
}

function parseSingleUriLine(
  line: string,
  sourceId: string,
  seenHashes: Set<string>,
  nodes: VpnNode[],
  quarantined: ParseResult['quarantined']
): { duplicate: boolean } {
  const scheme = (line.split('://')[0] || 'unknown').toLowerCase().slice(0, 32);
  let node: VpnNode | null = null;

  if (line.startsWith('vless://')) {
    node = parseVlessUri(line, sourceId);
  } else if (line.startsWith('vmess://')) {
    node = parseVmessUri(line, sourceId);
  } else if (line.startsWith('trojan://')) {
    node = parseTrojanUri(line, sourceId);
  } else if (line.startsWith('ss://')) {
    node = parseShadowsocksUri(line, sourceId);
  } else if (line.startsWith('hysteria2://') || line.startsWith('hy2://')) {
    node = parseHysteria2Uri(line, sourceId);
  } else if (line.startsWith('socks5://') || line.startsWith('socks://')) {
    node = parseGenericProxyUri(line, sourceId, 'socks5');
  } else if (line.startsWith('http://') || line.startsWith('https://')) {
    node = parseGenericProxyUri(line, sourceId, 'http');
  } else {
    quarantined.push({
      raw: line.slice(0, 100),
      reason: 'Unsupported or unparseable protocol scheme',
      detectedScheme: scheme,
    });
    return { duplicate: false };
  }

  if (!node) {
    quarantined.push({
      raw: maskUriSecret(line).slice(0, 100),
      reason: 'Malformed URI parameters, missing credentials, or invalid port',
      detectedScheme: scheme,
    });
    return { duplicate: false };
  }

  if (seenHashes.has(node.configurationHash)) {
    return { duplicate: true };
  }
  seenHashes.add(node.configurationHash);
  nodes.push(node);
  return { duplicate: false };
}

function preprocessRawSubscription(rawText: string, sourceId: string):
  | { immediate: ParseResult }
  | { lines: string[]; detectedFormat: string } {
  let text = rawText.trim();
  if (!text) {
    return {
      immediate: { nodes: [], quarantined: [], totalFound: 0, duplicateCount: 0, detectedFormat: 'empty' },
    };
  }

  let detectedFormat = 'uri-list';
  if (!text.includes('://') && !text.includes('proxies:') && !text.startsWith('{') && /^[A-Za-z0-9+/=_\-\r\n]+$/.test(text)) {
    try {
      const normalized = text.replace(/[\r\n]/g, '').replace(/-/g, '+').replace(/_/g, '/');
      const decoded = Buffer.from(normalized, 'base64').toString('utf8');
      if (decoded.includes('://') || decoded.includes('proxies:') || decoded.includes('"outbounds"')) {
        text = decoded.trim();
        detectedFormat = 'base64-subscription';
      }
    } catch {
      // Keep original text
    }
  }

  if (text.startsWith('{') && text.includes('"outbounds"')) {
    return { immediate: parseSingBoxJson(text, sourceId) };
  }
  if (/^proxies:\s*$/m.test(text) || (text.includes('proxies:') && text.includes('server:'))) {
    return { immediate: parseClashYamlProxies(text, sourceId) };
  }
  if (text.includes('[Interface]') && text.includes('[Peer]')) {
    const wgNode = parseWireguardConfig(text, sourceId);
    if (wgNode) {
      return {
        immediate: { nodes: [wgNode], quarantined: [], totalFound: 1, duplicateCount: 0, detectedFormat: 'wireguard-ini' },
      };
    }
    return {
      immediate: {
        nodes: [],
        quarantined: [{ raw: text.slice(0, 100), reason: 'WireGuard config missing Endpoint or PublicKey', detectedScheme: 'wireguard' }],
        totalFound: 1,
        duplicateCount: 0,
        detectedFormat: 'wireguard-ini',
      },
    };
  }

  return { lines: text.split(/[\r\n]+/), detectedFormat };
}

export function parseRawSubscriptionContent(rawText: string, sourceId: string): ParseResult {
  const prep = preprocessRawSubscription(rawText, sourceId);
  if ('immediate' in prep) return prep.immediate;

  const nodes: VpnNode[] = [];
  const quarantined: ParseResult['quarantined'] = [];
  const seenHashes = new Set<string>();
  let duplicateCount = 0;
  let totalFound = 0;

  for (const rawLine of prep.lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('//')) continue;
    totalFound++;
    if (parseSingleUriLine(line, sourceId, seenHashes, nodes, quarantined).duplicate) {
      duplicateCount++;
    }
  }

  return { nodes, quarantined, totalFound, duplicateCount, detectedFormat: prep.detectedFormat };
}

/**
 * Non-blocking chunked parser yielding every 250 lines via setImmediate so WebSocket,
 * SSE streaming, and Telegram polling remain responsive on large feeds.
 */
export async function parseRawSubscriptionContentAsync(
  rawText: string,
  sourceId: string,
  chunkSize: number = 250
): Promise<ParseResult> {
  const prep = preprocessRawSubscription(rawText, sourceId);
  if ('immediate' in prep) return prep.immediate;

  const nodes: VpnNode[] = [];
  const quarantined: ParseResult['quarantined'] = [];
  const seenHashes = new Set<string>();
  let duplicateCount = 0;
  let totalFound = 0;

  for (let i = 0; i < prep.lines.length; i++) {
    const line = prep.lines[i].trim();
    if (line && !line.startsWith('#') && !line.startsWith('//')) {
      totalFound++;
      if (parseSingleUriLine(line, sourceId, seenHashes, nodes, quarantined).duplicate) {
        duplicateCount++;
      }
    }
    if (i > 0 && i % chunkSize === 0) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
  }

  return { nodes, quarantined, totalFound, duplicateCount, detectedFormat: prep.detectedFormat };
}
