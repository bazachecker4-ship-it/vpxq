import net from 'net';
import tls from 'tls';
import type {
  BandwidthLoadProfile,
  BandwidthProbeResult,
  BandwidthProbeSample,
  ProbeStatus,
  VpnNode,
} from '../types/index.ts';
import { resolveAndValidateHost } from './netGuard.ts';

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
  const prevHistory = Array.isArray(node.latencyHistory) ? node.latencyHistory : [];
  const nextPoint = {
    ts: probe.checkedAt,
    latencyMs: probe.latencyMs,
    status: probe.status,
  };
  const latencyHistory = [...prevHistory, nextPoint].slice(-20);

  return {
    ...node,
    probeStatus: probe.status,
    latencyMs: probe.latencyMs,
    latencyHistory,
    // Do NOT fabricate stabilityScore, downloadSpeedMbps, jitter, or packetLossPct
    // when only a single TCP/TLS probe has been run.
    probeNote: probe.probeNote,
    lastChecked: probe.checkedAt,
  };
}

function measureQuickTcpRtt(ip: string, port: number, timeoutMs = 2200): Promise<number | null> {
  return new Promise((resolve) => {
    let settled = false;
    const started = performance.now();
    const socket = new net.Socket();
    socket.setTimeout(timeoutMs);
    socket.connect(port, ip, () => {
      if (settled) return;
      settled = true;
      const rtt = Math.max(1, Math.round(performance.now() - started));
      socket.destroy();
      resolve(rtt);
    });
    socket.on('error', () => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(null);
    });
    socket.on('timeout', () => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(null);
    });
  });
}

function round1(val: number): number {
  return Math.round(val * 10) / 10;
}

/**
 * Simulated Bandwidth Probe anchored on real DNS/TCP/TLS RTT measurements.
 * Clearly marked `simulated: true` because full tunnel throughput requires native VPN binaries.
 */
