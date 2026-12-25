import { useEffect, useState } from 'react';
import {
  Bot,
  LogOut,
  Package,
  ShieldCheck,
  Store,
  User,
  UtensilsCrossed,
} from 'lucide-react';
import { api, getStoredToken, setStoredToken } from './api';
import { AuthScreen } from './components/AuthScreen';
import { CartPanel } from './components/CartPanel';
import { GenieChat } from './components/GenieChat';
import { GroupOrderView } from './components/GroupOrderView';
import { OrdersPanel } from './components/OrdersPanel';
import { ProfileModal } from './components/ProfileModal';
import { RestaurantBrowser } from './components/RestaurantBrowser';
import type { Cart, Order, UserProfile } from './types';

type Tab = 'genie' | 'restaurants' | 'orders' | 'group';

const EMPTY_CART: Cart = {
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
  user_budget: 500,
  requires_high_value_confirmation: false,
};

export default function App() {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [booting, setBooting] = useState(true);
  const [tab, setTab] = useState<Tab>('genie');
  const [cart, setCart] = useState<Cart>(EMPTY_CART);
  const [orders, setOrders] = useState<Order[]>([]);
  const [liveOrderEvent, setLiveOrderEvent] = useState<Order | null>(null);
  const [showProfile, setShowProfile] = useState(false);
  const [groupCode, setGroupCode] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('group');
  });

  const refreshCart = () => {
    api
      .getCart()
      .then((res) => setCart(res.cart))
      .catch(() => {});
  };

  const refreshOrders = () => {
    api
      .listOrders()
      .then((res) => setOrders(res.orders))
      .catch(() => {});
  };

  useEffect(() => {
    const token = getStoredToken();
    if (!token) {
      setBooting(false);
      return;
    }
    api
      .me()
      .then((res) => {
        setUser(res.user);
        refreshCart();
        refreshOrders();
      })
      .catch(() => setStoredToken(null))
      .finally(() => setBooting(false));
  }, []);

  // G3: Subscribe to real-time SSE order lifecycle updates
  useEffect(() => {
    if (!user) return;
    const token = getStoredToken();
    if (!token) return;
    const es = new EventSource(`/api/orders/stream?token=${encodeURIComponent(token)}`);
    es.addEventListener('order_update', (ev) => {
      try {
        const updated = JSON.parse((ev as MessageEvent).data) as Order;
        setLiveOrderEvent(updated);
        setOrders((prev) => {
          const exists = prev.some((o) => o.id === updated.id);
          return exists ? prev.map((o) => (o.id === updated.id ? updated : o)) : [updated, ...prev];
        });
      } catch {
        // ignore malformed event
      }
    });
    return () => es.close();
  }, [user?.id]);

  const handleLogout = async () => {
    await api.logout().catch(() => {});
    setStoredToken(null);
    setUser(null);
    setCart(EMPTY_CART);
    setOrders([]);
  };

  const handleOrderPlaced = (order: Order) => {
    setOrders((prev) => [order, ...prev.filter((o) => o.id !== order.id)]);
    refreshCart();
  };

  const handleOpenGroup = (code: string) => {
    setGroupCode(code);
    setTab('group');
  };

  if (booting) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#fffbf7] text-sm font-medium text-slate-500">
        Starting Twiggy Genie...
      </div>
    );
  }

  // Friends can join a shared group order link even without logging in
  if (!user && groupCode) {
    return (
      <div className="min-h-screen bg-[#fffbf7] p-4 sm:p-6">
        <GroupOrderView code={groupCode} user={null} onBack={() => setGroupCode(null)} />
      </div>
    );
  }

  if (!user) {
    return (
      <AuthScreen
        onAuth={(u) => {
          setUser(u);
          refreshCart();
          refreshOrders();
        }}
      />
    );
  }

  const activeOrderCount = orders.filter(
    (o) => !['DELIVERED', 'CANCELLED'].includes(o.status)
  ).length;

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-[#fffbf7]">
      {/* Navbar */}
      <header className="flex shrink-0 items-center justify-between border-b border-slate-200/80 bg-white/90 px-4 py-2.5 backdrop-blur sm:px-6">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-orange-500 to-rose-500 text-white shadow-sm">
            <UtensilsCrossed className="h-5 w-5" />
          </div>
          <div>
            <div className="font-display text-base font-extrabold leading-tight tracking-tight text-slate-900">
              twiggy<span className="text-orange-500">.genie</span>
            </div>
            <div className="text-[10px] font-medium text-slate-500">
              {user.city} · MCP-powered
            </div>
          </div>
        </div>

        {/* Navigation tabs */}
        <nav className="flex items-center gap-1 rounded-xl bg-slate-100 p-1">
          <button
            type="button"
            onClick={() => setTab('genie')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              tab === 'genie' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <Bot className="h-3.5 w-3.5" />
            Genie
          </button>
          <button
            type="button"
            onClick={() => setTab('restaurants')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              tab === 'restaurants' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <Store className="h-3.5 w-3.5" />
            Menu
          </button>
          <button
            type="button"
            onClick={() => setTab('orders')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
              tab === 'orders' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            <Package className="h-3.5 w-3.5" />
            Orders
            {activeOrderCount > 0 && (
              <span className="rounded-full bg-orange-500 px-1.5 py-0.2 text-[10px] font-bold text-white">
                {activeOrderCount}
              </span>
            )}
          </button>
        </nav>

        {/* User profile pill */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setShowProfile(true)}
            className="hidden items-center gap-1.5 rounded-full bg-emerald-50 px-3 py-1.5 text-[11px] font-semibold text-emerald-800 ring-1 ring-emerald-200 transition hover:bg-emerald-100 sm:inline-flex"
          >
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
            <span className="capitalize">{user.diet}</span>
            {user.allergens.length > 0 && <span>· No {user.allergens.join('/')}</span>}
          </button>
          <button
            type="button"
            onClick={() => setShowProfile(true)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-200"
          >
            <User className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">{user.name.split(' ')[0]}</span>
          </button>
          <button
            type="button"
            onClick={handleLogout}
            title="Log out"
            className="rounded-xl p-2 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Main layout */}
      <main className="mx-auto grid w-full max-w-[1400px] flex-1 gap-4 overflow-hidden p-4 lg:grid-cols-12">
        <div className="h-full overflow-hidden lg:col-span-8 xl:col-span-9">
          {tab === 'genie' && (
            <GenieChat
              user={user}
              liveOrderEvent={liveOrderEvent}
              onCartRefresh={refreshCart}
              onOrderPlaced={handleOrderPlaced}
            />
          )}
          {tab === 'restaurants' && (
            <RestaurantBrowser
              user={user}
              onCartChange={setCart}
              onOpenGroup={handleOpenGroup}
            />
          )}
          {tab === 'orders' && (
            <OrdersPanel
              orders={orders}
              onOrderUpdated={(updated) =>
                setOrders((prev) => prev.map((o) => (o.id === updated.id ? updated : o)))
              }
            />
          )}
          {tab === 'group' && groupCode && (
            <div className="h-full overflow-y-auto">
              <GroupOrderView
                code={groupCode}
                user={user}
                onCartImported={setCart}
                onBack={() => setTab('restaurants')}
              />
            </div>
          )}
        </div>

        <div className="hidden h-full overflow-hidden lg:col-span-4 lg:block xl:col-span-3">
          <CartPanel
            user={user}
            cart={cart}
            onCartChange={setCart}
            onOrderPlaced={(o) => {
              handleOrderPlaced(o);
              setTab('orders');
            }}
            onOpenGroup={handleOpenGroup}
          />
        </div>
      </main>

      {showProfile && (
        <ProfileModal
          user={user}
          onClose={() => setShowProfile(false)}
          onUpdated={(u) => {
            setUser(u);
            refreshCart();
          }}
        />
      )}
    </div>
  );
}
