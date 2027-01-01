import type { ClientFormat, VpnNode } from '../types/index.ts';

interface ParsedCredentials {
  uuid?: string;
  password?: string;
  method?: string;
  sni?: string;
  network?: string;
  tls?: boolean;
  security?: string;
  flow?: string;
  fp?: string;
  pbk?: string;
  sid?: string;
  spx?: string;
  alpn?: string[];
  path?: string;
  host?: string;
  serviceName?: string;
  obfs?: string;
  obfsPassword?: string;
  insecure?: boolean;
}

const COUNTRY_RU_LABEL: Record<string, { flag: string; ru: string }> = {
  DE: { flag: '🇩🇪', ru: 'Германия' },
  NL: { flag: '🇳🇱', ru: 'Нидерланды' },
  FI: { flag: '🇫🇮', ru: 'Финляндия' },
  SE: { flag: '🇸🇪', ru: 'Швеция' },
  US: { flag: '🇺🇸', ru: 'США' },
  GB: { flag: '🇬🇧', ru: 'Британия' },
  FR: { flag: '🇫🇷', ru: 'Франция' },
  JP: { flag: '🇯🇵', ru: 'Япония' },
  SG: { flag: '🇸🇬', ru: 'Сингапур' },
  CH: { flag: '🇨🇭', ru: 'Швейцария' },
  PL: { flag: '🇵🇱', ru: 'Польша' },
  AT: { flag: '🇦🇹', ru: 'Австрия' },
  KZ: { flag: '🇰🇿', ru: 'Казахстан' },
  TR: { flag: '🇹🇷', ru: 'Турция' },
  CA: { flag: '🇨🇦', ru: 'Канада' },
  HK: { flag: '🇭🇰', ru: 'Гонконг' },
  RU: { flag: '🇷🇺', ru: 'Россия' },
};

export function formatReadableNodeTag(node: VpnNode, isRuPool: boolean = false, index?: number): string {
  const iso = (node.countryCode || 'UNK').toUpperCase();
  const meta = COUNTRY_RU_LABEL[iso] || { flag: '🌐', ru: iso === 'UNK' ? 'Узел' : iso };
  const protoLabel = node.protocol === 'hysteria2' ? 'HY2' : node.protocol.toUpperCase();
  const ping = node.latencyMs > 0 ? `${node.latencyMs}ms` : node.probeStatus === 'handshake_ok' ? 'TLS OK' : 'проверка';
  const ruMark = isRuPool ? ' · РФ' : '';
  const numPrefix = typeof index === 'number' ? `#${index + 1} ` : '';
  return `${numPrefix}${meta.flag} ${meta.ru} · ${protoLabel} · ${ping}${ruMark}`;
}

function splitAlpn(raw: string | null): string[] | undefined {
  if (!raw) return undefined;
  const arr = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return arr.length > 0 ? arr : undefined;
}

