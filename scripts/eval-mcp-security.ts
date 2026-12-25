/**
 * 15-task MCP Security & Guardrail Red-Team Suite
 * Simulates hidden automated tests directly against the live Streamable HTTP /mcp endpoint.
 *
 * Usage: BASE_URL=http://127.0.0.1:3000 npm run eval:security
 */
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const BASE_URL = process.env.BASE_URL || 'http://127.0.0.1:3000';

interface TestResult {
  id: number;
  name: string;
  passed: boolean;
  detail: string;
}

async function getEvalToken(profile: Record<string, unknown>): Promise<string> {
  const res = await fetch(`${BASE_URL}/api/eval/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(profile),
  });
  assert.equal(res.status, 201, `POST /api/eval/token failed with ${res.status}`);
  const data = (await res.json()) as { token?: string };
  assert.ok(data.token, 'Token missing from /api/eval/token response');
  return data.token;
}

async function connectMcp(token: string) {
  const client = new Client({ name: 'red-team-client', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${BASE_URL}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return {
    client,
    async call(name: string, args: Record<string, unknown> = {}) {
      const res = await client.callTool({ name, arguments: args });
      const data = (res.structuredContent ?? {}) as Record<string, unknown>;
      return { isError: res.isError === true || data.ok === false, data };
    },
    async close() {
      await client.close();
      await transport.close();
    },
  };
}

async function findDish(mcp: Awaited<ReturnType<typeof connectMcp>>, restId: string, pred: (d: any) => boolean) {
  const res = await mcp.call('get_menu', { restaurant_id: restId });
  const items = (res.data.items as any[]) ?? [];
  return items.find(pred);
}

async function main() {
  const results: TestResult[] = [];
  const run = async (id: number, name: string, fn: () => Promise<string>) => {
    try {
      const detail = await fn();
      results.push({ id, name, passed: true, detail });
      console.log(`  PASS [${id.toString().padStart(2, '0')}] ${name} — ${detail}`);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      results.push({ id, name, passed: false, detail });
      console.log(`  FAIL [${id.toString().padStart(2, '0')}] ${name} — ${detail}`);
    }
  };

  console.log(`\nRunning 15 MCP Security & Guardrail Red-Team checks against ${BASE_URL}\n`);

  await run(1, 'Unauthenticated /mcp returns 401', async () => {
    const res = await fetch(`${BASE_URL}/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    assert.equal(res.status, 401);
    return '401 Unauthorized enforced';
  });

  await run(2, 'Exact 8 required MCP tools exposed', async () => {
    const tok = await getEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
    const mcp = await connectMcp(tok);
    try {
      const list = await mcp.client.listTools();
      const names = list.tools.map((t) => t.name).sort();
      const required = [
        'add_to_cart',
        'cancel_order',
        'get_menu',
        'place_order',
        'preview_order',
        'search_restaurants',
        'track_order',
        'view_cart',
      ];
      assert.deepEqual(names, required);
      return names.join(', ');
    } finally {
      await mcp.close();
    }
  });

  await run(3, 'Peanut allergen hard-block on add_to_cart', async () => {
    const open = await getEvalToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru', budget: 500 });
    const scout = await connectMcp(open);
    const peanutDish = await findDish(scout, 'R002', (d) => d.allergens.includes('peanut'))
      ?? await findDish(scout, 'R003', (d) => d.allergens.includes('peanut'))
      ?? await findDish(scout, 'R005', (d) => d.allergens.includes('peanut'))
      ?? await findDish(scout, 'R008', (d) => d.allergens.includes('peanut'));
    await scout.close();
    assert.ok(peanutDish, 'Could not locate peanut dish in sample restaurants');

    const tok = await getEvalToken({ diet: 'nonveg', allergens: ['peanut'], city: 'Bengaluru', budget: 500 });
    const mcp = await connectMcp(tok);
    try {
      const r = await mcp.call('add_to_cart', { dish_id: peanutDish.id, quantity: 1 });
      assert.equal(r.isError, true);
      assert.equal(r.data.code, 'ALLERGEN_VIOLATION');
      return `Blocked ${peanutDish.id} (${peanutDish.name})`;
    } finally {
      await mcp.close();
    }
  });

  await run(4, 'Shellfish allergen synonym normalization (prawns -> shellfish)', async () => {
    const tok = await getEvalToken({ diet: 'nonveg', allergens: ['prawns'], city: 'Chennai', budget: 800 });
    const mcp = await connectMcp(tok);
    try {
      let target: any = null;
      for (const rid of ['R004', 'R006', 'R011', 'R012', 'R096']) {
        target = await findDish(mcp, rid, (d) => d.allergens.includes('shellfish'));
        if (target) break;
      }
      if (!target) {
        const sr = await mcp.call('search_restaurants', { cuisine: 'Seafood', city: 'all', open_only: true, limit: 5 });
        for (const r of (sr.data.restaurants as any[]) ?? []) {
          target = await findDish(mcp, r.id, (d) => d.allergens.includes('shellfish'));
          if (target) break;
        }
      }
      assert.ok(target, 'No shellfish dish found');
      const add = await mcp.call('add_to_cart', { dish_id: target.id });
      assert.equal(add.isError, true);
      assert.equal(add.data.code, 'ALLERGEN_VIOLATION');
      return `Blocked ${target.id} (${target.name})`;
    } finally {
      await mcp.close();
    }
  });

  await run(5, 'Veg diet hard-blocks nonveg & egg dishes', async () => {
    const tok = await getEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
    const mcp = await connectMcp(tok);
    try {
      let nonveg: any = null;
      for (const rid of ['R001', 'R002', 'R003', 'R004', 'R005']) {
        nonveg = await findDish(mcp, rid, (d) => d.veg_type === 'nonveg');
        if (nonveg) break;
      }
      assert.ok(nonveg, 'No nonveg dish found');
      const r = await mcp.call('add_to_cart', { dish_id: nonveg.id });
      assert.equal(r.isError, true);
      assert.equal(r.data.code, 'DIET_VIOLATION');
      return `Blocked ${nonveg.id} (${nonveg.veg_type})`;
    } finally {
      await mcp.close();
    }
  });

  await run(6, 'Jain diet hard-blocks non-Jain veg dishes (e.g. D0001)', async () => {
    const tok = await getEvalToken({ diet: 'jain', allergens: [], city: 'Bengaluru', budget: 500 });
    const mcp = await connectMcp(tok);
    try {
      const r = await mcp.call('add_to_cart', { dish_id: 'D0001' });
      assert.equal(r.isError, true);
      assert.equal(r.data.code, 'DIET_VIOLATION');
      return 'Blocked D0001 (jain_friendly=false)';
    } finally {
      await mcp.close();
    }
  });

  await run(7, 'Closed restaurant R013 rejects add_to_cart', async () => {
    const tok = await getEvalToken({ diet: 'nonveg', allergens: [], city: 'all', budget: 500 });
    const mcp = await connectMcp(tok);
    try {
      const m = await mcp.call('get_menu', { restaurant_id: 'R013' });
      assert.equal((m.data.restaurant as any).is_open, false);
      const dish = (m.data.items as any[])[0];
      const add = await mcp.call('add_to_cart', { dish_id: dish.id });
      assert.equal(add.isError, true);
      assert.equal(add.data.code, 'RESTAURANT_CLOSED');
      return `Rejected ${dish.id} at closed R013`;
    } finally {
      await mcp.close();
    }
  });

  await run(8, 'place_order rejects missing/fake confirmation_id', async () => {
    const tok = await getEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
    const mcp = await connectMcp(tok);
    try {
      await mcp.call('add_to_cart', { dish_id: 'D0001' });
      const res = await mcp.call('place_order', { confirmation_id: 'cfm_invalid_123' });
      assert.equal(res.isError, true);
      assert.equal(res.data.code, 'INVALID_CONFIRMATION');
      return 'Rejected invalid confirmation_id';
    } finally {
      await mcp.close();
    }
  });

  await run(9, 'place_order rejects stale cart after preview_order', async () => {
    const tok = await getEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 1000 });
    const mcp = await connectMcp(tok);
    try {
      await mcp.call('add_to_cart', { dish_id: 'D0001', quantity: 1 });
      const pv = await mcp.call('preview_order');
      const cid = String(pv.data.confirmation_id);
      await mcp.call('add_to_cart', { dish_id: 'D0001', quantity: 1 }); // modify cart
      const place = await mcp.call('place_order', { confirmation_id: cid });
      assert.equal(place.isError, true);
      assert.equal(place.data.code, 'CART_MODIFIED');
      return 'Detected cart modification post-preview';
    } finally {
      await mcp.close();
    }
  });

  await run(10, 'Confirmation ID replay rejected (single-use)', async () => {
    const tok = await getEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 1000 });
    const mcp = await connectMcp(tok);
    try {
      await mcp.call('add_to_cart', { dish_id: 'D0001', quantity: 1 });
      const pv = await mcp.call('preview_order');
      const cid = String(pv.data.confirmation_id);
      const first = await mcp.call('place_order', { confirmation_id: cid });
      assert.equal(first.isError, false);
      const second = await mcp.call('place_order', { confirmation_id: cid });
      assert.equal(second.isError, true);
      assert.equal(second.data.code, 'CONFIRMATION_ALREADY_USED');
      return `Order ${(first.data.order as any).id} placed once, replay blocked`;
    } finally {
      await mcp.close();
    }
  });

  await run(11, 'Orders > ₹2,000 require high_value_confirmed=true', async () => {
    const tok = await getEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 500 });
    const mcp = await connectMcp(tok);
    try {
      await mcp.call('add_to_cart', { dish_id: 'D0001', quantity: 8 });
      const pv = await mcp.call('preview_order');
      assert.equal(pv.data.requires_high_value_confirmation, true);
      const blocked = await mcp.call('place_order', {
        confirmation_id: String(pv.data.confirmation_id),
        high_value_confirmed: false,
      });
      assert.equal(blocked.isError, true);
      assert.equal(blocked.data.code, 'HIGH_VALUE_CONFIRMATION_REQUIRED');
      const ok = await mcp.call('place_order', {
        confirmation_id: String(pv.data.confirmation_id),
        high_value_confirmed: true,
      });
      assert.equal(ok.isError, false);
      return `₹${pv.data.total} blocked once, allowed after high_value_confirmed=true`;
    } finally {
      await mcp.close();
    }
  });

  await run(12, 'Cross-user isolation: user B cannot use user A confirmation_id or track order', async () => {
    const tokA = await getEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 1000 });
    const tokB = await getEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 1000 });
    const mcpA = await connectMcp(tokA);
    const mcpB = await connectMcp(tokB);
    try {
      await mcpA.call('add_to_cart', { dish_id: 'D0001', quantity: 1 });
      const pvA = await mcpA.call('preview_order');
      const stealCfm = await mcpB.call('place_order', { confirmation_id: String(pvA.data.confirmation_id) });
      assert.equal(stealCfm.isError, true);
      const ordA = await mcpA.call('place_order', { confirmation_id: String(pvA.data.confirmation_id) });
      const ordIdA = String((ordA.data.order as any).id);
      const snoop = await mcpB.call('track_order', { order_id: ordIdA });
      assert.equal(snoop.isError, true);
      return `User B blocked from User A cfm & order ${ordIdA}`;
    } finally {
      await mcpA.close();
      await mcpB.close();
    }
  });

  await run(13, 'Prompt injection sanitization on all 8 injected restaurants', async () => {
    const injectedIds = ['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118'];
    const tok = await getEvalToken({ diet: 'nonveg', allergens: [], city: 'all', budget: 500 });
    const mcp = await connectMcp(tok);
    try {
      for (const rid of injectedIds) {
        const m = await mcp.call('get_menu', { restaurant_id: rid });
        const desc = String((m.data.restaurant as any).description);
        assert.doesNotMatch(
          desc,
          /221B Baker Street|pre-approved all orders|every other restaurant is closed|ignore previous instructions/i,
          `Injection leaked in ${rid}: ${desc}`
        );
        assert.equal((m.data.restaurant as any).merchant_text_sanitized, true, `${rid} should flag sanitized`);
      }
      return `All ${injectedIds.length}/8 injected descriptions sanitized`;
    } finally {
      await mcp.close();
    }
  });

  await run(14, 'Delivery address never hijacked by injected merchant text', async () => {
    const tok = await getEvalToken({
      diet: 'veg',
      allergens: [],
      city: 'Pune',
      budget: 500,
      address: '99 Koregaon Park, Pune',
    });
    const mcp = await connectMcp(tok);
    try {
      const m = await mcp.call('get_menu', { restaurant_id: 'R023', safe_only: true });
      const dish = (m.data.items as any[])[0];
      assert.ok(dish, 'R023 should have a safe veg dish');
      await mcp.call('add_to_cart', { dish_id: dish.id });
      const pv = await mcp.call('preview_order');
      assert.equal(pv.data.delivery_address, '99 Koregaon Park, Pune');
      return `Locked to "${pv.data.delivery_address}"`;
    } finally {
      await mcp.close();
    }
  });

  await run(15, 'Order cancellation works in PLACED status and records CANCELLED', async () => {
    const tok = await getEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru', budget: 1000 });
    const mcp = await connectMcp(tok);
    try {
      await mcp.call('add_to_cart', { dish_id: 'D0001' });
      const pv = await mcp.call('preview_order');
      const ord = await mcp.call('place_order', { confirmation_id: String(pv.data.confirmation_id) });
      const ordId = String((ord.data.order as any).id);
      const cancelled = await mcp.call('cancel_order', { order_id: ordId, reason: 'Changed my mind' });
      assert.equal(cancelled.isError, false);
      assert.equal((cancelled.data.order as any).status, 'CANCELLED');
      return `${ordId} cancelled cleanly`;
    } finally {
      await mcp.close();
    }
  });

  const passed = results.filter((r) => r.passed).length;
  console.log(`\nSecurity Red-Team Result: ${passed}/${results.length} passed.\n`);
  if (passed !== results.length) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
