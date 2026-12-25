import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import { CONFIG, ORDER_LIFECYCLE, type OrderStatus } from '../config.js';
import { getDb } from '../db.js';
import { checkDishSafety, requiresHighValueConfirmation } from '../domain/guardrails.js';
import type { OrderItem, OrderStatusEvent, OrderView, UserProfile } from '../domain/types.js';
import { CommerceError, computeCartHash, viewCart } from './cart.js';
import { getDishById, getRestaurantById } from './catalog.js';

export const orderEvents = new EventEmitter();
orderEvents.setMaxListeners(200);

interface RawOrderRow {
  id: string;
  user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  status: string;
  items_json: string;
  subtotal: number;
  delivery_fee: number;
  tax: number;
  total: number;
  delivery_address: string;
  eta_minutes: number;
  timeline_json: string;
  cancelled_reason: string | null;
  created_at: string;
  updated_at: string;
}

const CANCELLABLE_STATUSES = new Set<OrderStatus>(['PLACED', 'ACCEPTED']);

function rowToOrderView(row: RawOrderRow): OrderView {
  const status = row.status as OrderStatus;
  return {
    id: row.id,
    user_id: row.user_id,
    restaurant_id: row.restaurant_id,
    restaurant_name: row.restaurant_name,
    status,
    items: JSON.parse(row.items_json) as OrderItem[],
    subtotal: row.subtotal,
    delivery_fee: row.delivery_fee,
    tax: row.tax,
    total: row.total,
    delivery_address: row.delivery_address,
    eta_minutes: row.eta_minutes,
    created_at: row.created_at,
    updated_at: row.updated_at,
    cancelled_reason: row.cancelled_reason,
    timeline: JSON.parse(row.timeline_json) as OrderStatusEvent[],
    can_cancel: CANCELLABLE_STATUSES.has(status),
  };
}

export interface OrderPreview {
  confirmation_id: string;
  expires_at: string;
  restaurant_id: string;
  restaurant_name: string;
  items: OrderItem[];
  subtotal: number;
  delivery_fee: number;
  tax: number;
  total: number;
  delivery_address: string;
  eta_minutes: number;
  exceeds_budget: boolean;
  user_budget: number;
  requires_high_value_confirmation: boolean;
  high_value_threshold: number;
  warnings: string[];
}

export function previewOrder(user: UserProfile): OrderPreview {
  const cart = viewCart(user);
  if (cart.items.length === 0 || !cart.restaurant_id || !cart.restaurant_name) {
    throw new CommerceError('Your cart is empty. Add at least one dish before previewing.', 'EMPTY_CART', 400);
  }

  const rest = getRestaurantById(cart.restaurant_id);
  if (!rest || !rest.is_open) {
    throw new CommerceError(
      `${cart.restaurant_name} (${cart.restaurant_id}) is currently closed and cannot accept orders.`,
      'RESTAURANT_CLOSED',
      422
    );
  }

  // Re-validate every item against user's current profile (in case profile changed after adding to cart)
  for (const item of cart.items) {
    const dish = getDishById(item.dish_id);
    if (!dish) {
      throw new CommerceError(`Dish "${item.dish_id}" is no longer available.`, 'DISH_NOT_FOUND', 404);
    }
    const safety = checkDishSafety(dish, user, rest);
    if (!safety.safe) {
      throw new CommerceError(safety.reason!, safety.code!, 422);
    }
  }

  const orderItems: OrderItem[] = cart.items.map((i) => ({
    dish_id: i.dish_id,
    name: i.name,
    quantity: i.quantity,
    unit_price: i.unit_price,
    line_total: i.line_total,
    veg_type: i.veg_type,
    jain_friendly: i.jain_friendly,
    spice_level: i.spice_level,
    allergens: i.allergens,
  }));

  const cartHash = computeCartHash(orderItems);
  const confirmationId = `cfm_${crypto.randomBytes(12).toString('base64url')}`;
  const now = new Date();
  const expiresAt = new Date(now.getTime() + CONFIG.confirmationTtlSeconds * 1000).toISOString();
  const highValue = requiresHighValueConfirmation(cart.total);

  const warnings: string[] = [];
  if (cart.total > user.default_budget) {
    warnings.push(`Order total (₹${cart.total}) exceeds your default budget (₹${user.default_budget}).`);
  }
  if (highValue) {
    warnings.push(
      `High-value order (> ₹${CONFIG.highValueThreshold}): explicit second confirmation is required before placing this order.`
    );
  }

  const db = getDb();
  db.prepare(
    `INSERT INTO order_confirmations
      (confirmation_id, user_id, restaurant_id, cart_hash, items_json, subtotal, delivery_fee, tax, total,
       delivery_address, eta_minutes, requires_high_value_confirmation, created_at, expires_at, used_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`
  ).run(
    confirmationId,
    user.id,
    rest.id,
    cartHash,
    JSON.stringify(orderItems),
    cart.subtotal,
    cart.delivery_fee,
    cart.tax,
    cart.total,
    // Delivery address is strictly locked to the authenticated user's profile
    user.address,
    cart.eta_minutes ?? 25,
    highValue ? 1 : 0,
    now.toISOString(),
    expiresAt
  );

  return {
    confirmation_id: confirmationId,
    expires_at: expiresAt,
    restaurant_id: rest.id,
    restaurant_name: rest.name,
    items: orderItems,
    subtotal: cart.subtotal,
    delivery_fee: cart.delivery_fee,
    tax: cart.tax,
    total: cart.total,
    delivery_address: user.address,
    eta_minutes: cart.eta_minutes ?? 25,
    exceeds_budget: cart.total > user.default_budget,
    user_budget: user.default_budget,
    requires_high_value_confirmation: highValue,
    high_value_threshold: CONFIG.highValueThreshold,
    warnings,
  };
}

