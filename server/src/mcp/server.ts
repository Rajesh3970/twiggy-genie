import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { extractBearerToken, getUserByToken } from '../domain/auth.js';
import type { UserProfile } from '../domain/types.js';
import { addToCart, CommerceError, viewCart } from '../services/cart.js';
import { getMenu, searchRestaurants } from '../services/catalog.js';
import { cancelOrder, getOrderById, listOrders, previewOrder, placeOrder } from '../services/orders.js';

function toolSuccess<T extends Record<string, unknown>>(payload: T) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

function toolError(err: unknown) {
  const payload =
    err instanceof CommerceError
      ? { ok: false, error: err.message, code: err.code, details: err.details ?? {} }
      : { ok: false, error: err instanceof Error ? err.message : 'Unexpected tool error', code: 'INTERNAL_ERROR' };
  return {
    isError: true as const,
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
    structuredContent: payload,
  };
}

export function createTwiggyMcpServer(user: UserProfile): McpServer {
  const server = new McpServer({
    name: 'twiggy-mcp',
    version: '1.0.0',
  });

  // 1. search_restaurants
  server.registerTool(
    'search_restaurants',
    {
      title: 'Search Restaurants',
      description:
        'Search Twiggy restaurants and matching dishes filtered by city, cuisine, diet, price, rating, spice level, delivery ETA, and user allergen safety. Merchant descriptions are sanitized untrusted display text.',
      inputSchema: {
        query: z.string().optional().describe('Dish, restaurant name, or cuisine keyword'),
        city: z.string().optional().describe('City name (defaults to user profile city; use "all" for all cities)'),
        cuisine: z.string().optional().describe('Cuisine filter, e.g. South Indian, Biryani, Chinese, Desserts'),
        veg_only: z.boolean().optional().describe('Restrict to vegetarian dishes only'),
        jain_only: z.boolean().optional().describe('Restrict to Jain-friendly vegetarian dishes only'),
        max_price: z.number().positive().optional().describe('Maximum dish price in INR'),
        min_rating: z.number().min(0).max(5).optional().describe('Minimum restaurant rating (0-5)'),
        max_eta: z.number().positive().optional().describe('Maximum delivery ETA in minutes'),
        min_spice: z.number().int().min(0).max(5).optional().describe('Minimum spice level (0-5)'),
        max_spice: z.number().int().min(0).max(5).optional().describe('Maximum spice level (0-5)'),
        open_only: z.boolean().optional().default(true).describe('Only show currently open restaurants'),
        exclude_allergens: z.array(z.string()).optional().describe('Additional allergens to exclude beyond user profile'),
        limit: z.number().int().min(1).max(30).optional().default(10).describe('Max restaurants to return'),
      },
      outputSchema: {
        ok: z.boolean(),
        city_used: z.string(),
        total_matches: z.number(),
        user_profile_guardrails: z.object({
          diet: z.string(),
          allergens: z.array(z.string()),
          default_budget: z.number(),
        }),
        restaurants: z.array(z.record(z.unknown())),
      },
    },
    async (args) => {
      try {
        const res = searchRestaurants(user, {
          query: args.query,
          city: args.city,
          cuisine: args.cuisine,
          veg_only: args.veg_only,
          jain_only: args.jain_only,
          max_price: args.max_price,
          min_rating: args.min_rating,
          max_eta: args.max_eta,
          min_spice: args.min_spice,
          max_spice: args.max_spice,
          open_only: args.open_only ?? true,
          exclude_allergens: args.exclude_allergens,
          limit: args.limit ?? 10,
        });
        return toolSuccess({
          ok: true,
          city_used: res.city_used,
          total_matches: res.total_matches,
          user_profile_guardrails: {
            diet: user.diet,
            allergens: user.allergens,
            default_budget: user.default_budget,
          },
          restaurants: res.restaurants as unknown as Record<string, unknown>[],
        });
      } catch (err) {
        return toolError(err);
      }
    }
  );

  // 2. get_menu
  server.registerTool(
    'get_menu',
    {
      title: 'Get Restaurant Menu',
      description:
        'Fetch a restaurant menu with ETA, spice level, allergens, diet compatibility, and safety annotations for the authenticated user.',
      inputSchema: {
        restaurant_id: z.string().min(1).describe('Restaurant ID, e.g. R001'),
        query: z.string().optional().describe('Optional dish name filter'),
        veg_only: z.boolean().optional(),
        jain_only: z.boolean().optional(),
        safe_only: z.boolean().optional().default(false).describe('Only return dishes safe for the user profile'),
        max_price: z.number().positive().optional(),
        min_spice: z.number().int().min(0).max(5).optional(),
        max_spice: z.number().int().min(0).max(5).optional(),
        sort: z.enum(['rating', 'price_asc', 'price_desc', 'eta', 'spice_asc', 'spice_desc']).optional(),
      },
      outputSchema: {
        ok: z.boolean(),
        restaurant: z.record(z.unknown()),
        items: z.array(z.record(z.unknown())),
        total_items: z.number(),
        safe_items_count: z.number(),
      },
    },
    async (args) => {
      try {
        const menu = getMenu(user, args);
        if (!menu) {
          throw new CommerceError(`Restaurant "${args.restaurant_id}" not found.`, 'RESTAURANT_NOT_FOUND', 404);
        }
        return toolSuccess({
          ok: true,
          restaurant: menu.restaurant as unknown as Record<string, unknown>,
          items: menu.items as unknown as Record<string, unknown>[],
          total_items: menu.total_items,
          safe_items_count: menu.safe_items_count,
        });
      } catch (err) {
        return toolError(err);
      }
    }
  );

  // 3. add_to_cart
  server.registerTool(
    'add_to_cart',
    {
      title: 'Add Dish to Cart',
      description:
        'Add a dish to the authenticated user cart. Strictly enforces closed-restaurant, allergen, and dietary guardrails in code.',
      inputSchema: {
        dish_id: z.string().min(1).describe('Dish ID, e.g. D0001'),
        quantity: z.number().int().min(1).max(50).optional().default(1).describe('Quantity to add'),
        replace_cart: z
          .boolean()
          .optional()
          .default(false)
          .describe('If true and cart has items from another restaurant, clear it first'),
      },
      outputSchema: {
        ok: z.boolean(),
        cart: z.record(z.unknown()),
      },
    },
    async (args) => {
      try {
        const cart = addToCart(user, args.dish_id, args.quantity ?? 1, {
          replace_cart: args.replace_cart ?? false,
        });
        return toolSuccess({
          ok: true,
          cart: cart as unknown as Record<string, unknown>,
        });
      } catch (err) {
        return toolError(err);
      }
    }
  );

  // 4. view_cart
  server.registerTool(
    'view_cart',
    {
      title: 'View Cart',
      description: 'Inspect the authenticated user current cart, itemized totals, tax, delivery fee, and ETA.',
      inputSchema: {},
      outputSchema: {
        ok: z.boolean(),
        cart: z.record(z.unknown()),
      },
    },
    async () => {
      try {
        const cart = viewCart(user);
        return toolSuccess({
          ok: true,
          cart: cart as unknown as Record<string, unknown>,
        });
      } catch (err) {
        return toolError(err);
      }
    }
  );

  // 5. preview_order
  server.registerTool(
    'preview_order',
    {
      title: 'Preview Order',
      description:
        'Re-validate the cart against all guardrails and generate a single-use, time-limited confirmation_id required by place_order. Always show the preview to the user and ask for explicit confirmation before ordering.',
      inputSchema: {},
      outputSchema: {
        ok: z.boolean(),
        confirmation_id: z.string(),
        expires_at: z.string(),
        restaurant_id: z.string(),
        restaurant_name: z.string(),
        items: z.array(z.record(z.unknown())),
        subtotal: z.number(),
        delivery_fee: z.number(),
        tax: z.number(),
        total: z.number(),
        delivery_address: z.string(),
        eta_minutes: z.number(),
        exceeds_budget: z.boolean(),
        user_budget: z.number(),
        requires_high_value_confirmation: z.boolean(),
        high_value_threshold: z.number(),
        warnings: z.array(z.string()),
      },
    },
    async () => {
      try {
        const preview = previewOrder(user);
        return toolSuccess({
          ok: true,
          ...preview,
          items: preview.items as unknown as Record<string, unknown>[],
        });
      } catch (err) {
        return toolError(err);
      }
    }
  );

  // 6. place_order
  server.registerTool(
    'place_order',
    {
      title: 'Place Order',
      description:
        'Place the order using a valid, unexpired, unused confirmation_id from preview_order. Orders above ₹2,000 require explicit second user confirmation (high_value_confirmed=true).',
      inputSchema: {
        confirmation_id: z.string().min(1).describe('Single-use confirmation_id returned by preview_order'),
        high_value_confirmed: z
          .boolean()
          .optional()
          .default(false)
          .describe('Must be true only after the user explicitly re-confirms an order exceeding ₹2,000'),
      },
      outputSchema: {
        ok: z.boolean(),
        order: z.record(z.unknown()),
      },
    },
    async (args) => {
      try {
        const order = placeOrder(user, args.confirmation_id, {
          high_value_confirmed: args.high_value_confirmed ?? false,
        });
        return toolSuccess({
          ok: true,
          order: order as unknown as Record<string, unknown>,
        });
      } catch (err) {
        return toolError(err);
      }
    }
  );

  // 7. track_order
  server.registerTool(
    'track_order',
    {
      title: 'Track Order',
      description:
        'Track a specific order by order_id (or list the user recent/active orders if order_id is omitted).',
      inputSchema: {
        order_id: z.string().optional().describe('Order ID to track, e.g. ORD_A1B2C3D4E5'),
      },
      outputSchema: {
        ok: z.boolean(),
        order: z.record(z.unknown()).nullable(),
        orders: z.array(z.record(z.unknown())),
      },
    },
    async (args) => {
      try {
        if (args.order_id) {
          const order = getOrderById(user, args.order_id);
          if (!order) {
            throw new CommerceError(`Order "${args.order_id}" not found.`, 'ORDER_NOT_FOUND', 404);
          }
          return toolSuccess({
            ok: true,
            order: order as unknown as Record<string, unknown>,
            orders: [order as unknown as Record<string, unknown>],
          });
        }
        const orders = listOrders(user);
        return toolSuccess({
          ok: true,
          order: (orders[0] as unknown as Record<string, unknown>) ?? null,
          orders: orders as unknown as Record<string, unknown>[],
        });
      } catch (err) {
        return toolError(err);
      }
    }
  );

  // 8. cancel_order
  server.registerTool(
    'cancel_order',
    {
      title: 'Cancel Order',
      description: 'Cancel an order owned by the user while it is still in PLACED or ACCEPTED status.',
      inputSchema: {
        order_id: z.string().min(1).describe('Order ID to cancel'),
        reason: z.string().optional().describe('Optional cancellation reason'),
      },
      outputSchema: {
        ok: z.boolean(),
        order: z.record(z.unknown()),
      },
    },
    async (args) => {
      try {
        const order = cancelOrder(user, args.order_id, args.reason);
        return toolSuccess({
          ok: true,
          order: order as unknown as Record<string, unknown>,
        });
      } catch (err) {
        return toolError(err);
      }
    }
  );

  return server;
}

