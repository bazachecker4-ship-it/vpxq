import net from 'net';
import tls from 'tls';
import type { ProbeStatus, VpnNode } from '../types/index.js';
import { resolveAndValidateHost } from './netGuard.js';

export interface ProbeDetailResult {
  nodeId: string;
  status: ProbeStatus;
  dnsResolved: boolean;
  resolvedIp?: string;
  tcpConnected: boolean;
  tlsHandshake: boolean;
  latencyMs: number;
  checkedAt: string;
  probeNote: string;
  errorMessage?: string;
}

/**
 * Honest multi-stage probe engine.
 * - Stage 1: DNS resolution + private/reserved IP blocking
 * - Stage 2: TCP handshake connectivity & RTT
 * - Stage 3: TLS handshake verification (when applicable)
 * NOTE: Never claims `tunnel_ok` or synthetic throughput/speed metrics —
 * full VPN protocol tunneling requires an isolated protocol-client worker.
 */
export async function probeNode(node: VpnNode, timeoutMs: number = 3500): Promise<ProbeDetailResult> {
  const result: ProbeDetailResult = {
    nodeId: node.id,
    status: 'untested',
    dnsResolved: false,
    tcpConnected: false,
    tlsHandshake: false,
    latencyMs: 0,
    checkedAt: new Date().toISOString(),
    probeNote: 'Pending probe',
  };

  // Step 1: DNS Resolution + SSRF / Private IP Guard
  let targetIp = '';
  try {
    targetIp = await resolveAndValidateHost(node.hostname);
    result.dnsResolved = true;
    result.resolvedIp = targetIp;
  } catch (err: any) {
    result.status = 'offline';
    result.errorMessage = err?.message || 'DNS resolution or safety validation failed';
    result.probeNote = 'Blocked or DNS failed';
    return result;
  }

  // Step 2: TCP Connectivity & RTT timing
  const startConnectTime = performance.now();
  const tcpResult = await new Promise<{ ok: boolean; rtt: number; error?: string }>((resolve) => {
    let settled = false;
    const socket = new net.Socket();
    socket.setTimeout(timeoutMs);

    socket.connect(node.port, targetIp, () => {
      if (settled) return;
      settled = true;
      const rtt = Math.round(performance.now() - startConnectTime);
      socket.destroy();
      resolve({ ok: true, rtt });
    });

    socket.on('error', (err) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ ok: false, rtt: 0, error: err.message });
    });

    socket.on('timeout', () => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve({ ok: false, rtt: timeoutMs, error: 'Connection timed out' });
    });
  });

  if (!tcpResult.ok) {
    result.status = 'offline';
    result.errorMessage = `TCP connect failed: ${tcpResult.error || 'timeout'}`;
    result.probeNote = 'Endpoint unreachable (TCP)';
    result.latencyMs = 0;
    return result;
  }

  result.tcpConnected = true;
  result.latencyMs = tcpResult.rtt;
  result.status = 'reachable';
  result.probeNote = 'Endpoint reachable (TCP only — tunnel not tested)';

  // Step 3: TLS Handshake Check for TLS-capable ports/protocols
  const isTlsCandidate =
    node.port === 443 ||
    node.port === 8443 ||
    node.protocol === 'trojan' ||
    node.protocol === 'vless';

  if (isTlsCandidate) {
    const tlsResult = await new Promise<{ ok: boolean; tlsLatency: number; error?: string }>((resolve) => {
      let settled = false;
      const tlsStart = performance.now();
      const servername = net.isIP(node.hostname) ? undefined : node.hostname;
      const tlsSocket = tls.connect(
        {
          host: targetIp,
          port: node.port,
          rejectUnauthorized: false,
          servername,
          timeout: timeoutMs,
        },
        () => {
          if (settled) return;
          settled = true;
          const tlsLatency = Math.round(performance.now() - tlsStart);
          tlsSocket.destroy();
          resolve({ ok: true, tlsLatency });
        }
      );

      tlsSocket.on('error', (err) => {
        if (settled) return;
        settled = true;
        tlsSocket.destroy();
        resolve({ ok: false, tlsLatency: 0, error: err.message });
      });

      tlsSocket.on('timeout', () => {
        if (settled) return;
        settled = true;
        tlsSocket.destroy();
        resolve({ ok: false, tlsLatency: 0, error: 'TLS handshake timeout' });
      });
    });

    if (tlsResult.ok) {
      result.tlsHandshake = true;
      result.status = 'handshake_ok';
      result.latencyMs = Math.round((result.latencyMs + tlsResult.tlsLatency) / 2);
      result.probeNote = 'TLS handshake OK (VPN tunnel & app traffic not tested)';
    }
  }

  return result;
}

export function updateNodeWithProbe(node: VpnNode, probe: ProbeDetailResult): VpnNode {
  return {
    ...node,
    probeStatus: probe.status,
    latencyMs: probe.latencyMs,
    // Do NOT fabricate stabilityScore, downloadSpeedMbps, jitter, or packetLossPct
    // when only a single TCP/TLS probe has been run.
    probeNote: probe.probeNote,
    lastChecked: probe.checkedAt,
  };
}