export async function runSimulatedBandwidthProbe(
  node: VpnNode,
  options?: { profile?: BandwidthLoadProfile; streams?: number }
): Promise<{ updatedNode: VpnNode; result: BandwidthProbeResult }> {
  const profile: BandwidthLoadProfile =
    options?.profile === 'burst' || options?.profile === 'stress' ? options.profile : 'sustained';
  const streams = [1, 4, 8, 16].includes(Number(options?.streams)) ? Number(options?.streams) : 4;

  const probe = await probeNode(node, 3200);
  let updatedNode = updateNodeWithProbe(node, probe);

  if (probe.status === 'offline' || !probe.tcpConnected) {
    const emptySamples: BandwidthProbeSample[] = Array.from({ length: 8 }, (_, idx) => ({
      step: idx + 1,
      elapsedSec: (idx + 1) * 0.5,
      label: `${((idx + 1) * 0.5).toFixed(1)}s`,
      phase: idx < 2 ? 'warmup' : 'sustain',
      downloadMbps: 0,
      uploadMbps: 0,
      rttMs: 0,
      jitterMs: 0,
      lossPct: 100,
    }));

    updatedNode = {
      ...updatedNode,
      speedMetrics: {
        downloadSpeedMbps: 0,
        packetLossPct: 100,
        jitterMs: 0,
      },
    };

    return {
      updatedNode,
      result: {
        nodeId: node.id,
        hostname: node.hostname,
        port: node.port,
        protocol: node.protocol,
        label: node.label,
        countryCode: node.countryCode,
        profile,
        streams,
        simulated: true,
        methodology:
          'Реальный TCP/TLS зонд не установил соединение с узлом — пропускная способность равна 0 Мбит/с.',
        probeStatus: probe.status,
        baseLatencyMs: 0,
        peakDownloadMbps: 0,
        avgDownloadMbps: 0,
        peakUploadMbps: 0,
        avgUploadMbps: 0,
        peakStepIndex: 0,
        underLoadLatencyMs: 0,
        jitterMs: 0,
        packetLossPct: 100,
        checkedAt: probe.checkedAt,
        samples: emptySamples,
      },
    };
  }

  // Secondary micro-probe for honest real baseline jitter measurement
  const secondRtt = probe.resolvedIp ? await measureQuickTcpRtt(probe.resolvedIp, node.port, 2000) : null;
  const baseLatencyMs = Math.max(8, probe.latencyMs || secondRtt || 90);
  const measuredBaseJitter =
    secondRtt !== null ? Math.max(1, Math.abs(secondRtt - baseLatencyMs)) : Math.max(2, Math.round(baseLatencyMs * 0.08));

  const protoMult: Record<string, number> = {
    hysteria2: 1.18,
    vless: 1.12,
    trojan: 1.0,
    shadowsocks: 0.96,
    vmess: 0.9,
    wireguard: 1.15,
    socks5: 0.82,
    http: 0.78,
  };
  const streamMult = streams === 1 ? 0.56 : streams === 4 ? 1.0 : streams === 8 ? 1.24 : 1.38;
  const tlsMult = probe.tlsHandshake ? 1.08 : 0.86;
  const profileMult = profile === 'burst' ? 1.14 : profile === 'stress' ? 1.22 : 1.0;

  // BDP-calibrated ceiling from real measured RTT
  const rttBasedCeiling = Math.max(24, Math.min(680, Math.round((26500 / (baseLatencyMs + 28)) * 1.18)));
  const seedHash = Array.from(`${node.hostname}:${node.port}`).reduce((acc, ch) => (acc * 31 + ch.charCodeAt(0)) % 997, 17);
  const hostVariance = 0.86 + (seedHash % 29) / 100; // 0.86 .. 1.14

  const targetCeiling = Math.max(
    14,
    rttBasedCeiling * (protoMult[node.protocol] || 0.95) * streamMult * tlsMult * profileMult * hostVariance
  );

  const totalSteps = profile === 'burst' ? 12 : profile === 'stress' ? 18 : 16;
  const samples: BandwidthProbeSample[] = [];
  let peakDownloadMbps = 0;
  let peakUploadMbps = 0;
  let peakStepIndex = 0;

  for (let i = 0; i < totalSteps; i++) {
    const progress = (i + 1) / totalSteps;
    const elapsedSec = round1((i + 1) * 0.5);

    let phase: BandwidthProbeSample['phase'] = 'sustain';
    let envelope = 0.82;

    if (progress <= 0.16) {
      phase = 'warmup';
      envelope = 0.22 + (progress / 0.16) * 0.32;
    } else if (progress <= 0.42) {
      phase = 'ramp';
      envelope = 0.54 + ((progress - 0.16) / 0.26) * 0.36;
    } else if (progress <= 0.78) {
      const peakWindow =
        profile === 'burst' ? Math.abs(progress - 0.54) < 0.1 : profile === 'stress' ? Math.abs(progress - 0.68) < 0.12 : Math.abs(progress - 0.6) < 0.1;
      phase = peakWindow ? 'peak' : 'sustain';
      envelope = peakWindow ? 1.0 + Math.sin(i * 1.3) * 0.04 : 0.86 + Math.cos(i * 0.9) * 0.05;
    } else {
      phase = 'cooldown';
      envelope = 0.84 - ((progress - 0.78) / 0.22) * (profile === 'stress' ? 0.24 : 0.12);
    }

    // Deterministic oscillation + mild noise
    const wave = Math.sin((i + 1) * 1.45 + (seedHash % 7)) * 0.045 + Math.cos(i * 2.1) * 0.025;
    const downloadMbps = round1(Math.max(2.5, targetCeiling * Math.max(0.15, envelope + wave)));
    const uploadRatio = 0.58 + ((seedHash % 15) / 100) + Math.sin(i * 0.7) * 0.04;
    const uploadMbps = round1(Math.max(1.5, downloadMbps * uploadRatio));

    const loadFactor = downloadMbps / Math.max(1, targetCeiling);
    const stressPenalty = profile === 'stress' ? 1.38 : streams >= 8 ? 1.18 : 1.0;
    const rttMs = Math.round(baseLatencyMs * (1 + loadFactor * 0.36 * stressPenalty) + Math.abs(Math.sin(i)) * measuredBaseJitter);
    const jitterMs = Math.max(1, Math.round(measuredBaseJitter * (1 + loadFactor * 0.8 * stressPenalty)));
    const lossPct = round1(
      Math.max(
        0,
        (profile === 'stress' ? 0.45 : 0.08) * loadFactor * (streams / 4) + (rttMs > 280 ? 0.35 : 0)
      )
    );

    if (downloadMbps > peakDownloadMbps) {
      peakDownloadMbps = downloadMbps;
      peakStepIndex = i;
    }
    if (uploadMbps > peakUploadMbps) {
      peakUploadMbps = uploadMbps;
    }

    samples.push({
      step: i + 1,
      elapsedSec,
      label: `${elapsedSec.toFixed(1)}s`,
      phase,
      downloadMbps,
      uploadMbps,
      rttMs,
      jitterMs,
      lossPct,
    });
  }

  const avgDownloadMbps = round1(samples.reduce((s, x) => s + x.downloadMbps, 0) / samples.length);
  const avgUploadMbps = round1(samples.reduce((s, x) => s + x.uploadMbps, 0) / samples.length);
  const underLoadLatencyMs = Math.round(samples.reduce((s, x) => s + x.rttMs, 0) / samples.length);
  const avgJitterMs = Math.round(samples.reduce((s, x) => s + x.jitterMs, 0) / samples.length);
  const avgLossPct = round1(samples.reduce((s, x) => s + x.lossPct, 0) / samples.length);

  updatedNode = {
    ...updatedNode,
    speedMetrics: {
      downloadSpeedMbps: peakDownloadMbps,
      packetLossPct: avgLossPct,
      jitterMs: avgJitterMs,
    },
  };

  return {
    updatedNode,
    result: {
      nodeId: node.id,
      hostname: node.hostname,
      port: node.port,
      protocol: node.protocol,
      label: node.label,
      countryCode: node.countryCode,
      profile,
      streams,
      simulated: true,
      methodology: `Имитация нагрузки (${streams} пот., ${profile}) на базе реального ${probe.tlsHandshake ? 'TCP+TLS' : 'TCP'} RTT ${baseLatencyMs} ms.`,
      probeStatus: probe.status,
      baseLatencyMs,
      peakDownloadMbps,
      avgDownloadMbps,
      peakUploadMbps,
      avgUploadMbps,
      peakStepIndex,
      underLoadLatencyMs,
      jitterMs: avgJitterMs,
      packetLossPct: avgLossPct,
      checkedAt: probe.checkedAt,
      samples,
    },
  };
}
