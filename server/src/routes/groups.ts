import { Router, type Response } from 'express';
import { z } from 'zod';
import { type AuthedRequest, requireAuth } from '../domain/auth.js';
import { CommerceError } from '../services/cart.js';
import { getDb } from '../db.js';
import {
  addGroupOrderItem,
  createGroupOrder,
  getGroupOrder,
  importGroupOrderIntoHostCart,
} from '../services/groups.js';
import { getRestaurantById, rowToDish } from '../services/catalog.js';

export const groupsRouter = Router();

function handleError(res: Response, err: unknown): void {
  if (err instanceof CommerceError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  console.error('[Groups API]', err);
  res.status(500).json({ error: 'Internal server error' });
}

groupsRouter.post('/groups', requireAuth, (req: AuthedRequest, res) => {
  const parsed = z
    .object({
      restaurant_id: z.string().min(1),
      title: z.string().max(80).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'restaurant_id is required' });
    return;
  }
  try {
    const group = createGroupOrder(req.user!, parsed.data.restaurant_id, parsed.data.title);
    res.status(201).json({ group });
  } catch (err) {
    handleError(res, err);
  }
});

// Public read so friends can open a shared link without signing up
groupsRouter.get('/groups/:code', (req, res) => {
  const group = getGroupOrder(String(req.params.code));
  if (!group) {
    res.status(404).json({ error: 'Group order not found' });
    return;
  }
  const rest = getRestaurantById(group.restaurant_id);
  const db = getDb();
  const dishes = (
    db.prepare('SELECT * FROM dishes WHERE restaurant_id = ? ORDER BY rating DESC').all(group.restaurant_id) as any[]
  ).map(rowToDish);

  res.json({
    group,
    restaurant: rest
      ? { id: rest.id, name: rest.name, city: rest.city, cuisine: rest.cuisine, is_open: rest.is_open }
      : null,
    menu: dishes,
  });
});

// Public item add via shared group link
groupsRouter.post('/groups/:code/items', (req, res) => {
  const parsed = z
    .object({
      participant_name: z.string().min(1).max(40),
      dish_id: z.string().min(1),
      quantity: z.number().int().min(1).max(20).optional().default(1),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'participant_name and dish_id are required' });
    return;
  }
  try {
    const group = addGroupOrderItem(
      String(req.params.code),
      parsed.data.participant_name,
      parsed.data.dish_id,
      parsed.data.quantity
    );
    res.status(201).json({ group });
  } catch (err) {
    handleError(res, err);
  }
});

// Host imports all safe group items into their Twiggy cart for guarded checkout
groupsRouter.post('/groups/:code/import', requireAuth, (req: AuthedRequest, res) => {
  try {
    const result = importGroupOrderIntoHostCart(req.user!, String(req.params.code));
    res.json(result);
  } catch (err) {
    handleError(res, err);
  }
});
