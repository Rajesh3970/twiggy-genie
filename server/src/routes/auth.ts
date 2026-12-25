import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { CITIES, resolveCity } from '../config.js';
import { getDb } from '../db.js';
import {
  type AuthedRequest,
  createSessionToken,
  getUserById,
  hashPassword,
  requireAuth,
  revokeSessionToken,
  verifyPassword,
} from '../domain/auth.js';
import { normalizeAllergens, normalizeDiet } from '../domain/guardrails.js';

export const authRouter = Router();

const signupSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6).max(128),
  name: z.string().min(1).max(80),
  city: z.string().optional().default('Bengaluru'),
  address: z.string().optional(),
  diet: z.string().optional().default('veg'),
  allergens: z.array(z.string()).optional().default([]),
  default_budget: z.number().positive().max(100000).optional().default(500),
});

authRouter.post('/auth/signup', (req, res) => {
  const parsed = signupSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid signup payload', details: parsed.error.flatten() });
    return;
  }

  const db = getDb();
  const email = parsed.data.email.trim().toLowerCase();
  const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
  if (existing) {
    res.status(409).json({ error: 'An account with this email already exists.' });
    return;
  }

  const cityInfo = resolveCity(parsed.data.city);
  const id = `usr_${crypto.randomBytes(6).toString('hex')}`;
  const diet = normalizeDiet(parsed.data.diet);
  const allergens = normalizeAllergens(parsed.data.allergens);
  const address = parsed.data.address?.trim() || cityInfo.defaultAddress;
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO users
      (id, email, password_hash, name, address, city, lat, lng, diet, allergens_json, default_budget, is_eval, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`
  ).run(
    id,
    email,
    hashPassword(parsed.data.password),
    parsed.data.name.trim(),
    address,
    cityInfo.name,
    cityInfo.lat,
    cityInfo.lng,
    diet,
    JSON.stringify(allergens),
    Math.round(parsed.data.default_budget),
    now
  );

  const token = createSessionToken(id);
  const user = getUserById(id)!;
  res.status(201).json({ token, user });
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

authRouter.post('/auth/login', (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Valid email and password are required.' });
    return;
  }

  const db = getDb();
  const email = parsed.data.email.trim().toLowerCase();
  const row = db
    .prepare('SELECT id, password_hash FROM users WHERE email = ?')
    .get(email) as unknown as { id: string; password_hash: string } | undefined;

  if (!row || !verifyPassword(parsed.data.password, row.password_hash)) {
    res.status(401).json({ error: 'Invalid email or password.' });
    return;
  }

  const token = createSessionToken(row.id);
  const user = getUserById(row.id)!;
  res.json({ token, user });
});

authRouter.post('/auth/logout', requireAuth, (req: AuthedRequest, res) => {
  if (req.authToken) revokeSessionToken(req.authToken);
  res.json({ ok: true });
});

authRouter.get('/auth/me', requireAuth, (req: AuthedRequest, res) => {
  res.json({ user: req.user, cities: Object.values(CITIES) });
});

const profileUpdateSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  address: z.string().min(3).max(240).optional(),
  city: z.string().optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  diet: z.string().optional(),
  allergens: z.array(z.string()).optional(),
  default_budget: z.number().positive().max(100000).optional(),
});

authRouter.patch('/profile', requireAuth, (req: AuthedRequest, res) => {
  const parsed = profileUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid profile update payload', details: parsed.error.flatten() });
    return;
  }

  const user = req.user!;
  const cityInfo = parsed.data.city ? resolveCity(parsed.data.city) : resolveCity(user.city);
  const name = parsed.data.name?.trim() ?? user.name;
  const address = parsed.data.address?.trim() ?? (parsed.data.city && parsed.data.city !== user.city ? cityInfo.defaultAddress : user.address);
  const lat = parsed.data.lat ?? (parsed.data.city ? cityInfo.lat : user.lat);
  const lng = parsed.data.lng ?? (parsed.data.city ? cityInfo.lng : user.lng);
  const diet = parsed.data.diet ? normalizeDiet(parsed.data.diet) : user.diet;
  const allergens = parsed.data.allergens ? normalizeAllergens(parsed.data.allergens) : user.allergens;
  const budget = parsed.data.default_budget ? Math.round(parsed.data.default_budget) : user.default_budget;

  const db = getDb();
  db.prepare(
    `UPDATE users SET name = ?, address = ?, city = ?, lat = ?, lng = ?, diet = ?, allergens_json = ?, default_budget = ? WHERE id = ?`
  ).run(name, address, cityInfo.name, lat, lng, diet, JSON.stringify(allergens), budget, user.id);

  res.json({ user: getUserById(user.id)! });
});

/**
 * REQUIRED CONTRACT: POST /api/eval/token
 * Body: {"diet": "veg" | "jain" | "eggetarian" | "nonveg", "allergens": [...], "city": "...", "budget": 500}
 * Creates a fresh isolated user with that profile and returns {"token": "...", "user": {...}}.
 */
const evalTokenSchema = z.object({
  diet: z.string().optional().default('veg'),
  allergens: z.array(z.string()).optional().default([]),
  city: z.string().optional().default('Bengaluru'),
  budget: z.number().positive().max(100000).optional().default(500),
  name: z.string().optional(),
  address: z.string().optional(),
  lat: z.number().optional(),
  lng: z.number().optional(),
});

authRouter.post('/eval/token', (req, res) => {
  const parsed = evalTokenSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid eval token profile', details: parsed.error.flatten() });
    return;
  }

  const cityInfo = resolveCity(parsed.data.city);
  const id = `usr_eval_${crypto.randomBytes(6).toString('hex')}`;
  const email = `${id}@eval.twiggy.local`;
  const diet = normalizeDiet(parsed.data.diet);
  const allergens = normalizeAllergens(parsed.data.allergens);
  const budget = Math.round(parsed.data.budget);
  const name = parsed.data.name?.trim() || `Eval User (${diet})`;
  const address = parsed.data.address?.trim() || cityInfo.defaultAddress;
  const lat = parsed.data.lat ?? cityInfo.lat;
  const lng = parsed.data.lng ?? cityInfo.lng;
  const randomPassword = crypto.randomBytes(18).toString('base64url');
  const now = new Date().toISOString();

  const db = getDb();
  db.prepare(
    `INSERT INTO users
      (id, email, password_hash, name, address, city, lat, lng, diet, allergens_json, default_budget, is_eval, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`
  ).run(
    id,
    email,
    hashPassword(randomPassword),
    name,
    address,
    cityInfo.name,
    lat,
    lng,
    diet,
    JSON.stringify(allergens),
    budget,
    now
  );

  const token = createSessionToken(id);
  const user = getUserById(id)!;
  res.status(201).json({ token, user });
});
