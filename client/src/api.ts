import type {
  Cart,
  CityInfo,
  DishSummary,
  GroupOrder,
  Order,
  OrderPreview,
  RestaurantCard,
  SuggestionsResponse,
  ToolTraceEntry,
  UserProfile,
} from './types';

const TOKEN_KEY = 'twiggy_token';

export function getStoredToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    // ignore storage errors
  }
}

async function apiFetch<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getStoredToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init.headers as Record<string, string> | undefined),
  };
  if (token) headers.Authorization = `Bearer ${token}`;

  const res = await fetch(path, { ...init, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  getCities: () => apiFetch<{ cities: CityInfo[] }>('/api/cities'),
  signup: (payload: {
    name: string;
    email: string;
    password: string;
    city: string;
    diet: string;
    allergens: string[];
    default_budget: number;
    address?: string;
  }) => apiFetch<{ token: string; user: UserProfile }>('/api/auth/signup', { method: 'POST', body: JSON.stringify(payload) }),
  login: (email: string, password: string) =>
    apiFetch<{ token: string; user: UserProfile }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    }),
  logout: () => apiFetch<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  me: () => apiFetch<{ user: UserProfile; cities: CityInfo[] }>('/api/auth/me'),
  updateProfile: (payload: Partial<UserProfile>) =>
    apiFetch<{ user: UserProfile }>('/api/profile', { method: 'PATCH', body: JSON.stringify(payload) }),

  searchRestaurants: (params: Record<string, string | number | boolean | undefined>) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '' && v !== false) qs.set(k, String(v));
    }
    return apiFetch<{ restaurants: RestaurantCard[]; total_matches: number; city_used: string }>(
      `/api/restaurants?${qs.toString()}`
    );
  },
  getMenu: (restaurantId: string, params: Record<string, string | number | boolean | undefined> = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== '' && v !== false) qs.set(k, String(v));
    }
    return apiFetch<{ restaurant: RestaurantCard; items: DishSummary[]; total_items: number; safe_items_count: number }>(
      `/api/restaurants/${restaurantId}/menu?${qs.toString()}`
    );
  },

  getCart: () => apiFetch<{ cart: Cart }>('/api/cart'),
  addToCart: (dish_id: string, quantity = 1, replace_cart = false) =>
    apiFetch<{ cart: Cart }>('/api/cart/items', {
      method: 'POST',
      body: JSON.stringify({ dish_id, quantity, replace_cart }),
    }),
  setCartQty: (dishId: string, quantity: number) =>
    apiFetch<{ cart: Cart }>(`/api/cart/items/${dishId}`, {
      method: 'PATCH',
      body: JSON.stringify({ quantity }),
    }),
  removeCartItem: (dishId: string) =>
    apiFetch<{ cart: Cart }>(`/api/cart/items/${dishId}`, { method: 'DELETE' }),
  clearCart: () => apiFetch<{ cart: Cart }>('/api/cart', { method: 'DELETE' }),

  previewOrder: () => apiFetch<{ preview: OrderPreview }>('/api/orders/preview', { method: 'POST' }),
  placeOrder: (confirmation_id: string, high_value_confirmed = false) =>
    apiFetch<{ order: Order }>('/api/orders', {
      method: 'POST',
      body: JSON.stringify({ confirmation_id, high_value_confirmed }),
    }),
  listOrders: () => apiFetch<{ orders: Order[] }>('/api/orders'),
  cancelOrder: (orderId: string, reason?: string) =>
    apiFetch<{ order: Order }>(`/api/orders/${orderId}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  simulateOrderStep: (orderId: string) =>
    apiFetch<{ order: Order }>(`/api/orders/${orderId}/simulate-step`, { method: 'POST' }),

  getSuggestions: () => apiFetch<SuggestionsResponse>('/api/suggestions'),
  getConversations: () =>
    apiFetch<{
      conversations: { id: string; title: string; updated_at: string }[];
      agent_info: { provider: string; model: string };
    }>('/api/conversations'),

  createGroup: (restaurant_id: string, title?: string) =>
    apiFetch<{ group: GroupOrder }>('/api/groups', {
      method: 'POST',
      body: JSON.stringify({ restaurant_id, title }),
    }),
  getGroup: (code: string) =>
    apiFetch<{ group: GroupOrder; restaurant: { id: string; name: string; city: string; cuisine: string; is_open: boolean }; menu: DishSummary[] }>(
      `/api/groups/${code}`
    ),
  addGroupItem: (code: string, participant_name: string, dish_id: string, quantity = 1) =>
    apiFetch<{ group: GroupOrder }>(`/api/groups/${code}/items`, {
      method: 'POST',
      body: JSON.stringify({ participant_name, dish_id, quantity }),
    }),
  importGroup: (code: string) =>
    apiFetch<{ group: GroupOrder; added_count: number; skipped: { dish_name: string; participant_name: string; reason: string }[] }>(
      `/api/groups/${code}/import`,
      { method: 'POST' }
    ),

  async streamChat(
    message: string,
    conversationId: string | undefined,
    handlers: {
      onTool: (entry: ToolTraceEntry) => void;
      onToken: (delta: string) => void;
      onDone: (payload: {
        conversation_id: string;
        reply: string;
        tool_trace: ToolTraceEntry[];
        preview: OrderPreview | null;
        order: Order | null;
        pending_confirmation: any;
        provider: string;
        model: string;
        latency_ms: number;
      }) => void;
      onError: (err: string) => void;
    }
  ): Promise<void> {
    const token = getStoredToken();
    const res = await fetch('/api/chat', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ message, conversation_id: conversationId, stream: true }),
    });

    if (!res.ok || !res.body) {
      const text = await res.text().catch(() => 'Stream failed');
      handlers.onError(text);
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const frames = buffer.split('\n\n');
      buffer = frames.pop() ?? '';

      for (const frame of frames) {
        const lines = frame.split('\n');
        let event = 'message';
        let dataLine = '';
        for (const line of lines) {
          if (line.startsWith('event:')) event = line.slice(6).trim();
          else if (line.startsWith('data:')) dataLine += line.slice(5).trim();
        }
        if (!dataLine) continue;
        try {
          const parsed = JSON.parse(dataLine);
          if (event === 'tool') handlers.onTool(parsed);
          else if (event === 'token') handlers.onToken(parsed.delta ?? '');
          else if (event === 'done') handlers.onDone(parsed);
          else if (event === 'error') handlers.onError(parsed.error ?? 'Error');
        } catch {
          // ignore malformed SSE chunk
        }
      }
    }
  },
};