function extractNodeCredentials(node: VpnNode): ParsedCredentials | null {
  const raw = node.rawConfig || '';
  if (!raw) return null;

  try {
    if (node.protocol === 'vless' && raw.startsWith('vless://')) {
      const u = new URL(raw);
      const sec = (u.searchParams.get('security') || '').toLowerCase();
      return {
        uuid: u.username,
        sni: u.searchParams.get('sni') || node.hostname,
        network: (u.searchParams.get('type') || 'tcp').toLowerCase(),
        security: sec || 'none',
        tls: sec === 'tls' || sec === 'reality',
        flow: u.searchParams.get('flow') || undefined,
        fp: u.searchParams.get('fp') || undefined,
        pbk: u.searchParams.get('pbk') || undefined,
        sid: u.searchParams.get('sid') || undefined,
        spx: u.searchParams.get('spx') || undefined,
        alpn: splitAlpn(u.searchParams.get('alpn')),
        path: u.searchParams.get('path') || undefined,
        host: u.searchParams.get('host') || undefined,
        serviceName: u.searchParams.get('serviceName') || undefined,
      };
    }
    if (node.protocol === 'hysteria2' && (raw.startsWith('hysteria2://') || raw.startsWith('hy2://'))) {
      const normalized = raw.startsWith('hy2://') ? `https://${raw.slice(6)}` : `https://${raw.slice(12)}`;
      const u = new URL(normalized);
      return {
        password: decodeURIComponent(u.username || u.password || ''),
        sni: u.searchParams.get('sni') || node.hostname,
        tls: true,
        obfs: u.searchParams.get('obfs') || undefined,
        obfsPassword: u.searchParams.get('obfs-password') || undefined,
        insecure: u.searchParams.get('insecure') === '1' || u.searchParams.get('allowInsecure') === '1',
        alpn: splitAlpn(u.searchParams.get('alpn')),
      };
    }
    if (node.protocol === 'trojan' && raw.startsWith('trojan://')) {
      const u = new URL(raw);
      return {
        password: decodeURIComponent(u.username),
        sni: u.searchParams.get('sni') || node.hostname,
        network: (u.searchParams.get('type') || 'tcp').toLowerCase(),
        tls: true,
        fp: u.searchParams.get('fp') || undefined,
        alpn: splitAlpn(u.searchParams.get('alpn')),
        path: u.searchParams.get('path') || undefined,
        host: u.searchParams.get('host') || undefined,
        serviceName: u.searchParams.get('serviceName') || undefined,
        insecure: u.searchParams.get('allowInsecure') === '1' || u.searchParams.get('insecure') === '1',
      };
    }
    if (node.protocol === 'vmess' && raw.startsWith('vmess://')) {
      const json = JSON.parse(Buffer.from(raw.slice(8).trim(), 'base64').toString('utf8'));
      return {
        uuid: String(json.id || ''),
        network: String(json.net || 'tcp').toLowerCase(),
        tls: json.tls === 'tls',
        path: json.path || undefined,
        host: json.host || undefined,
        sni: json.sni || json.host || node.hostname,
        alpn: splitAlpn(json.alpn || null),
      };
    }
    if (node.protocol === 'shadowsocks' && raw.startsWith('ss://')) {
      let body = raw.slice(5).split('#')[0].split('?')[0];
      let decoded = '';
      if (body.includes('@')) {
        decoded = Buffer.from(body.slice(0, body.lastIndexOf('@')), 'base64').toString('utf8');
      } else {
        decoded = Buffer.from(body, 'base64').toString('utf8').split('@')[0];
      }
      const colonIdx = decoded.indexOf(':');
      if (colonIdx !== -1) {
        return {
          method: decoded.slice(0, colonIdx),
          password: decoded.slice(colonIdx + 1),
        };
      }
    }
  } catch {
    return null;
  }

  return null;
}

function yamlStr(val: string): string {
  return JSON.stringify(String(val).replace(/[\r\n]+/g, ' '));
}

function rewriteUriRemark(uri: string, readableTag: string): string {
  const trimmed = uri.trim();
  if (trimmed.startsWith('vmess://')) {
    try {
      const json = JSON.parse(Buffer.from(trimmed.slice(8), 'base64').toString('utf8'));
      json.ps = readableTag;
      return `vmess://${Buffer.from(JSON.stringify(json), 'utf8').toString('base64')}`;
    } catch {
      return trimmed;
    }
  }
  const hashIdx = trimmed.indexOf('#');
  const base = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  return `${base}#${encodeURIComponent(readableTag)}`;
}

