import type { ClientFormat, VpnNode } from '../types/index.js';

interface ParsedCredentials {
  uuid?: string;
  password?: string;
  method?: string;
  sni?: string;
  network?: string;
  tls?: boolean;
  path?: string;
}

function extractNodeCredentials(node: VpnNode): ParsedCredentials | null {
  const raw = node.rawConfig || '';
  if (!raw) return null;

  try {
    if (node.protocol === 'vless' && raw.startsWith('vless://')) {
      const u = new URL(raw);
      return {
        uuid: u.username,
        sni: u.searchParams.get('sni') || node.hostname,
        network: u.searchParams.get('type') || 'tcp',
        tls: (u.searchParams.get('security') || '') === 'tls' || (u.searchParams.get('security') || '') === 'reality',
        path: u.searchParams.get('path') || undefined,
      };
    }
    if (node.protocol === 'trojan' && raw.startsWith('trojan://')) {
      const u = new URL(raw);
      return {
        password: decodeURIComponent(u.username),
        sni: u.searchParams.get('sni') || node.hostname,
        tls: true,
      };
    }
    if (node.protocol === 'vmess' && raw.startsWith('vmess://')) {
      const json = JSON.parse(Buffer.from(raw.slice(8).trim(), 'base64').toString('utf8'));
      return {
        uuid: String(json.id || ''),
        network: String(json.net || 'tcp'),
        tls: json.tls === 'tls',
        path: json.path || undefined,
        sni: json.sni || json.host || node.hostname,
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

export function exportV2RayBase64(nodes: VpnNode[]): string {
  const uris = nodes
    .filter((n) => n.rawConfig && /^(vless|vmess|trojan|ss|hysteria2|hy2|socks5|http|https):\/\//i.test(n.rawConfig))
    .map((n) => n.rawConfig!.trim());
  return Buffer.from(uris.join('\n'), 'utf8').toString('base64');
}

export function exportShadowrocket(nodes: VpnNode[]): string {
  return exportV2RayBase64(nodes);
}

export function exportClashYaml(nodes: VpnNode[], subscriptionName: string = 'NEXUS-VPN'): string {
  const proxyNames: string[] = [];
  const proxyEntries: string[] = [];
  let skipped = 0;

  for (const node of nodes) {
    const creds = extractNodeCredentials(node);
    if (!creds) {
      skipped++;
      continue;
    }

    const pName = `${node.countryCode || 'UNK'}-${node.protocol.toUpperCase()}-${node.hostname.slice(0, 18)}:${node.port}`;

    if (node.protocol === 'trojan' && creds.password) {
      proxyNames.push(pName);
      proxyEntries.push(`  - name: ${yamlStr(pName)}
    type: trojan
    server: ${yamlStr(node.hostname)}
    port: ${node.port}
    password: ${yamlStr(creds.password)}
    sni: ${yamlStr(creds.sni || node.hostname)}`);
    } else if (node.protocol === 'vless' && creds.uuid) {
      proxyNames.push(pName);
      proxyEntries.push(`  - name: ${yamlStr(pName)}
    type: vless
    server: ${yamlStr(node.hostname)}
    port: ${node.port}
    uuid: ${yamlStr(creds.uuid)}
    network: ${yamlStr(creds.network || 'tcp')}
    tls: ${creds.tls ? 'true' : 'false'}`);
    } else if (node.protocol === 'vmess' && creds.uuid) {
      proxyNames.push(pName);
      proxyEntries.push(`  - name: ${yamlStr(pName)}
    type: vmess
    server: ${yamlStr(node.hostname)}
    port: ${node.port}
    uuid: ${yamlStr(creds.uuid)}
    alterId: 0
    cipher: auto`);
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

  return `# NEXUS VPN Intelligence — Generated Clash Config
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
${proxyNames.map((n) => `      - ${yamlStr(n)}`).join('\n')}
      - DIRECT

rules:
  - GEOIP,private,DIRECT
  - MATCH,SELECT-NODE
`;
}

export function exportSingBoxJson(nodes: VpnNode[], subscriptionName: string = 'NEXUS-VPN'): string {
  const outbounds: Record<string, unknown>[] = [];
  const tags: string[] = [];

  for (const node of nodes) {
    const creds = extractNodeCredentials(node);
    if (!creds) continue;

    const tag = `${node.countryCode || 'UNK'}-${node.protocol}-${node.hostname.slice(0, 14)}:${node.port}`;

    if (node.protocol === 'vless' && creds.uuid) {
      tags.push(tag);
      outbounds.push({
        type: 'vless',
        tag,
        server: node.hostname,
        server_port: node.port,
        uuid: creds.uuid,
        tls: creds.tls ? { enabled: true, server_name: creds.sni || node.hostname } : undefined,
      });
    } else if (node.protocol === 'trojan' && creds.password) {
      tags.push(tag);
      outbounds.push({
        type: 'trojan',
        tag,
        server: node.hostname,
        server_port: node.port,
        password: creds.password,
        tls: { enabled: true, server_name: creds.sni || node.hostname },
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
        { type: 'selector', tag: 'Manual-Select', outbounds: [...tags, 'direct'] },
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
  subName: string = 'NEXUS-VPN'
): { contentType: string; data: string } {
  switch (format) {
    case 'clash':
      return { contentType: 'text/yaml; charset=utf-8', data: exportClashYaml(nodes, subName) };
    case 'sing-box':
    case 'singbox':
      return { contentType: 'application/json; charset=utf-8', data: exportSingBoxJson(nodes, subName) };
    case 'shadowrocket':
      return { contentType: 'text/plain; charset=utf-8', data: exportShadowrocket(nodes) };
    case 'v2ray':
    case 'base64':
    case 'auto':
    default:
      return { contentType: 'text/plain; charset=utf-8', data: exportV2RayBase64(nodes) };
  }
}
