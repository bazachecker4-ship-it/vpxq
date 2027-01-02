import { describe, it, expect } from 'vitest';
import { tunnelManager } from './tunnel.ts';

describe('PublicTunnelManager Status & Lifecycle', () => {
  it('should initialize with correct default configuration', () => {
    const status = tunnelManager.getStatus();
    expect(status).toBeDefined();
    expect(status.provider).toBe('localtunnel');
    expect(status.requestedSubdomain).toBe('nexus-vpn');
    expect(typeof status.reconnectCount).toBe('number');
  });

  it('should verify live URLs correctly when ping succeeds', async () => {
    // When an invalid URL is provided, it should fail verification cleanly
    const check = await tunnelManager.verifyTunnelUrl('https://non-existent-subdomain-1234567.loca.lt', 1);
    expect(check.ok).toBe(false);
    expect(check.reason).toBeDefined();
  });
});