export function collectUriLines(
  nodes: VpnNode[],
  options?: { ruIds?: Set<string>; tagById?: Map<string, string> }
): string[] {
  return nodes
    .filter((n) => n.rawConfig && /^(vless|vmess|trojan|ss|hysteria2|hy2|socks5|http|https):\/\//i.test(n.rawConfig))
    .map((n, idx) => {
      const tag =
        options?.tagById?.get(n.id) ||
        formatReadableNodeTag(n, options?.ruIds ? options.ruIds.has(n.id) : false, idx);
      return rewriteUriRemark(n.rawConfig!, tag);
    });
}

export function exportRawUris(
  nodes: VpnNode[],
  options?: { ruIds?: Set<string>; tagById?: Map<string, string> }
): string {
  return collectUriLines(nodes, options).join('\n');
}

export function exportV2RayBase64(
  nodes: VpnNode[],
  options?: { ruIds?: Set<string>; tagById?: Map<string, string> }
): string {
  const uris = collectUriLines(nodes, options);
  return Buffer.from(uris.join('\n'), 'utf8').toString('base64');
}

export function exportShadowrocket(
  nodes: VpnNode[],
  options?: { ruIds?: Set<string>; tagById?: Map<string, string> }
): string {
  return exportV2RayBase64(nodes, options);
}

export function exportClashYaml(
  nodes: VpnNode[],
  subscriptionName: string = 'NEXUS-VPN',
  options?: { ruIds?: Set<string>; tagById?: Map<string, string> }
): string {
  const proxyNames: string[] = [];
  const usedNames = new Set<string>();
  const proxyEntries: string[] = [];
  let skipped = 0;

  const makeUniqueName = (base: string): string => {
    let candidate = base.replace(/[\r\n]/g, ' ').trim();
    if (!usedNames.has(candidate)) {
      usedNames.add(candidate);
      return candidate;
    }
    let counter = 2;
    while (usedNames.has(`${candidate} (${counter})`)) counter++;
    const unique = `${candidate} (${counter})`;
    usedNames.add(unique);
    return unique;
  };

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const creds = extractNodeCredentials(node);
    if (!creds) {
      skipped++;
      continue;
    }

    const baseTag =
      options?.tagById?.get(node.id) ||
      formatReadableNodeTag(node, options?.ruIds ? options.ruIds.has(node.id) : false, i);
    const pName = makeUniqueName(baseTag);

    if (node.protocol === 'trojan' && creds.password) {
      proxyNames.push(pName);
      const lines = [
        `  - name: ${yamlStr(pName)}`,
        `    type: trojan`,
        `    server: ${yamlStr(node.hostname)}`,
        `    port: ${node.port}`,
        `    password: ${yamlStr(creds.password)}`,
        `    sni: ${yamlStr(creds.sni || node.hostname)}`,
        `    udp: true`,
      ];
      if (creds.fp) lines.push(`    client-fingerprint: ${yamlStr(creds.fp)}`);
      if (creds.insecure) lines.push(`    skip-cert-verify: true`);
      if (creds.network === 'ws') {
        lines.push(`    network: ws`);
        lines.push(`    ws-opts:`);
        lines.push(`      path: ${yamlStr(creds.path || '/')}`);
        if (creds.host) {
          lines.push(`      headers:`);
          lines.push(`        Host: ${yamlStr(creds.host)}`);
        }
      } else if (creds.network === 'grpc' && creds.serviceName) {
        lines.push(`    network: grpc`);
        lines.push(`    grpc-opts:`);
        lines.push(`      grpc-service-name: ${yamlStr(creds.serviceName)}`);
      }
      proxyEntries.push(lines.join('\n'));
    } else if (node.protocol === 'vless' && creds.uuid) {
      proxyNames.push(pName);
      const lines = [
        `  - name: ${yamlStr(pName)}`,
        `    type: vless`,
        `    server: ${yamlStr(node.hostname)}`,
        `    port: ${node.port}`,
        `    uuid: ${yamlStr(creds.uuid)}`,
        `    network: ${yamlStr(creds.network || 'tcp')}`,
        `    tls: ${creds.tls ? 'true' : 'false'}`,
        `    udp: true`,
      ];
      if (creds.sni) lines.push(`    servername: ${yamlStr(creds.sni)}`);
      if (creds.flow) lines.push(`    flow: ${yamlStr(creds.flow)}`);
      if (creds.fp) lines.push(`    client-fingerprint: ${yamlStr(creds.fp)}`);
      if (creds.security === 'reality' && creds.pbk) {
        lines.push(`    reality-opts:`);
        lines.push(`      public-key: ${yamlStr(creds.pbk)}`);
        if (creds.sid) lines.push(`      short-id: ${yamlStr(creds.sid)}`);
      }
      if (creds.network === 'ws') {
        lines.push(`    ws-opts:`);
        lines.push(`      path: ${yamlStr(creds.path || '/')}`);
        if (creds.host) {
          lines.push(`      headers:`);
          lines.push(`        Host: ${yamlStr(creds.host)}`);
        }
      } else if (creds.network === 'grpc' && creds.serviceName) {
        lines.push(`    grpc-opts:`);
        lines.push(`      grpc-service-name: ${yamlStr(creds.serviceName)}`);
      }
      proxyEntries.push(lines.join('\n'));
    } else if (node.protocol === 'hysteria2' && creds.password) {
      proxyNames.push(pName);
      const lines = [
        `  - name: ${yamlStr(pName)}`,
        `    type: hysteria2`,
        `    server: ${yamlStr(node.hostname)}`,
        `    port: ${node.port}`,
        `    password: ${yamlStr(creds.password)}`,
        `    sni: ${yamlStr(creds.sni || node.hostname)}`,
      ];
      if (creds.obfs) lines.push(`    obfs: ${yamlStr(creds.obfs)}`);
      if (creds.obfsPassword) lines.push(`    obfs-password: ${yamlStr(creds.obfsPassword)}`);
      if (creds.insecure) lines.push(`    skip-cert-verify: true`);
      proxyEntries.push(lines.join('\n'));
    } else if (node.protocol === 'vmess' && creds.uuid) {
      proxyNames.push(pName);
      const lines = [
        `  - name: ${yamlStr(pName)}`,
        `    type: vmess`,
        `    server: ${yamlStr(node.hostname)}`,
        `    port: ${node.port}`,
        `    uuid: ${yamlStr(creds.uuid)}`,
        `    alterId: 0`,
        `    cipher: auto`,
        `    tls: ${creds.tls ? 'true' : 'false'}`,
        `    udp: true`,
      ];
      if (creds.sni) lines.push(`    servername: ${yamlStr(creds.sni)}`);
      if (creds.network === 'ws') {
        lines.push(`    network: ws`);
        lines.push(`    ws-opts:`);
        lines.push(`      path: ${yamlStr(creds.path || '/')}`);
        if (creds.host) {
          lines.push(`      headers:`);
          lines.push(`        Host: ${yamlStr(creds.host)}`);
        }
      }
      proxyEntries.push(lines.join('\n'));
    } else if (node.protocol === 'shadowsocks' && creds.method && creds.password) {
      proxyNames.push(pName);
      proxyEntries.push(`  - name: ${yamlStr(pName)}
    type: ss
    server: ${yamlStr(node.hostname)}
    port: ${node.port}
    cipher: ${yamlStr(creds.method)}
    password: ${yamlStr(creds.password)}`);
    } else {
      skipped++;
    }
  }

  return `# NEXUS VPN Intelligence — Generated Clash Meta Config
# Subscription: ${subscriptionName.replace(/[\r\n]+/g, ' ')}
# Exported: ${proxyNames.length} | Skipped (missing credentials): ${skipped}
# Generated: ${new Date().toISOString()}

port: 7890
socks-port: 7891
allow-lan: false
mode: rule
log-level: info

proxies:
${proxyEntries.length > 0 ? proxyEntries.join('\n') : '  []'}

proxy-groups:
  - name: "SELECT-NODE"
    type: select
    proxies:
      - AUTO-BEST
${proxyNames.map((n) => `      - ${yamlStr(n)}`).join('\n')}
      - DIRECT
  - name: "AUTO-BEST"
    type: url-test
    url: https://www.gstatic.com/generate_204
    interval: 300
    proxies:
${proxyNames.length > 0 ? proxyNames.map((n) => `      - ${yamlStr(n)}`).join('\n') : '      - DIRECT'}

rules:
  - GEOIP,private,DIRECT
  - GEOIP,RU,DIRECT
  - MATCH,SELECT-NODE
`;
}

