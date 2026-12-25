import crypto from 'node:crypto';
import { getDb } from '../db.js';
import { normalizeAllergens } from '../domain/guardrails.js';
import type { UserProfile } from '../domain/types.js';
import { addToCart, CommerceError } from './cart.js';
import { getDishById, getRestaurantById } from './catalog.js';

export interface GroupOrderView {
  code: string;
  title: string;
  host_name: string;
  host_user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  restaurant_is_open: boolean;
  status: 'OPEN' | 'CHECKED_OUT' | 'CLOSED';
  created_at: string;
  items: {
    id: string;
    participant_name: string;
    dish_id: string;
    dish_name: string;
    unit_price: number;
    quantity: number;
    line_total: number;
    allergens: string[];
    veg_type: string;
  }[];
  total: number;
  participants: string[];
}

export function createGroupOrder(user: UserProfile, restaurantId: string, title?: string): GroupOrderView {
  const rest = getRestaurantById(restaurantId);
  if (!rest) {
    throw new CommerceError(`Restaurant "${restaurantId}" not found.`, 'RESTAURANT_NOT_FOUND', 404);
  }
  if (!rest.is_open) {
    throw new CommerceError(`${rest.name} is closed and cannot host a group order.`, 'RESTAURANT_CLOSED', 422);
  }

  const code = crypto.randomBytes(4).toString('hex').toUpperCase();
  const db = getDb();
  db.prepare(
    `INSERT INTO group_orders (code, host_user_id, host_name, restaurant_id, restaurant_name, title, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'OPEN', ?)`
  ).run(
    code,
    user.id,
    user.name,
    rest.id,
    rest.name,
    title?.trim() || `${user.name.split(' ')[0]}'s Group Order`,
    new Date().toISOString()
  );

  return getGroupOrder(code)!;
}

export function getGroupOrder(code: string): GroupOrderView | null {
  const db = getDb();
  const g = db
    .prepare('SELECT * FROM group_orders WHERE UPPER(code) = UPPER(?)')
    .get(code.trim()) as unknown as
    | {
        code: string;
        host_user_id: string;
        host_name: string;
        restaurant_id: string;
        restaurant_name: string;
        title: string;
        status: 'OPEN' | 'CHECKED_OUT' | 'CLOSED';
        created_at: string;
      }
    | undefined;

  if (!g) return null;
  const rest = getRestaurantById(g.restaurant_id);
  const itemRows = db
    .prepare('SELECT * FROM group_order_items WHERE group_code = ? ORDER BY created_at ASC')
    .all(g.code) as unknown as {
    id: string;
    participant_name: string;
    dish_id: string;
    dish_name: string;
    unit_price: number;
    quantity: number;
    allergens_json: string;
    veg_type: string;
  }[];

  const items = itemRows.map((i) => ({
    id: i.id,
    participant_name: i.participant_name,
    dish_id: i.dish_id,
    dish_name: i.dish_name,
    unit_price: i.unit_price,
    quantity: i.quantity,
    line_total: i.unit_price * i.quantity,
    allergens: normalizeAllergens(JSON.parse(i.allergens_json)),
    veg_type: i.veg_type,
  }));

  return {
    code: g.code,
    title: g.title,
    host_name: g.host_name,
    host_user_id: g.host_user_id,
    restaurant_id: g.restaurant_id,
    restaurant_name: g.restaurant_name,
    restaurant_is_open: rest?.is_open ?? false,
    status: g.status,
    created_at: g.created_at,
    items,
    total: items.reduce((s, i) => s + i.line_total, 0),
    participants: Array.from(new Set(items.map((i) => i.participant_name))),
  };
}

export function addGroupOrderItem(
  code: string,
  participantName: string,
  dishId: string,
  quantity = 1
): GroupOrderView {
  const group = getGroupOrder(code);
  if (!group) throw new CommerceError('Group order not found.', 'NOT_FOUND', 404);
  if (group.status !== 'OPEN') throw new CommerceError('This group order is no longer open.', 'GROUP_CLOSED', 409);

  const dish = getDishById(dishId);
  if (!dish || dish.restaurant_id !== group.restaurant_id) {
    throw new CommerceError(
      `Dish must belong to ${group.restaurant_name} (${group.restaurant_id}).`,
      'DISH_MISMATCH',
      400
    );
  }
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20) {
    throw new CommerceError('Quantity must be between 1 and 20.', 'INVALID_QUANTITY', 400);
  }

  const db = getDb();
  db.prepare(
    `INSERT INTO group_order_items (id, group_code, participant_name, dish_id, dish_name, unit_price, quantity, allergens_json, veg_type, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    `gi_${crypto.randomBytes(6).toString('hex')}`,
    group.code,
    participantName.trim().slice(0, 40) || 'Guest',
    dish.id,
    dish.name,
    dish.price,
    quantity,
    JSON.stringify(dish.allergens),
    dish.veg_type,
    new Date().toISOString()
  );

  return getGroupOrder(group.code)!;
}

export function importGroupOrderIntoHostCart(user: UserProfile, code: string) {
  const group = getGroupOrder(code);
  if (!group) throw new CommerceError('Group order not found.', 'NOT_FOUND', 404);
  if (group.host_user_id !== user.id) {
    throw new CommerceError('Only the host can import a group order into their cart.', 'FORBIDDEN', 403);
  }
  if (group.items.length === 0) {
    throw new CommerceError('Group order has no items yet.', 'EMPTY_GROUP', 400);
  }

  const skipped: { dish_name: string; participant_name: string; reason: string }[] = [];
  let added = 0;

  for (const item of group.items) {
    try {
      addToCart(user, item.dish_id, item.quantity, { replace_cart: added === 0 });
      added += 1;
    } catch (err) {
      skipped.push({
        dish_name: item.dish_name,
        participant_name: item.participant_name,
        reason: err instanceof Error ? err.message : 'Blocked by guardrail',
      });
    }
  }

  const db = getDb();
  if (added > 0) {
    db.prepare(`UPDATE group_orders SET status = 'CHECKED_OUT' WHERE code = ?`).run(group.code);
  }

  return { group: getGroupOrder(group.code)!, added_count: added, skipped };
}
