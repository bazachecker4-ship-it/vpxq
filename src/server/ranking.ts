import type { SystemSettings, VpnNode } from '../types/index.ts';

export function calculateNodeScore(
  node: VpnNode,
  weights: SystemSettings['rankingWeights'],
  sourceReputation: number = 75
): { overallScore: number; confidencePct: number } {
  // If node is offline, overall score drops drastically
  if (node.probeStatus === 'offline') {
    return { overallScore: 5, confidencePct: 90 };
  }
  if (node.probeStatus === 'untested') {
    return { overallScore: 50, confidencePct: 30 }; // lack of data reduces confidence
  }

  // 1. Connection Success (25%)
  let connScore = 0;
  if (node.probeStatus === 'tunnel_ok') connScore = 100;
  else if (node.probeStatus === 'handshake_ok') connScore = 90;
  else if (node.probeStatus === 'reachable') connScore = 65;

  // 2. Stability (20%) - 0 when unmeasured
  const stabScore = Math.min(100, Math.max(0, node.stabilityScore || 0));

  // 3. Speed (20%) - 0 when no speed test has been performed
  const speedMbps = node.speedMetrics?.downloadSpeedMbps || 0;
  const speedScore = speedMbps > 0 ? Math.min(100, Math.max(5, Math.round((speedMbps / 200) * 100))) : 0;

  // 4. Latency (15%) - lower latency = higher score
  const lat = node.latencyMs || 0;
  let latScore = 0;
  if (lat <= 0) latScore = 0;
  else if (lat < 50) latScore = 100;
  else if (lat < 100) latScore = 90;
  else if (lat < 180) latScore = 75;
  else if (lat < 300) latScore = 55;
  else if (lat < 600) latScore = 30;
  else latScore = 10;

  // 5. Regional Availability (10%)
  let regScore = 80;
  if (['Germany', 'Netherlands', 'Finland', 'Sweden', 'United States', 'Singapore'].includes(node.country)) {
    regScore = 95;
  } else if (node.country !== 'International') {
    regScore = 85;
  }

  // 6. Freshness (5%)
  const hoursSinceCheck = Math.max(0, (Date.now() - new Date(node.lastChecked || 0).getTime()) / 3600000);
  const freshScore = Math.max(10, Math.round(100 - hoursSinceCheck * 4));

  // 7. Source Reputation (5%)
  const srcScore = Math.min(100, Math.max(10, sourceReputation));

  const totalWeight =
    weights.connectionSuccess +
    weights.stability +
    weights.speed +
    weights.latency +
    weights.regionalAvailability +
    weights.freshness +
    weights.sourceReputation;

  const weightedSum =
    connScore * weights.connectionSuccess +
    stabScore * weights.stability +
    speedScore * weights.speed +
    latScore * weights.latency +
    regScore * weights.regionalAvailability +
    freshScore * weights.freshness +
    srcScore * weights.sourceReputation;

  const rawScore = Math.round(weightedSum / (totalWeight || 100));

  // Confidence calculation
  let confidence = 85;
  if (node.probeStatus === 'reachable' && !node.speedMetrics) confidence = 60;
  if (hoursSinceCheck > 24) confidence -= 20;

  return {
    overallScore: Math.min(100, Math.max(0, rawScore)),
    confidencePct: Math.min(100, Math.max(10, confidence)),
  };
}
