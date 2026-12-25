import { Router, type Response } from 'express';
import { z } from 'zod';
import { CITIES } from '../config.js';
import { type AuthedRequest, requireAuth } from '../domain/auth.js';
import { normalizeDiet } from '../domain/guardrails.js';
import type { OrderView } from '../domain/types.js';
import {
  addToCart,
  clearCart,
  CommerceError,
  removeCartItem,
  setCartItemQuantity,
  viewCart,
} from '../services/cart.js';
import { getContextualSuggestions, getMenu, getRestaurantById, searchRestaurants } from '../services/catalog.js';
import {
  advanceOrderStatus,
  cancelOrder,
  getOrderById,
  listOrders,
  orderEvents,
  placeOrder,
  previewOrder,
} from '../services/orders.js';
import { getUsualSuggestions } from '../services/preferences.js';

export const commerceRouter = Router();

function handleError(res: Response, err: unknown): void {
  if (err instanceof CommerceError) {
    res.status(err.status).json({ error: err.message, code: err.code, details: err.details });
    return;
  }
  console.error('[Commerce API]', err);
  res.status(500).json({ error: 'Internal server error' });
}

commerceRouter.get('/cities', (_req, res) => {
  res.json({ cities: Object.values(CITIES) });
});

commerceRouter.get('/restaurants', requireAuth, (req: AuthedRequest, res) => {
  try {
    const q = req.query;
    const toNum = (v: unknown) => (v !== undefined && v !== '' ? Number(v) : undefined);
    const toBool = (v: unknown) => v === 'true' || v === '1';

    const result = searchRestaurants(req.user!, {
      query: typeof q.q === 'string' ? q.q : typeof q.query === 'string' ? q.query : undefined,
      city: typeof q.city === 'string' ? q.city : undefined,
      cuisine: typeof q.cuisine === 'string' ? q.cuisine : undefined,
      diet: typeof q.diet === 'string' ? normalizeDiet(q.diet) : undefined,
      veg_only: toBool(q.veg_only),
      jain_only: toBool(q.jain_only),
      max_price: toNum(q.max_price),
      min_rating: toNum(q.min_rating),
      max_eta: toNum(q.max_eta),
      min_spice: toNum(q.min_spice),
      max_spice: toNum(q.max_spice),
      open_only: q.open_only === undefined ? false : toBool(q.open_only),
      exclude_allergens:
        typeof q.exclude_allergens === 'string'
          ? q.exclude_allergens.split(',').filter(Boolean)
          : undefined,
      limit: toNum(q.limit) ?? 40,
    });
    res.json(result);
  } catch (err) {
    handleError(res, err);
  }
});

commerceRouter.get('/restaurants/:id', requireAuth, (req: AuthedRequest, res) => {
  const rest = getRestaurantById(String(req.params.id));
  if (!rest) {
    res.status(404).json({ error: 'Restaurant not found' });
    return;
  }
  const menu = getMenu(req.user!, { restaurant_id: rest.id });
  res.json(menu?.restaurant ?? rest);
});

commerceRouter.get('/restaurants/:id/menu', requireAuth, (req: AuthedRequest, res) => {
  try {
    const q = req.query;
    const toNum = (v: unknown) => (v !== undefined && v !== '' ? Number(v) : undefined);
    const toBool = (v: unknown) => v === 'true' || v === '1';

    const menu = getMenu(req.user!, {
      restaurant_id: String(req.params.id),
      query: typeof q.q === 'string' ? q.q : undefined,
      diet: typeof q.diet === 'string' ? normalizeDiet(q.diet) : undefined,
      veg_only: toBool(q.veg_only),
      jain_only: toBool(q.jain_only),
      max_price: toNum(q.max_price),
      min_price: toNum(q.min_price),
      min_spice: toNum(q.min_spice),
      max_spice: toNum(q.max_spice),
      min_rating: toNum(q.min_rating),
      safe_only: toBool(q.safe_only),
      sort: typeof q.sort === 'string' ? (q.sort as any) : undefined,
    });
    if (!menu) {
      res.status(404).json({ error: 'Restaurant not found' });
      return;
    }
    res.json(menu);
  } catch (err) {
    handleError(res, err);
  }
});

// Cart
commerceRouter.get('/cart', requireAuth, (req: AuthedRequest, res) => {
  try {
    res.json({ cart: viewCart(req.user!) });
  } catch (err) {
    handleError(res, err);
  }
});

const addCartSchema = z.object({
  dish_id: z.string().min(1),
  quantity: z.number().int().min(1).max(50).optional().default(1),
  replace_cart: z.boolean().optional().default(false),
});

