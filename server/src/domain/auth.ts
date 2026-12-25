import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { CONFIG } from '../config.js';
import { getDb } from '../db.js';
import { normalizeAllergens } from './guardrails.js';
import type { Diet, UserProfile } from './types.js';

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt:${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(':');
  if (parts.length !== 3 || parts[0] !== 'scrypt') return false;
  const [, salt, hex] = parts;
  const expected = Buffer.from(hex, 'hex');
  const actual = crypto.scryptSync(password, salt, expected.length);
  return crypto.timingSafeEqual(actual, expected);
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function createSessionToken(userId: string): string {
  const raw = `twg_${crypto.randomBytes(24).toString('base64url')}`;
  const tokenHash = hashToken(raw);
  const expiresAt = new Date(Date.now() + CONFIG.sessionTtlDays * 24 * 60 * 60 * 1000).toISOString();
  const db = getDb();
  db.prepare(
    'INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'
  ).run(tokenHash, userId, new Date().toISOString(), expiresAt);
  return raw;
}

export function revokeSessionToken(token: string): void {
  const db = getDb();
  db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
}

interface RawUserRow {
  id: string;
  email: string;
  name: string;
  address: string;
  city: string;
  lat: number;
  lng: number;
  diet: string;
  allergens_json: string;
  default_budget: number;
  is_eval: number;
  created_at: string;
}

export function rowToUserProfile(row: RawUserRow): UserProfile {
  let allergens: string[] = [];
  try {
    allergens = normalizeAllergens(JSON.parse(row.allergens_json));
  } catch {
    allergens = [];
  }
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    address: row.address,
    city: row.city,
    lat: row.lat,
    lng: row.lng,
    diet: row.diet as Diet,
    allergens,
    default_budget: row.default_budget,
    is_eval: row.is_eval === 1,
    created_at: row.created_at,
  };
}

export function getUserById(userId: string): UserProfile | null {
  const db = getDb();
  const row = db
    .prepare(
      'SELECT id, email, name, address, city, lat, lng, diet, allergens_json, default_budget, is_eval, created_at FROM users WHERE id = ?'
    )
    .get(userId) as unknown as RawUserRow | undefined;
  return row ? rowToUserProfile(row) : null;
}

export function getUserByToken(rawToken: string): UserProfile | null {
  if (!rawToken || !rawToken.trim()) return null;
  const db = getDb();
  const tokenHash = hashToken(rawToken.trim());
  const row = db
    .prepare(
      `SELECT u.id, u.email, u.name, u.address, u.city, u.lat, u.lng, u.diet,
              u.allergens_json, u.default_budget, u.is_eval, u.created_at, s.expires_at
       FROM sessions s
       JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = ?`
    )
    .get(tokenHash) as unknown as (RawUserRow & { expires_at: string }) | undefined;

  if (!row) return null;
  if (Date.parse(row.expires_at) < Date.now()) {
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(tokenHash);
    return null;
  }
  return rowToUserProfile(row);
}

export function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (header && header.toLowerCase().startsWith('bearer ')) {
    const token = header.slice(7).trim();
    if (token) return token;
  }
  // Allow token query param ONLY for SSE EventSource endpoints which cannot set headers in browsers
  if (req.path === '/orders/stream' || req.originalUrl.includes('/api/orders/stream')) {
    const q = req.query.token;
    if (typeof q === 'string' && q.trim()) return q.trim();
  }
  return null;
}

export interface AuthedRequest extends Request {
  user?: UserProfile;
  authToken?: string;
}

export function requireAuth(req: AuthedRequest, res: Response, next: NextFunction): void {
  const token = extractBearerToken(req);
  if (!token) {
    res.status(401).json({
      error: 'Authentication required. Provide Authorization: Bearer <token>.',
      code: 'AUTH_REQUIRED',
    });
    return;
  }
  const user = getUserByToken(token);
  if (!user) {
    res.status(401).json({
      error: 'Invalid or expired bearer token.',
      code: 'INVALID_TOKEN',
    });
    return;
  }
  req.user = user;
  req.authToken = token;
  next();
}
