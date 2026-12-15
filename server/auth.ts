import crypto from 'crypto';
import dns from 'dns/promises';
import net from 'net';
import type { Request, Response, NextFunction } from 'express';
import { getDb } from './db.ts';

const TOKEN_TTL_SECONDS = 60 * 60 * 24 * 7;
const EPHEMERAL_SECRET = crypto.randomBytes(32).toString('hex');

function getSessionSecret(): string {
  return process.env.SESSION_SECRET || EPHEMERAL_SECRET;
}

export interface AuthUser {
  id: number;
  username: string;
  full_name: string;
  role: 'admin' | 'operator' | 'viewer';
  is_active: number;
}

export interface AuthenticatedRequest extends Request {
  user?: AuthUser;
}

export function createToken(userId: number, username: string, role: string): string {
  const payload = {
    uid: userId,
    usr: username,
    role,
    exp: Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS,
  };
  const b64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSessionSecret())
    .update(b64)
    .digest('hex');
  return `${b64}.${sig}`;
}

export function decodeToken(
  token: string
): { uid: number; usr: string; role: string; exp: number } | null {
  try {
    const dotIdx = token.indexOf('.');
    if (dotIdx <= 0) return null;
    const b64 = token.slice(0, dotIdx);
    const sig = token.slice(dotIdx + 1);
    const expected = crypto
      .createHmac('sha256', getSessionSecret())
      .update(b64)
      .digest('hex');
    const sigBuf = Buffer.from(sig, 'hex');
    const expBuf = Buffer.from(expected, 'hex');
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    const payload = JSON.parse(Buffer.from(b64, 'base64url').toString('utf8'));
    if (Number(payload.exp || 0) < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

function extractBearerToken(req: Request): string | null {
  const auth = req.headers.authorization || '';
  if (auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }
  return null;
}

export function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({ detail: 'Authentication required' });
    return;
  }
  const payload = decodeToken(token);
  if (!payload) {
    res.status(401).json({ detail: 'Invalid or expired session' });
    return;
  }
  const user = getDb()
    .prepare('SELECT id, username, full_name, role, is_active FROM users WHERE id = ?')
    .get(payload.uid) as AuthUser | undefined;

  if (!user || !user.is_active) {
    res.status(401).json({ detail: 'Account disabled or not found' });
    return;
  }
  req.user = user;
  next();
}

export function requireOperator(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  requireAuth(req, res, () => {
    if (!req.user || (req.user.role !== 'admin' && req.user.role !== 'operator')) {
      res.status(403).json({ detail: 'Operator or Admin permission required' });
      return;
    }
    next();
  });
}

export function requireAdmin(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  requireAuth(req, res, () => {
    if (!req.user || req.user.role !== 'admin') {
      res.status(403).json({ detail: 'Admin permission required' });
      return;
    }
    next();
  });
}

function isPrivateIp(ip: string): boolean {
  const normalized = ip.replace(/^::ffff:/, '').toLowerCase();
  if (
    normalized === '::1' ||
    normalized === '::' ||
    normalized.startsWith('fc') ||
    normalized.startsWith('fd') ||
    normalized.startsWith('fe80:')
  ) {
    return true;
  }
  const parts = normalized.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
    return net.isIP(normalized) !== 4;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

export async function validateSafeExternalUrl(rawUrl: string): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid API URL format');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only http/https endpoints are permitted');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new Error('Internal or loopback API hosts are not permitted');
  }
  if (net.isIP(host)) {
    if (isPrivateIp(host)) {
      throw new Error('Private IP ranges are not permitted');
    }
    return parsed;
  }
  try {
    const records = await dns.lookup(host, { all: true });
    for (const rec of records) {
      if (isPrivateIp(rec.address)) {
        throw new Error('API host resolved to a restricted private IP address');
      }
    }
  } catch (err) {
    if (err instanceof Error && err.message.includes('restricted')) throw err;
    throw new Error('Could not resolve external API hostname');
  }
  return parsed;
}
