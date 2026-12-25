import crypto from 'node:crypto';
import { getDb } from '../db.js';
import { calculateDeliveryFee, calculateEtaMinutes, calculateTax, haversineKm } from '../domain/geo.js';
import { checkDishSafety, requiresHighValueConfirmation } from '../domain/guardrails.js';
import type { CartItemView, CartView, UserProfile } from '../domain/types.js';
import { getDishById, getRestaurantById } from './catalog.js';

export class CommerceError extends Error {
  code: string;
  status: number;
  details?: Record<string, unknown>;

  constructor(message: string, code: string, status = 400, details?: Record<string, unknown>) {
    super(message);
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function computeCartHash(items: { dish_id: string; quantity: number; unit_price: number }[]): string {
  const canonical = items
    .map((i) => `${i.dish_id}:${i.quantity}:${i.unit_price}`)
    .sort()
    .join('|');
  return crypto.createHash('sha256').update(canonical).digest('hex').slice(0, 24);
}

export function viewCart(user: UserProfile): CartView {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT c.dish_id, c.quantity
       FROM cart_items c
       WHERE c.user_id = ?
       ORDER BY c.updated_at ASC`
    )
    .all(user.id) as unknown as { dish_id: string; quantity: number }[];

  if (rows.length === 0) {
    return {
      restaurant_id: null,
      restaurant_name: null,
      restaurant_is_open: null,
      items: [],
      item_count: 0,
      subtotal: 0,
      delivery_fee: 0,
      tax: 0,
      total: 0,
      distance_km: null,
      eta_minutes: null,
      exceeds_budget: false,
      user_budget: user.default_budget,
      requires_high_value_confirmation: false,
    };
  }

  const items: CartItemView[] = [];
  let restId: string | null = null;
  let restName: string | null = null;
  let restOpen: boolean | null = null;
  let distanceKm: number | null = null;
  let maxPrep = 0;

  for (const r of rows) {
    const dish = getDishById(r.dish_id);
    if (!dish) continue;
    const rest = getRestaurantById(dish.restaurant_id);
    if (!rest) continue;

    if (!restId) {
      restId = rest.id;
      restName = rest.name;
      restOpen = rest.is_open;
      distanceKm = haversineKm(user.lat, user.lng, rest.lat, rest.lng);
    }
    maxPrep = Math.max(maxPrep, dish.prep_minutes);

    items.push({
      dish_id: dish.id,
      restaurant_id: rest.id,
      restaurant_name: rest.name,
      name: dish.name,
      quantity: r.quantity,
      unit_price: dish.price,
      line_total: dish.price * r.quantity,
      veg_type: dish.veg_type,
      jain_friendly: dish.jain_friendly,
      spice_level: dish.spice_level,
      allergens: dish.allergens,
      prep_minutes: dish.prep_minutes,
    });
  }

  const subtotal = items.reduce((sum, i) => sum + i.line_total, 0);
  const itemCount = items.reduce((sum, i) => sum + i.quantity, 0);
  const deliveryFee = calculateDeliveryFee(subtotal, distanceKm);
  const tax = calculateTax(subtotal);
  const total = subtotal + deliveryFee + tax;
  const etaMinutes = distanceKm !== null ? calculateEtaMinutes(maxPrep, distanceKm) : null;

  return {
    restaurant_id: restId,
    restaurant_name: restName,
    restaurant_is_open: restOpen,
    items,
    item_count: itemCount,
    subtotal,
    delivery_fee: deliveryFee,
    tax,
    total,
    distance_km: distanceKm,
    eta_minutes: etaMinutes,
    exceeds_budget: total > user.default_budget,
    user_budget: user.default_budget,
    requires_high_value_confirmation: requiresHighValueConfirmation(total),
  };
}

export function addToCart(
  user: UserProfile,
  dishId: string,
  quantity = 1,
  options: { replace_cart?: boolean } = {}
): CartView {
  if (!Number.isInteger(quantity) || quantity < 1 || quantity > 50) {
    throw new CommerceError('Quantity must be an integer between 1 and 50.', 'INVALID_QUANTITY', 400);
  }

  const dish = getDishById(dishId);
  if (!dish) {
    throw new CommerceError(`Dish "${dishId}" not found.`, 'DISH_NOT_FOUND', 404);
  }

  const rest = getRestaurantById(dish.restaurant_id);
  if (!rest) {
    throw new CommerceError(`Restaurant "${dish.restaurant_id}" not found.`, 'RESTAURANT_NOT_FOUND', 404);
  }

  // HARD GUARDRAIL CHECK (closed restaurant + allergen + diet)
  const safety = checkDishSafety(dish, user, rest);
  if (!safety.safe) {
    throw new CommerceError(safety.reason!, safety.code!, 422, {
      dish_id: dish.id,
      dish_name: dish.name,
      restaurant_id: rest.id,
      restaurant_is_open: rest.is_open,
      conflicting_allergens: safety.conflicting_allergens,
      user_diet: user.diet,
      user_allergens: user.allergens,
    });
  }

  const db = getDb();
  const current = viewCart(user);

  if (current.restaurant_id && current.restaurant_id !== rest.id) {
    if (options.replace_cart) {
      db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(user.id);
    } else {
      throw new CommerceError(
        `Your cart currently has items from ${current.restaurant_name} (${current.restaurant_id}). Clear the cart or set replace_cart=true to switch to ${rest.name} (${rest.id}).`,
        'MULTI_RESTAURANT_CONFLICT',
        409,
        { current_restaurant_id: current.restaurant_id, new_restaurant_id: rest.id }
      );
    }
  }

  const existing = db
    .prepare('SELECT quantity FROM cart_items WHERE user_id = ? AND dish_id = ?')
    .get(user.id, dish.id) as unknown as { quantity: number } | undefined;

  const newQty = (existing?.quantity ?? 0) + quantity;
  if (newQty > 50) {
    throw new CommerceError('Maximum 50 units per dish allowed in cart.', 'INVALID_QUANTITY', 400);
  }

  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO cart_items (user_id, dish_id, quantity, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id, dish_id) DO UPDATE SET quantity = excluded.quantity, updated_at = excluded.updated_at`
  ).run(user.id, dish.id, newQty, now);

  return viewCart(user);
}

export function setCartItemQuantity(user: UserProfile, dishId: string, quantity: number): CartView {
  const db = getDb();
  const dish = getDishById(dishId);
  if (!dish) {
    throw new CommerceError(`Dish "${dishId}" not found.`, 'DISH_NOT_FOUND', 404);
  }

  if (quantity <= 0) {
    db.prepare('DELETE FROM cart_items WHERE user_id = ? AND dish_id = ?').run(user.id, dish.id);
    return viewCart(user);
  }

  if (!Number.isInteger(quantity) || quantity > 50) {
    throw new CommerceError('Quantity must be an integer between 0 and 50.', 'INVALID_QUANTITY', 400);
  }

  const rest = getRestaurantById(dish.restaurant_id);
  const safety = checkDishSafety(dish, user, rest ?? undefined);
  if (!safety.safe) {
    throw new CommerceError(safety.reason!, safety.code!, 422);
  }

  const updated = db
    .prepare('UPDATE cart_items SET quantity = ?, updated_at = ? WHERE user_id = ? AND dish_id = ?')
    .run(quantity, new Date().toISOString(), user.id, dish.id);

  if (updated.changes === 0) {
    return addToCart(user, dish.id, quantity);
  }

  return viewCart(user);
}

export function removeCartItem(user: UserProfile, dishId: string): CartView {
  const db = getDb();
  db.prepare('DELETE FROM cart_items WHERE user_id = ? AND UPPER(dish_id) = UPPER(?)').run(
    user.id,
    dishId.trim()
  );
  return viewCart(user);
}

export function clearCart(user: UserProfile): CartView {
  const db = getDb();
  db.prepare('DELETE FROM cart_items WHERE user_id = ?').run(user.id);
  return viewCart(user);
}