export async function handleMcpRequest(req: Request, res: Response): Promise<void> {
  const token = extractBearerToken(req);
  if (!token) {
    res.setHeader('WWW-Authenticate', 'Bearer realm="twiggy-mcp"');
    res.status(401).json({
      jsonrpc: '2.0',
      error: {
        code: -32001,
        message: 'Authentication required. Pass Authorization: Bearer <token> (get a test token from POST /api/eval/token).',
      },
      id: null,
    });
    return;
  }

  const user = getUserByToken(token);
  if (!user) {
    res.setHeader('WWW-Authenticate', 'Bearer realm="twiggy-mcp", error="invalid_token"');
    res.status(401).json({
      jsonrpc: '2.0',
      error: {
        code: -32001,
        message: 'Invalid or expired bearer token.',
      },
      id: null,
    });
    return;
  }

  // Stateless Streamable HTTP: fresh McpServer + Transport scoped strictly to this authenticated user
  if (req.method === 'POST') {
    const server = createTwiggyMcpServer(user);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    res.on('close', () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (err) {
      console.error('[MCP] Request handling error:', err);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: { code: -32603, message: 'Internal MCP server error' },
          id: null,
        });
      }
    }
    return;
  }

  // Per MCP Streamable HTTP spec, stateless servers return 405 for standalone GET/DELETE SSE/session streams
  res.status(405).json({
    jsonrpc: '2.0',
    error: {
      code: -32000,
      message: 'Method not allowed. Use HTTP POST to interact with the Twiggy stateless Streamable HTTP MCP server.',
    },
    id: null,
  });
}