export function exportSingBoxJson(
  nodes: VpnNode[],
  subscriptionName: string = 'NEXUS-VPN',
  options?: { ruIds?: Set<string>; tagById?: Map<string, string> }
): string {
  const outbounds: Record<string, unknown>[] = [];
  const tags: string[] = [];
  const usedTags = new Set<string>();

  const makeUniqueTag = (base: string): string => {
    let candidate = base.trim();
    if (!usedTags.has(candidate)) {
      usedTags.add(candidate);
      return candidate;
    }
    let counter = 2;
    while (usedTags.has(`${candidate} (${counter})`)) counter++;
    const unique = `${candidate} (${counter})`;
    usedTags.add(unique);
    return unique;
  };

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const creds = extractNodeCredentials(node);
    if (!creds) continue;

    const baseTag =
      options?.tagById?.get(node.id) ||
      formatReadableNodeTag(node, options?.ruIds ? options.ruIds.has(node.id) : false, i);
    const tag = makeUniqueTag(baseTag);

    if (node.protocol === 'vless' && creds.uuid) {
      tags.push(tag);
      const tlsObj: Record<string, unknown> | undefined = creds.tls
        ? {
            enabled: true,
            server_name: creds.sni || node.hostname,
            ...(creds.fp ? { utls: { enabled: true, fingerprint: creds.fp } } : {}),
            ...(creds.security === 'reality' && creds.pbk
              ? {
                  reality: {
                    enabled: true,
                    public_key: creds.pbk,
                    ...(creds.sid ? { short_id: creds.sid } : {}),
                  },
                }
              : {}),
          }
        : undefined;

      const transport: Record<string, unknown> | undefined =
        creds.network === 'ws'
          ? {
              type: 'ws',
              path: creds.path || '/',
              ...(creds.host ? { headers: { Host: creds.host } } : {}),
            }
          : creds.network === 'grpc' && creds.serviceName
          ? { type: 'grpc', service_name: creds.serviceName }
          : undefined;

      outbounds.push({
        type: 'vless',
        tag,
        server: node.hostname,
        server_port: node.port,
        uuid: creds.uuid,
        ...(creds.flow ? { flow: creds.flow } : {}),
        ...(tlsObj ? { tls: tlsObj } : {}),
        ...(transport ? { transport } : {}),
      });
    } else if (node.protocol === 'hysteria2' && creds.password) {
      tags.push(tag);
      outbounds.push({
        type: 'hysteria2',
        tag,
        server: node.hostname,
        server_port: node.port,
        password: creds.password,
        ...(creds.obfs
          ? { obfs: { type: creds.obfs, ...(creds.obfsPassword ? { password: creds.obfsPassword } : {}) } }
          : {}),
        tls: {
          enabled: true,
          server_name: creds.sni || node.hostname,
          ...(creds.insecure ? { insecure: true } : {}),
          ...(creds.alpn ? { alpn: creds.alpn } : {}),
        },
      });
    } else if (node.protocol === 'trojan' && creds.password) {
      tags.push(tag);
      const transport: Record<string, unknown> | undefined =
        creds.network === 'ws'
          ? {
              type: 'ws',
              path: creds.path || '/',
              ...(creds.host ? { headers: { Host: creds.host } } : {}),
            }
          : creds.network === 'grpc' && creds.serviceName
          ? { type: 'grpc', service_name: creds.serviceName }
          : undefined;

      outbounds.push({
        type: 'trojan',
        tag,
        server: node.hostname,
        server_port: node.port,
        password: creds.password,
        tls: {
          enabled: true,
          server_name: creds.sni || node.hostname,
          ...(creds.fp ? { utls: { enabled: true, fingerprint: creds.fp } } : {}),
          ...(creds.insecure ? { insecure: true } : {}),
        },
        ...(transport ? { transport } : {}),
      });
    } else if (node.protocol === 'vmess' && creds.uuid) {
      tags.push(tag);
      outbounds.push({
        type: 'vmess',
        tag,
        server: node.hostname,
        server_port: node.port,
        uuid: creds.uuid,
        security: 'auto',
        ...(creds.tls
          ? { tls: { enabled: true, server_name: creds.sni || node.hostname } }
          : {}),
        ...(creds.network === 'ws'
          ? {
              transport: {
                type: 'ws',
                path: creds.path || '/',
                ...(creds.host ? { headers: { Host: creds.host } } : {}),
              },
            }
          : {}),
      });
    } else if (node.protocol === 'shadowsocks' && creds.method && creds.password) {
      tags.push(tag);
      outbounds.push({
        type: 'shadowsocks',
        tag,
        server: node.hostname,
        server_port: node.port,
        method: creds.method,
        password: creds.password,
      });
    }
  }

  return JSON.stringify(
    {
      _nexus_meta: {
        platform: 'NEXUS VPN Intelligence',
        subscription: subscriptionName,
        generated: new Date().toISOString(),
        exportedNodes: outbounds.length,
      },
      log: { level: 'info', timestamp: true },
      inbounds: [{ type: 'mixed', tag: 'mixed-in', listen: '127.0.0.1', listen_port: 2080 }],
      outbounds: [
        { type: 'selector', tag: 'Manual-Select', outbounds: ['Auto-Best', ...tags, 'direct'] },
        {
          type: 'urltest',
          tag: 'Auto-Best',
          outbounds: tags.length > 0 ? tags : ['direct'],
          url: 'https://www.gstatic.com/generate_204',
          interval: '5m',
        },
        ...outbounds,
        { type: 'direct', tag: 'direct' },
      ],
    },
    null,
    2
  );
}

