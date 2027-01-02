import crypto from 'crypto';
import type { NextFunction, Request, Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { verifyTelegramSessionToken } from './telegram.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ADMIN_EMAILS = new Set(['bazachecker@gmail.com']);

interface FirebaseConfigSubset {
  projectId: string;
}

function loadProjectId(): string {
  try {
    const configPath = path.resolve(__dirname, '../../firebase-applet-config.json');
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw) as FirebaseConfigSubset;
    return parsed.projectId || '';
  } catch {
    return '';
  }
}

const FIREBASE_PROJECT_ID = loadProjectId();

export interface VerifiedUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  isAdmin: boolean;
  provider?: 'firebase' | 'telegram';
  displayName?: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: VerifiedUser;
    }
  }
}

interface JwkCache {
  keys: Record<string, crypto.KeyObject>;
  expiresAt: number;
}

let jwkCache: JwkCache | null = null;

async function getFirebasePublicKey(kid: string): Promise<crypto.KeyObject | null> {
  const now = Date.now();
  if (!jwkCache || now >= jwkCache.expiresAt) {
    const res = await fetch(
      'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com'
    );
    if (!res.ok) {
      throw new Error(`Unable to fetch Firebase public keys (HTTP ${res.status})`);
    }
    const cacheControl = res.headers.get('cache-control') || '';
    const maxAgeMatch = cacheControl.match(/max-age=(\d+)/i);
    const maxAgeMs = maxAgeMatch ? Math.max(60, Number(maxAgeMatch[1])) * 1000 : 3600 * 1000;

    const data = (await res.json()) as { keys?: Array<Record<string, any>> };
    const keyMap: Record<string, crypto.KeyObject> = {};
    for (const jwk of data.keys || []) {
      if (jwk.kid) {
        keyMap[jwk.kid] = crypto.createPublicKey({ key: jwk as any, format: 'jwk' });
      }
    }
    jwkCache = { keys: keyMap, expiresAt: now + maxAgeMs };
  }

  return jwkCache.keys[kid] || null;
}

function base64UrlDecode(str: string): Buffer {
  const pad = 4 - (str.length % 4);
  const normalized = str.replace(/-/g, '+').replace(/_/g, '/') + (pad < 4 ? '='.repeat(pad) : '');
  return Buffer.from(normalized, 'base64');
}

export async function verifyFirebaseIdToken(token: string): Promise<VerifiedUser> {
  if (!FIREBASE_PROJECT_ID) {
    throw new Error('Firebase project ID is not configured on the server.');
  }
  const parts = token.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed bearer token.');
  }
  const [headerB64, payloadB64, sigB64] = parts;
  const header = JSON.parse(base64UrlDecode(headerB64).toString('utf8')) as { alg?: string; kid?: string };
  if (header.alg !== 'RS256' || !header.kid) {
    throw new Error('Unsupported token algorithm or missing key id.');
  }

  const publicKey = await getFirebasePublicKey(header.kid);
  if (!publicKey) {
    throw new Error('Token signing key not recognized.');
  }

  const verifier = crypto.createVerify('RSA-SHA256');
  verifier.update(`${headerB64}.${payloadB64}`);
  verifier.end();

  const isValidSig = verifier.verify(publicKey, base64UrlDecode(sigB64));
  if (!isValidSig) {
    throw new Error('Token signature verification failed.');
  }

  const payload = JSON.parse(base64UrlDecode(payloadB64).toString('utf8')) as {
    iss?: string;
    aud?: string;
    sub?: string;
    exp?: number;
    iat?: number;
    email?: string;
    email_verified?: boolean;
  };

  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp <= nowSec) {
    throw new Error('Token has expired.');
  }
  if (!payload.iat || payload.iat > nowSec + 300) {
    throw new Error('Token issued-at timestamp is invalid.');
  }
  if (payload.aud !== FIREBASE_PROJECT_ID) {
    throw new Error('Token audience mismatch.');
  }
  if (payload.iss !== `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`) {
    throw new Error('Token issuer mismatch.');
  }
  if (!payload.sub || payload.sub.length > 128) {
    throw new Error('Token subject is invalid.');
  }

  const email = (payload.email || '').toLowerCase();
  const emailVerified = Boolean(payload.email_verified);
  const isAdmin = emailVerified && ADMIN_EMAILS.has(email);

  return {
    uid: payload.sub,
    email,
    emailVerified,
    isAdmin,
  };
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required. Please sign in.' });
    return;
  }

  const token = authHeader.slice(7).trim();
  if (!token) {
    res.status(401).json({ error: 'Empty bearer token.' });
    return;
  }

  try {
    if (token.startsWith('tg.')) {
      const tg = verifyTelegramSessionToken(token);
      req.user = {
        uid: tg.uid,
        email: tg.username ? `@${tg.username}` : `tg:${tg.tgId}`,
        emailVerified: true,
        isAdmin: false,
        provider: 'telegram',
        displayName: tg.displayName,
      };
    } else {
      const fbUser = await verifyFirebaseIdToken(token);
      req.user = { ...fbUser, provider: 'firebase' };
    }
    next();
  } catch (err: any) {
    res.status(401).json({ error: err.message || 'Invalid authentication token.' });
  }
}

export async function requireAdmin(req: Request, res: Response, next: NextFunction) {
  await requireAuth(req, res, () => {
    if (!req.user?.isAdmin) {
      res.status(403).json({ error: 'Administrator privileges required for this operation.' });
      return;
    }
    next();
  });
}

export interface RateLimiterOptions {
  skip?: (req: Request) => boolean;
  message?: string;
}

// Sliding-window in-memory rate limiter with proxy-safe headers and optional exemptions
export function createRateLimiter(
  maxRequests: number,
  windowMs: number,
  options: RateLimiterOptions = {}
) {
  const buckets = new Map<string, number[]>();

  return (req: Request, res: Response, next: NextFunction) => {
    if (req.method === 'OPTIONS' || options.skip?.(req)) {
      next();
      return;
    }

    const fwd = req.headers['x-forwarded-for'];
    const firstFwd = Array.isArray(fwd) ? fwd[0] : fwd?.split(',')[0];
    const key = (firstFwd || req.ip || 'unknown').trim();
    const now = Date.now();
    const cutoff = now - windowMs;
    const recent = (buckets.get(key) || []).filter((ts) => ts > cutoff);

    if (recent.length >= maxRequests) {
      const oldest = recent[0] || now;
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: options.message || 'Rate limit exceeded. Please retry shortly.',
        retryAfterSeconds: retryAfterSec,
      });
      return;
    }

    recent.push(now);
    buckets.set(key, recent);

    if (buckets.size > 4000) {
      for (const [k, list] of buckets.entries()) {
        const filtered = list.filter((ts) => ts > cutoff);
        if (filtered.length === 0) buckets.delete(k);
        else buckets.set(k, filtered);
      }
    }

    next();
  };
}
