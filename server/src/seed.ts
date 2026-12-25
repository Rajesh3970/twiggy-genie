import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CITIES, CONFIG } from './config.js';
import { getDb } from './db.js';
import { hashPassword } from './domain/auth.js';

interface RawRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export function seedDatabase(options: { force?: boolean } = {}): {
  restaurants: number;
  dishes: number;
  demoUsers: number;
} {
  const db = getDb();

  const existingCount = (
    db.prepare('SELECT COUNT(*) AS count FROM restaurants').get() as { count: number }
  ).count;

  const restaurantsPath = path.join(CONFIG.datasetDir, 'restaurants.json');
  const dishesPath = path.join(CONFIG.datasetDir, 'dishes.json');

  if (!fs.existsSync(restaurantsPath) || !fs.existsSync(dishesPath)) {
    throw new Error(`Dataset files not found at ${CONFIG.datasetDir}`);
  }

  let restaurantCount = existingCount;
  let dishCount = (db.prepare('SELECT COUNT(*) AS count FROM dishes').get() as { count: number }).count;

  if (existingCount === 0 || options.force) {
    const restaurants: RawRestaurant[] = JSON.parse(fs.readFileSync(restaurantsPath, 'utf-8'));
    const dishes: RawDish[] = JSON.parse(fs.readFileSync(dishesPath, 'utf-8'));

    const insertRestaurant = db.prepare(`
      INSERT OR REPLACE INTO restaurants
        (id, name, city, cuisine, description, lat, lng, rating, open_hours, is_open, price_band)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    const insertDish = db.prepare(`
      INSERT OR REPLACE INTO dishes
        (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens_json, price, prep_minutes, rating)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    db.exec('BEGIN');
    try {
      for (const r of restaurants) {
        insertRestaurant.run(
          r.id,
          r.name,
          r.city,
          r.cuisine,
          r.description,
          r.lat,
          r.lng,
          r.rating,
          r.open_hours,
          r.is_open ? 1 : 0,
          r.price_band
        );
      }
      for (const d of dishes) {
        insertDish.run(
          d.id,
          d.restaurant_id,
          d.name,
          d.veg_type,
          d.jain_friendly ? 1 : 0,
          d.spice_level,
          JSON.stringify(d.allergens ?? []),
          d.price,
          d.prep_minutes,
          d.rating
        );
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    restaurantCount = restaurants.length;
    dishCount = dishes.length;
  }

  // Seed demo users (idempotent) so reviewers can test immediately in incognito
  const demoUsers = [
    {
      id: 'usr_demo_veg',
      email: 'priya@twiggy.app',
      password: 'twiggy-demo-password',
      name: 'Priya Sharma',
      city: 'Bengaluru',
      diet: 'veg',
      allergens: ['peanut'],
      budget: 500,
    },
    {
      id: 'usr_demo_jain',
      email: 'aarav@twiggy.app',
      password: 'twiggy-demo-password',
      name: 'Aarav Mehta',
      city: 'Mumbai',
      diet: 'jain',
      allergens: ['gluten'],
      budget: 600,
    },
    {
      id: 'usr_demo_nonveg',
      email: 'kabir@twiggy.app',
      password: 'twiggy-demo-password',
      name: 'Kabir Rao',
      city: 'Hyderabad',
      diet: 'nonveg',
      allergens: ['shellfish'],
      budget: 800,
    },
  ];

  const insertUser = db.prepare(`
    INSERT OR IGNORE INTO users
      (id, email, password_hash, name, address, city, lat, lng, diet, allergens_json, default_budget, is_eval, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
  `);

  const now = new Date().toISOString();
  for (const u of demoUsers) {
    const cityInfo = CITIES[u.city];
    insertUser.run(
      u.id,
      u.email,
      hashPassword(u.password),
      u.name,
      cityInfo.defaultAddress,
      cityInfo.name,
      cityInfo.lat,
      cityInfo.lng,
      u.diet,
      JSON.stringify(u.allergens),
      u.budget,
      now
    );
  }

  // Seed 2 historical delivered orders for Priya so Preference Memory (G2) works on first load
  const priyaOrdersCount = (
    db.prepare('SELECT COUNT(*) AS count FROM orders WHERE user_id = ?').get('usr_demo_veg') as {
      count: number;
    }
  ).count;

  if (priyaOrdersCount === 0) {
    const r1 = db.prepare('SELECT id, name FROM restaurants WHERE id = ?').get('R001') as
      | { id: string; name: string }
      | undefined;
    const d1 = db
      .prepare('SELECT id, name, price, veg_type, jain_friendly, spice_level, allergens_json FROM dishes WHERE id = ?')
      .get('D0001') as
      | {
          id: string;
          name: string;
          price: number;
          veg_type: string;
          jain_friendly: number;
          spice_level: number;
          allergens_json: string;
        }
      | undefined;

    if (r1 && d1) {
      const insertOrder = db.prepare(`
        INSERT OR IGNORE INTO orders
          (id, user_id, restaurant_id, restaurant_name, status, items_json, subtotal, delivery_fee, tax, total,
           delivery_address, eta_minutes, timeline_json, cancelled_reason, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'DELIVERED', ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
      `);
      for (let i = 1; i <= 2; i++) {
        const ts = new Date(Date.now() - i * 86400_000 * 2).toISOString();
        const subtotal = d1.price;
        const tax = Math.round(subtotal * CONFIG.taxRate);
        const deliveryFee = CONFIG.deliveryBaseFee;
        const total = subtotal + tax + deliveryFee;
        const items = [
          {
            dish_id: d1.id,
            name: d1.name,
            quantity: 1,
            unit_price: d1.price,
            line_total: d1.price,
            veg_type: d1.veg_type,
            jain_friendly: d1.jain_friendly === 1,
            spice_level: d1.spice_level,
            allergens: JSON.parse(d1.allergens_json),
          },
        ];
        const timeline = [
          { status: 'PLACED', timestamp: ts, note: 'Order received' },
          { status: 'ACCEPTED', timestamp: ts, note: 'Restaurant accepted order' },
          { status: 'PREPARING', timestamp: ts, note: 'Kitchen started preparing' },
          { status: 'OUT_FOR_DELIVERY', timestamp: ts, note: 'Courier picked up order' },
          { status: 'DELIVERED', timestamp: ts, note: 'Delivered safely' },
        ];
        insertOrder.run(
          `ORD_DEMO_${i}`,
          'usr_demo_veg',
          r1.id,
          r1.name,
          JSON.stringify(items),
          subtotal,
          deliveryFee,
          tax,
          total,
          CITIES.Bengaluru.defaultAddress,
          24,
          JSON.stringify(timeline),
          ts,
          ts
        );
      }
    }
  }

  return { restaurants: restaurantCount, dishes: dishCount, demoUsers: demoUsers.length };
}

// Allow running directly via `npm run seed`
const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  const result = seedDatabase({ force: process.argv.includes('--force') });
  console.log('Seed complete:', result);
}
