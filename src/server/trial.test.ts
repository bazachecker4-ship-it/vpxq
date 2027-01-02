import { describe, it, expect } from 'vitest';
import {
  getTrialBucket,
  computeTrialTokenForBucket,
  computeTrialShortCode,
  validateTrialToken,
  isValidTrialToken,
  resolveSubscriptionFormat,
  buildTrialSubscriptionPayload,
} from './trial.ts';
import { storage } from './storage.ts';

describe('Trial Token & Subscription Generation Logic', () => {
  it('should compute consistent trial buckets and tokens', () => {
    const now = 1700000000000;
    const bucket1 = getTrialBucket(now);
    const bucket2 = getTrialBucket(now + 1000);
    expect(bucket1).toBe(bucket2);

    const token = computeTrialTokenForBucket(bucket1);
    expect(token).toBeDefined();
    expect(token.length).toBeGreaterThanOrEqual(20);

    const shortCode = computeTrialShortCode(token);
    expect(shortCode).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  });

  it('should validate current trial tokens and grace windows', () => {
    const now = Date.now();
    const currentBucket = getTrialBucket(now);
    const currentToken = computeTrialTokenForBucket(currentBucket);

    const result = validateTrialToken(currentToken, now);
    expect(result.valid).toBe(true);
    expect(result.rotationState).toBe('active');
    expect(isValidTrialToken(currentToken)).toBe(true);

    // Invalid token format should fail
    expect(isValidTrialToken('short')).toBe(false);
    expect(isValidTrialToken('invalid_token_with_invalid_chars!@#$')).toBe(false);
  });

  it('should resolve subscription formats correctly based on user-agent and client hints', () => {
    expect(resolveSubscriptionFormat('auto', 'ClashForWindows/1.18.0')).toBe('clash');
    expect(resolveSubscriptionFormat('auto', 'v2rayNG/1.8.5')).toBe('base64');
    expect(resolveSubscriptionFormat('auto', 'sing-box/1.8.0')).toBe('sing-box');
    expect(resolveSubscriptionFormat('auto', 'Shadowrocket/1.9.0')).toBe('shadowrocket');
    expect(resolveSubscriptionFormat('auto', 'Mozilla/5.0 (Unknown browser)')).toBe('base64');

    // Explicit format override
    expect(resolveSubscriptionFormat('clash', 'v2rayNG')).toBe('clash');
    expect(resolveSubscriptionFormat('v2ray', 'Clash')).toBe('base64');
    expect(resolveSubscriptionFormat('singbox', 'Clash')).toBe('sing-box');
  });

  it('should build trial subscription payload with correct headers and structure', () => {
    // Seed some mock nodes in storage for testing
    storage.nodes.clear();
    storage.nodes.set('node-1', {
      id: 'node-1',
      sourceId: 'src-1',
      protocol: 'vless',
      hostname: 'us1.example.com',
      port: 443,
      country: 'United States',
      countryCode: 'US',
      label: 'Test Node US',
      configurationHash: 'hash1',
      validationStatus: 'valid',
      probeStatus: 'tunnel_ok',
      latencyMs: 45,
      stabilityScore: 95,
      overallScore: 92,
      compatibility: { clash: true, singBox: true, v2ray: true, shadowrocket: true, hiddify: true, nekobox: true },
      firstSeen: new Date().toISOString(),
      lastSeen: new Date().toISOString(),
      lastChecked: new Date().toISOString(),
      rawConfig: 'vless://uuid@us1.example.com:443?encryption=none&security=tls#Test-US',
    });
    storage.nodes.set('node-2', {
      id: 'node-2',
      sourceId: 'src-1',
      protocol: 'trojan',
      hostname: 'de1.example.com',
      port: 8443,
      country: 'Germany',
      countryCode: 'DE',
      label: 'Test Node DE',
      configurationHash: 'hash2',
      validationStatus: 'valid',
      probeStatus: 'handshake_ok',
      latencyMs: 60,
      stabilityScore: 90,
      overallScore: 88,
      compatibility: { clash: true, singBox: true, v2ray: true, shadowrocket: true, hiddify: true, nekobox: true },
      firstSeen: new Date().toISOString(),
      lastSeen: new Date().toISOString(),
      lastChecked: new Date().toISOString(),
      rawConfig: 'trojan://password@de1.example.com:8443#Test-DE',
    });
    storage.poolVersion = 1;

    const payload = buildTrialSubscriptionPayload('base64', 'v2rayNG/1.8.5', {
      pool: 'smart_country',
      country: 'US',
      isLive: true,
    });

    expect(payload).toBeDefined();
    expect(payload.resolvedFormat).toBe('base64');
    expect(payload.nodeCount).toBeGreaterThan(0);
    expect(payload.headers['Profile-Title']).toBeDefined();
    expect(payload.headers['Subscription-Userinfo']).toBeDefined();
    expect(payload.etag).toBeDefined();
    expect(payload.data).toBeDefined();
  });
});