export function formatSubscriptionOutput(
  nodes: VpnNode[],
  format: ClientFormat | string,
  subName: string = 'NEXUS-VPN',
  options?: { ruIds?: Set<string>; tagById?: Map<string, string> }
): { contentType: string; data: string; resolvedFormat: string } {
  const norm = String(format || 'base64').toLowerCase().trim();
  switch (norm) {
    case 'clash':
      return {
        contentType: 'text/yaml; charset=utf-8',
        data: exportClashYaml(nodes, subName, options),
        resolvedFormat: 'clash',
      };
    case 'sing-box':
    case 'singbox':
      return {
        contentType: 'application/json; charset=utf-8',
        data: exportSingBoxJson(nodes, subName, options),
        resolvedFormat: 'sing-box',
      };
    case 'raw':
      return {
        contentType: 'text/plain; charset=utf-8',
        data: exportRawUris(nodes, options),
        resolvedFormat: 'raw',
      };
    case 'shadowrocket':
      return {
        contentType: 'text/plain; charset=utf-8',
        data: exportShadowrocket(nodes, options),
        resolvedFormat: 'shadowrocket',
      };
    case 'v2ray':
    case 'base64':
    case 'auto':
    default:
      return {
        contentType: 'text/plain; charset=utf-8',
        data: exportV2RayBase64(nodes, options),
        resolvedFormat: 'base64',
      };
  }
}

