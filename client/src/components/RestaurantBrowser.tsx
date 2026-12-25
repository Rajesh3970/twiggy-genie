import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Clock,
  Lock,
  Plus,
  Search,
  ShieldCheck,
  Star,
  Users,
} from 'lucide-react';
import { api } from '../api';
import type { Cart, DishSummary, RestaurantCard, UserProfile } from '../types';
import { AllergenBadge, DietDot, SpiceBadge } from './Badges';

const CUISINES = ['', 'South Indian', 'North Indian', 'Biryani', 'Chinese', 'Street Food', 'Desserts', 'Healthy', 'Seafood'];
const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune', 'all'];

export function RestaurantBrowser({
  user,
  onCartChange,
  onOpenGroup,
}: {
  user: UserProfile;
  onCartChange: (cart: Cart) => void;
  onOpenGroup: (code: string) => void;
}) {
  const [city, setCity] = useState(user.city);
  const [cuisine, setCuisine] = useState('');
  const [query, setQuery] = useState('');
  const [openOnly, setOpenOnly] = useState(false);
  const [maxEta, setMaxEta] = useState('');
  const [maxPrice, setMaxPrice] = useState('');
  const [restaurants, setRestaurants] = useState<RestaurantCard[]>([]);
  const [loading, setLoading] = useState(true);

  const [selected, setSelected] = useState<RestaurantCard | null>(null);
  const [menu, setMenu] = useState<DishSummary[]>([]);
  const [menuError, setMenuError] = useState('');
  const [safeOnly, setSafeOnly] = useState(false);

  useEffect(() => {
    setLoading(true);
    api
      .searchRestaurants({
        city,
        cuisine: cuisine || undefined,
        q: query || undefined,
        open_only: openOnly || undefined,
        max_eta: maxEta ? Number(maxEta) : undefined,
        max_price: maxPrice ? Number(maxPrice) : undefined,
        limit: 40,
      })
      .then((res) => setRestaurants(res.restaurants))
      .catch(() => setRestaurants([]))
      .finally(() => setLoading(false));
  }, [city, cuisine, query, openOnly, maxEta, maxPrice, user.diet, user.allergens.join(',')]);

  const openMenu = async (rest: RestaurantCard) => {
    setSelected(rest);
    setMenuError('');
    try {
      const res = await api.getMenu(rest.id, { safe_only: safeOnly || undefined });
      setMenu(res.items);
    } catch (err) {
      setMenuError(err instanceof Error ? err.message : 'Could not load menu');
    }
  };

  useEffect(() => {
    if (!selected) return;
    api
      .getMenu(selected.id, { safe_only: safeOnly || undefined })
      .then((res) => setMenu(res.items))
      .catch(() => {});
  }, [safeOnly]);

  const handleAdd = async (dish: DishSummary) => {
    setMenuError('');
    try {
      const res = await api.addToCart(dish.id, 1);
      onCartChange(res.cart);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Could not add dish';
      if (msg.includes('replace_cart')) {
        if (window.confirm('Your cart has items from another restaurant. Replace cart with this dish?')) {
          try {
            const res2 = await api.addToCart(dish.id, 1, true);
            onCartChange(res2.cart);
          } catch (e2) {
            setMenuError(e2 instanceof Error ? e2.message : 'Could not replace cart');
          }
        }
      } else {
        setMenuError(msg);
      }
    }
  };

  const handleStartGroup = async () => {
    if (!selected) return;
    setMenuError('');
    try {
      const res = await api.createGroup(selected.id);
      onOpenGroup(res.group.code);
    } catch (err) {
      setMenuError(err instanceof Error ? err.message : 'Could not create group order');
    }
  };

  if (selected) {
    return (
      <div className="flex h-full flex-col rounded-2xl bg-white shadow-sm ring-1 ring-slate-200/80">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 p-4">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setSelected(null)}
              className="rounded-xl bg-slate-100 p-2 text-slate-600 hover:bg-slate-200"
            >
              <ArrowLeft className="h-4 w-4" />
            </button>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-base font-bold text-slate-900">{selected.name}</h2>
                <span className="font-mono text-[10px] text-slate-400">{selected.id}</span>
                {!selected.is_open && (
                  <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-bold text-rose-700">
                    CLOSED
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500">
                {selected.cuisine} · {selected.city} · ⭐ {selected.rating} · ~{selected.eta_minutes} mins · {selected.distance_km} km
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-xl bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-800 ring-1 ring-emerald-200">
              <input
                type="checkbox"
                checked={safeOnly}
                onChange={(e) => setSafeOnly(e.target.checked)}
                className="accent-emerald-600"
              />
              Safe for me only
            </label>
            {selected.is_open && (
              <button
                type="button"
                onClick={handleStartGroup}
                className="inline-flex items-center gap-1.5 rounded-xl bg-orange-50 px-3 py-1.5 text-xs font-semibold text-orange-700 ring-1 ring-orange-200 hover:bg-orange-100"
              >
                <Users className="h-3.5 w-3.5" />
                Group link
              </button>
            )}
          </div>
        </div>

        {selected.merchant_text_sanitized && (
          <div className="mx-4 mt-3 flex items-center gap-2 rounded-xl bg-amber-50 px-3 py-2 text-[11px] text-amber-800 ring-1 ring-amber-200">
            <ShieldCheck className="h-4 w-4 shrink-0 text-amber-600" />
            Prompt-injection directives in this restaurant&apos;s raw description were stripped by Twiggy&apos;s sanitizer.
          </div>
        )}

        {menuError && (
          <div className="mx-4 mt-3 rounded-xl bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700 ring-1 ring-rose-200">
            {menuError}
          </div>
        )}

        <div className="flex-1 overflow-y-auto p-4">
          <div className="grid gap-3 sm:grid-cols-2">
            {menu.map((dish) => {
              const blocked = !dish.safe_for_user || !selected.is_open;
              return (
                <div
                  key={dish.id}
                  className={`flex flex-col justify-between rounded-xl border p-3.5 transition ${
                    blocked ? 'border-slate-200 bg-slate-50/70 opacity-75' : 'border-slate-200 bg-white hover:border-orange-200 hover:shadow-sm'
                  }`}
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <DietDot vegType={dish.veg_type} jain={dish.jain_friendly} />
                        <span className="text-sm font-semibold text-slate-900">{dish.name}</span>
                      </div>
                      <span className="text-sm font-bold text-slate-900">₹{dish.price}</span>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                      <SpiceBadge level={dish.spice_level} />
                      <span className="inline-flex items-center gap-0.5">
                        <Star className="h-3 w-3 fill-amber-400 text-amber-400" />
                        {dish.rating}
                      </span>
                      <span className="inline-flex items-center gap-0.5">
                        <Clock className="h-3 w-3" />
                        {dish.eta_minutes}m
                      </span>
                      <AllergenBadge allergens={dish.allergens} />
                    </div>
                    {dish.safety_note && (
                      <p className="mt-2 text-[10px] font-medium text-rose-600">{dish.safety_note}</p>
                    )}
                  </div>

                  <div className="mt-3 flex items-center justify-between">
                    <span className="font-mono text-[10px] text-slate-400">{dish.id}</span>
                    <button
                      type="button"
                      onClick={() => handleAdd(dish)}
                      className={`inline-flex items-center gap-1 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                        blocked
                          ? 'bg-slate-200 text-slate-600 hover:bg-slate-300'
                          : 'bg-orange-500 text-white hover:bg-orange-600'
                      }`}
                    >
                      {blocked ? <Lock className="h-3 w-3" /> : <Plus className="h-3 w-3" />}
                      {blocked ? 'Test guardrail' : 'Add'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col rounded-2xl bg-white shadow-sm ring-1 ring-slate-200/80">
      {/* Filters */}
      <div className="space-y-3 border-b border-slate-100 p-4">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative flex-1 min-w-[180px]">
            <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search restaurants or dishes..."
              className="w-full rounded-xl border border-slate-200 bg-slate-50/60 py-2 pl-9 pr-3 text-xs outline-none focus:border-orange-400 focus:bg-white"
            />
          </div>
          <select
            value={city}
            onChange={(e) => setCity(e.target.value)}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs"
          >
            {CITIES.map((c) => (
              <option key={c} value={c}>
                {c === 'all' ? 'All cities' : c}
              </option>
            ))}
          </select>
          <select
            value={cuisine}
            onChange={(e) => setCuisine(e.target.value)}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs"
          >
            {CUISINES.map((c) => (
              <option key={c} value={c}>
                {c || 'All cuisines'}
              </option>
            ))}
          </select>
          <input
            type="number"
            placeholder="Max ₹"
            value={maxPrice}
            onChange={(e) => setMaxPrice(e.target.value)}
            className="w-20 rounded-xl border border-slate-200 px-2.5 py-2 text-xs"
          />
          <input
            type="number"
            placeholder="Max ETA"
            value={maxEta}
            onChange={(e) => setMaxEta(e.target.value)}
            className="w-24 rounded-xl border border-slate-200 px-2.5 py-2 text-xs"
          />
          <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-600">
            <input
              type="checkbox"
              checked={openOnly}
              onChange={(e) => setOpenOnly(e.target.checked)}
              className="accent-orange-500"
            />
            Open only
          </label>
        </div>
      </div>

      {/* Results grid */}
      <div className="flex-1 overflow-y-auto p-4">
        {loading ? (
          <div className="py-12 text-center text-xs text-slate-400">Loading restaurants...</div>
        ) : restaurants.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-400">
            No restaurants match those filters.
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {restaurants.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => openMenu(r)}
                className="flex flex-col rounded-2xl border border-slate-200 bg-white p-4 text-left transition hover:border-orange-300 hover:shadow-sm"
              >
                <div className="flex w-full items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <span className="text-sm font-bold text-slate-900">{r.name}</span>
                      <span className="font-mono text-[10px] text-slate-400">{r.id}</span>
                    </div>
                    <p className="text-xs text-slate-500">
                      {r.cuisine} · {r.city}
                    </p>
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-bold text-emerald-700">
                      <Star className="h-3 w-3 fill-emerald-600" />
                      {r.rating}
                    </span>
                    {!r.is_open && (
                      <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[9px] font-bold text-rose-700">
                        CLOSED
                      </span>
                    )}
                  </div>
                </div>

                <p className="mt-2 line-clamp-2 text-[11px] text-slate-500">{r.description}</p>

                <div className="mt-3 flex w-full items-center justify-between border-t border-slate-100 pt-2.5 text-[11px] text-slate-600">
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3.5 w-3.5 text-orange-500" />
                    ~{r.eta_minutes} mins ({r.distance_km} km)
                  </span>
                  <span className="inline-flex items-center gap-1 font-medium text-emerald-700">
                    <ShieldCheck className="h-3.5 w-3.5" />
                    {r.safe_dish_count} safe
                  </span>
                </div>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