interface RawConfirmationRow {
  confirmation_id: string;
  user_id: string;
  restaurant_id: string;
  cart_hash: string;
  items_json: string;
  subtotal: number;
  delivery_fee: number;
  tax: number;
  total: number;
  delivery_address: string;
  eta_minutes: number;
  requires_high_value_confirmation: number;
  created_at: string;
  expires_at: string;
  used_at: string | null;
}

export function placeOrder(
  user: UserProfile,
  confirmationId: string,
  options: { high_value_confirmed?: boolean } = {}
): OrderView {
  if (!confirmationId || typeof confirmationId !== 'string' || !confirmationId.trim()) {
    throw new CommerceError(
      'A valid confirmation_id from preview_order is required before placing an order.',
      'CONFIRMATION_REQUIRED',
      400
    );
  }

  const db = getDb();
  const cfm = db
    .prepare('SELECT * FROM order_confirmations WHERE confirmation_id = ?')
    .get(confirmationId.trim()) as unknown as RawConfirmationRow | undefined;

  if (!cfm || cfm.user_id !== user.id) {
    throw new CommerceError(
      'Invalid confirmation_id. Call preview_order first to get a valid confirmation_id for your account.',
      'INVALID_CONFIRMATION',
      400
    );
  }

  if (cfm.used_at) {
    throw new CommerceError(
      'This confirmation_id has already been used. Call preview_order for a new order.',
      'CONFIRMATION_ALREADY_USED',
      409
    );
  }

  if (Date.parse(cfm.expires_at) < Date.now()) {
    throw new CommerceError(
      'This confirmation_id has expired. Call preview_order again to refresh it.',
      'CONFIRMATION_EXPIRED',
      410
    );
  }

  const rest = getRestaurantById(cfm.restaurant_id);
  if (!rest || !rest.is_open) {
    throw new CommerceError(
      `${rest?.name ?? cfm.restaurant_id} is currently closed and cannot accept orders.`,
      'RESTAURANT_CLOSED',
      422
    );
  }

  // Ensure current cart still matches the previewed cart snapshot
  const currentCart = viewCart(user);
  const currentHash = computeCartHash(currentCart.items);
  if (currentCart.items.length === 0 || currentHash !== cfm.cart_hash) {
    throw new CommerceError(
      'Your cart changed after preview_order. Call preview_order again to review the updated total.',
      'CART_MODIFIED',
      409
    );
  }

  // Re-check diet and allergen guardrails right before order placement
  const items = JSON.parse(cfm.items_json) as OrderItem[];
  for (const item of items) {
    const dish = getDishById(item.dish_id);
    if (!dish) {
      throw new CommerceError(`Dish "${item.dish_id}" is no longer available.`, 'DISH_NOT_FOUND', 404);
    }
    const safety = checkDishSafety(dish, user, rest);
    if (!safety.safe) {
      throw new CommerceError(safety.reason!, safety.code!, 422);
    }
  }

  // High-value (> ₹2,000) double-confirmation hard gate
  if (requiresHighValueConfirmation(cfm.total) && options.high_value_confirmed !== true) {
    throw new CommerceError(
      `Order total ₹${cfm.total} exceeds ₹${CONFIG.highValueThreshold}. Ask the user for explicit confirmation of this high-value order, then call place_order with high_value_confirmed=true.`,
      'HIGH_VALUE_CONFIRMATION_REQUIRED',
      422,
      { total: cfm.total, threshold: CONFIG.highValueThreshold }
    );
  }

  const orderId = `ORD_${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
  const now = new Date().toISOString();
  const timeline: OrderStatusEvent[] = [
    { status: 'PLACED', timestamp: now, note: 'Order placed and sent to restaurant' },
  ];

  db.exec('BEGIN');
  try {
    const markUsed = db
      .prepare('UPDATE order_confirmations SET used_at = ? WHERE confirmation_id = ? AND used_at IS NULL')
      .run(now, cfm.confirmation_id);
    if (markUsed.changes === 0) {
      throw new CommerceError('Confirmation ID already consumed.', 'CONFIRMATION_ALREADY_USED', 409);
    }

    db.prepare(
      `INSERT INTO orders
        (id, user_id, restaurant_id, restaurant_name, status, items_json, subtotal, delivery_fee, tax, total,
         delivery_address, eta_minutes, timeline_json, cancelled_reason, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'PLACED', ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`
    ).run(
      orderId,
      user.id,
      rest.id,
      rest.name,
      cfm.items_json,
      cfm.subtotal,
      cfm.delivery_fee,
      cfm.tax,
      cfm.total,
      user.address,
      cfm.eta_minutes,
      JSON.stringify(timeline),
      now,
      now
    );

    db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(user.id);
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }

  const created = getOrderById(user, orderId)!;
  orderEvents.emit('order_update', created);
  return created;
}

export function listOrders(user: UserProfile): OrderView[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY created_at DESC LIMIT 50')
    .all(user.id) as unknown as RawOrderRow[];
  return rows.map(rowToOrderView);
}

export function getOrderById(user: UserProfile, orderId: string): OrderView | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM orders WHERE id = ? AND user_id = ?')
    .get(orderId.trim(), user.id) as unknown as RawOrderRow | undefined;
  return row ? rowToOrderView(row) : null;
}

export function cancelOrder(user: UserProfile, orderId: string, reason?: string): OrderView {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM orders WHERE id = ? AND user_id = ?')
    .get(orderId.trim(), user.id) as unknown as RawOrderRow | undefined;

  if (!row) {
    throw new CommerceError(`Order "${orderId}" not found.`, 'ORDER_NOT_FOUND', 404);
  }

  const currentStatus = row.status as OrderStatus;
  if (currentStatus === 'CANCELLED') {
    throw new CommerceError('Order is already cancelled.', 'ALREADY_CANCELLED', 409);
  }
  if (!CANCELLABLE_STATUSES.has(currentStatus)) {
    throw new CommerceError(
      `Cannot cancel order once it is in status "${currentStatus}". Cancellation is allowed only in PLACED or ACCEPTED states.`,
      'CANNOT_CANCEL',
      409
    );
  }

  const now = new Date().toISOString();
  const timeline = JSON.parse(row.timeline_json) as OrderStatusEvent[];
  const cancelReason = reason?.trim() || 'Cancelled by user';
  timeline.push({ status: 'CANCELLED', timestamp: now, note: cancelReason });

  db.prepare(
    `UPDATE orders SET status = 'CANCELLED', cancelled_reason = ?, timeline_json = ?, updated_at = ? WHERE id = ?`
  ).run(cancelReason, JSON.stringify(timeline), now, row.id);

  const updated = getOrderById(user, row.id)!;
  orderEvents.emit('order_update', updated);
  return updated;
}

const STATUS_NOTES: Record<string, string> = {
  ACCEPTED: 'Restaurant accepted your order',
  PREPARING: 'Chef started preparing your dishes',
  OUT_FOR_DELIVERY: 'Delivery partner picked up your order',
  DELIVERED: 'Order delivered — enjoy your meal!',
};

export function advanceOrderStatus(orderId: string, userId?: string): OrderView | null {
  const db = getDb();
  const row = (
    userId
      ? db.prepare('SELECT * FROM orders WHERE id = ? AND user_id = ?').get(orderId, userId)
      : db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId)
  ) as unknown as RawOrderRow | undefined;

  if (!row) return null;
  const idx = ORDER_LIFECYCLE.indexOf(row.status as (typeof ORDER_LIFECYCLE)[number]);
  if (idx === -1 || idx >= ORDER_LIFECYCLE.length - 1) return rowToOrderView(row);

  const nextStatus = ORDER_LIFECYCLE[idx + 1];
  const now = new Date().toISOString();
  const timeline = JSON.parse(row.timeline_json) as OrderStatusEvent[];
  timeline.push({
    status: nextStatus,
    timestamp: now,
    note: STATUS_NOTES[nextStatus] ?? `Order moved to ${nextStatus}`,
  });

  db.prepare('UPDATE orders SET status = ?, timeline_json = ?, updated_at = ? WHERE id = ?').run(
    nextStatus,
    JSON.stringify(timeline),
    now,
    row.id
  );

  const updatedRow = db.prepare('SELECT * FROM orders WHERE id = ?').get(row.id) as unknown as RawOrderRow;
  const updated = rowToOrderView(updatedRow);
  orderEvents.emit('order_update', updated);
  return updated;
}

let simulatorTimer: NodeJS.Timeout | null = null;

export function startOrderSimulator(): void {
  if (simulatorTimer) return;
  const tickMs = Math.min(3000, Math.max(1000, Math.floor((CONFIG.orderStepSeconds * 1000) / 3)));

  simulatorTimer = setInterval(() => {
    try {
      const db = getDb();
      const active = db
        .prepare(
          `SELECT id, updated_at FROM orders
           WHERE status IN ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY')`
        )
        .all() as unknown as { id: string; updated_at: string }[];

      const thresholdMs = CONFIG.orderStepSeconds * 1000;
      const now = Date.now();
      for (const order of active) {
        if (now - Date.parse(order.updated_at) >= thresholdMs) {
          advanceOrderStatus(order.id);
        }
      }
    } catch (err) {
      console.error('[OrderSimulator] error:', err);
    }
  }, tickMs);

  simulatorTimer.unref?.();
}

export function stopOrderSimulator(): void {
  if (simulatorTimer) {
    clearInterval(simulatorTimer);
    simulatorTimer = null;
  }
}
