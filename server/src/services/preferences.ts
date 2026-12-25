import { getDb } from '../db.js';
import type { OrderItem, UserProfile } from '../domain/types.js';
import { getRestaurantById } from './catalog.js';

export interface UsualOrderSuggestion {
  restaurant_id: string;
  restaurant_name: string;
  is_open: boolean;
  dish_id: string;
  dish_name: string;
  unit_price: number;
  order_count: number;
  last_ordered_at: string;
}

export function getUsualSuggestions(user: UserProfile, limit = 3): UsualOrderSuggestion[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT restaurant_id, restaurant_name, items_json, created_at
       FROM orders
       WHERE user_id = ? AND status != 'CANCELLED'
       ORDER BY created_at DESC
       LIMIT 30`
    )
    .all(user.id) as unknown as {
    restaurant_id: string;
    restaurant_name: string;
    items_json: string;
    created_at: string;
  }[];

  const stats = new Map<string, UsualOrderSuggestion>();
  for (const row of rows) {
    let items: OrderItem[] = [];
    try {
      items = JSON.parse(row.items_json);
    } catch {
      continue;
    }
    const rest = getRestaurantById(row.restaurant_id);
    for (const item of items) {
      const key = `${row.restaurant_id}:${item.dish_id}`;
      const existing = stats.get(key);
      if (existing) {
        existing.order_count += 1;
      } else {
        stats.set(key, {
          restaurant_id: row.restaurant_id,
          restaurant_name: row.restaurant_name,
          is_open: rest?.is_open ?? false,
          dish_id: item.dish_id,
          dish_name: item.name,
          unit_price: item.unit_price,
          order_count: 1,
          last_ordered_at: row.created_at,
        });
      }
    }
  }

  return Array.from(stats.values())
    .sort((a, b) => b.order_count - a.order_count || Date.parse(b.last_ordered_at) - Date.parse(a.last_ordered_at))
    .slice(0, limit);
}