commerceRouter.post('/cart/items', requireAuth, (req: AuthedRequest, res) => {
  const parsed = addCartSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid cart item payload', details: parsed.error.flatten() });
    return;
  }
  try {
    const cart = addToCart(req.user!, parsed.data.dish_id, parsed.data.quantity, {
      replace_cart: parsed.data.replace_cart,
    });
    res.json({ cart });
  } catch (err) {
    handleError(res, err);
  }
});

commerceRouter.patch('/cart/items/:dishId', requireAuth, (req: AuthedRequest, res) => {
  const qty = Number(req.body?.quantity);
  if (!Number.isInteger(qty) || qty < 0 || qty > 50) {
    res.status(400).json({ error: 'quantity must be an integer between 0 and 50' });
    return;
  }
  try {
    const cart = setCartItemQuantity(req.user!, String(req.params.dishId), qty);
    res.json({ cart });
  } catch (err) {
    handleError(res, err);
  }
});

commerceRouter.delete('/cart/items/:dishId', requireAuth, (req: AuthedRequest, res) => {
  try {
    res.json({ cart: removeCartItem(req.user!, String(req.params.dishId)) });
  } catch (err) {
    handleError(res, err);
  }
});

commerceRouter.delete('/cart', requireAuth, (req: AuthedRequest, res) => {
  try {
    res.json({ cart: clearCart(req.user!) });
  } catch (err) {
    handleError(res, err);
  }
});

// Orders + SSE live tracking (G3)
commerceRouter.get('/orders/stream', requireAuth, (req: AuthedRequest, res) => {
  const userId = req.user!.id;
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, user_id: userId })}\n\n`);

  const onUpdate = (order: OrderView) => {
    if (order.user_id !== userId) return;
    res.write(`event: order_update\ndata: ${JSON.stringify(order)}\n\n`);
  };
  orderEvents.on('order_update', onUpdate);

  const heartbeat = setInterval(() => {
    res.write(': ping\n\n');
  }, 15_000);

  req.on('close', () => {
    clearInterval(heartbeat);
    orderEvents.off('order_update', onUpdate);
  });
});

commerceRouter.get('/orders', requireAuth, (req: AuthedRequest, res) => {
  res.json({ orders: listOrders(req.user!) });
});

commerceRouter.post('/orders/preview', requireAuth, (req: AuthedRequest, res) => {
  try {
    res.json({ preview: previewOrder(req.user!) });
  } catch (err) {
    handleError(res, err);
  }
});

const placeOrderSchema = z.object({
  confirmation_id: z.string().min(1),
  high_value_confirmed: z.boolean().optional().default(false),
});

commerceRouter.post('/orders', requireAuth, (req: AuthedRequest, res) => {
  const parsed = placeOrderSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'confirmation_id is required', details: parsed.error.flatten() });
    return;
  }
  try {
    const order = placeOrder(req.user!, parsed.data.confirmation_id, {
      high_value_confirmed: parsed.data.high_value_confirmed,
    });
    res.status(201).json({ order });
  } catch (err) {
    handleError(res, err);
  }
});

commerceRouter.get('/orders/:id', requireAuth, (req: AuthedRequest, res) => {
  const order = getOrderById(req.user!, String(req.params.id));
  if (!order) {
    res.status(404).json({ error: 'Order not found' });
    return;
  }
  res.json({ order });
});

commerceRouter.post('/orders/:id/cancel', requireAuth, (req: AuthedRequest, res) => {
  try {
    const reason = typeof req.body?.reason === 'string' ? req.body.reason : undefined;
    res.json({ order: cancelOrder(req.user!, String(req.params.id), reason) });
  } catch (err) {
    handleError(res, err);
  }
});

commerceRouter.post('/orders/:id/simulate-step', requireAuth, (req: AuthedRequest, res) => {
  const order = advanceOrderStatus(String(req.params.id), req.user!.id);
  if (!order) {
    res.status(404).json({ error: 'Order not found' });
    return;
  }
  res.json({ order });
});

// G2 Preferences & Bonus Contextual Suggestions
commerceRouter.get('/preferences/usuals', requireAuth, (req: AuthedRequest, res) => {
  res.json({ usuals: getUsualSuggestions(req.user!, 4) });
});

commerceRouter.get('/suggestions', requireAuth, (req: AuthedRequest, res) => {
  res.json({
    ...getContextualSuggestions(req.user!),
    usuals: getUsualSuggestions(req.user!, 3),
  });
});
