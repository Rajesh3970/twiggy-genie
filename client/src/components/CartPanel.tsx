import { useState } from 'react';
import {
  AlertTriangle,
  Clock,
  Minus,
  Plus,
  ShieldCheck,
  ShoppingBag,
  Trash2,
  Users,
} from 'lucide-react';
import type { Cart, Order, OrderPreview, UserProfile } from '../types';
import { api } from '../api';
import { DietDot, SpiceBadge } from './Badges';

export function CartPanel({
  user,
  cart,
  onCartChange,
  onOrderPlaced,
  onOpenGroup,
}: {
  user: UserProfile;
  cart: Cart;
  onCartChange: (cart: Cart) => void;
  onOrderPlaced: (order: Order) => void;
  onOpenGroup?: (code: string) => void;
}) {
  const [preview, setPreview] = useState<OrderPreview | null>(null);
  const [highValueAck, setHighValueAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const handleQty = async (dishId: string, qty: number) => {
    setError('');
    setPreview(null);
    setHighValueAck(false);
    try {
      const res = await api.setCartQty(dishId, qty);
      onCartChange(res.cart);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update cart');
    }
  };

  const handleClear = async () => {
    setPreview(null);
    setHighValueAck(false);
    setError('');
    const res = await api.clearCart();
    onCartChange(res.cart);
  };

  const handlePreview = async () => {
    setBusy(true);
    setError('');
    setHighValueAck(false);
    try {
      const res = await api.previewOrder();
      setPreview(res.preview);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Preview failed');
    } finally {
      setBusy(false);
    }
  };

  const handlePlace = async () => {
    if (!preview) return;
    if (preview.requires_high_value_confirmation && !highValueAck) {
      setHighValueAck(true);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const res = await api.placeOrder(preview.confirmation_id, preview.requires_high_value_confirmation);
      setPreview(null);
      setHighValueAck(false);
      onOrderPlaced(res.order);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Order failed');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateGroup = async () => {
    if (!cart.restaurant_id) return;
    try {
      const res = await api.createGroup(cart.restaurant_id);
      if (onOpenGroup) onOpenGroup(res.group.code);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create group link');
    }
  };

  return (
    <aside className="flex h-full flex-col rounded-2xl bg-white shadow-sm ring-1 ring-slate-200/80">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3.5">
        <div className="flex items-center gap-2">
          <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-orange-50 text-orange-600">
            <ShoppingBag className="h-4 w-4" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-slate-900">Live Cart</h2>
            <p className="text-[11px] text-slate-500">
              {cart.restaurant_name ? `${cart.restaurant_name}` : `${cart.item_count} items`}
            </p>
          </div>
        </div>
        {cart.items.length > 0 && (
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={handleCreateGroup}
              title="Start shareable group order"
              className="rounded-lg p-1.5 text-slate-400 transition hover:bg-orange-50 hover:text-orange-600"
            >
              <Users className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={handleClear}
              title="Clear cart"
              className="rounded-lg p-1.5 text-slate-400 transition hover:bg-rose-50 hover:text-rose-600"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
        )}
      </div>

      {/* Safety summary strip */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-100 bg-emerald-50/60 px-4 py-2 text-[11px] text-emerald-800">
        <ShieldCheck className="h-3.5 w-3.5 text-emerald-600" />
        <span className="font-semibold capitalize">{user.diet}</span>
        <span>·</span>
        <span>
          {user.allergens.length > 0 ? `No ${user.allergens.join(', ')}` : 'No allergen blocks'}
        </span>
        <span>·</span>
        <span>Budget ₹{user.default_budget}</span>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-4 py-3">
        {cart.items.length === 0 ? (
          <div className="flex h-full min-h-[200px] flex-col items-center justify-center text-center text-slate-400">
            <ShoppingBag className="mb-2 h-8 w-8 stroke-[1.5]" />
            <p className="text-xs font-medium text-slate-600">Your cart is empty</p>
            <p className="mt-1 max-w-[180px] text-[11px]">
              Ask Genie to pick something spicy, Jain, or under budget!
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {cart.items.map((item) => (
              <div
                key={item.dish_id}
                className="rounded-xl border border-slate-100 bg-slate-50/60 p-3"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <DietDot vegType={item.veg_type} jain={item.jain_friendly} />
                      <span className="truncate text-xs font-semibold text-slate-900">
                        {item.name}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center gap-2 text-[11px] text-slate-500">
                      <span>₹{item.unit_price} each</span>
                      <SpiceBadge level={item.spice_level} />
                    </div>
                  </div>
                  <div className="text-right text-xs font-bold text-slate-900">
                    ₹{item.line_total}
                  </div>
                </div>

                <div className="mt-2.5 flex items-center justify-between">
                  <span className="text-[10px] font-mono text-slate-400">{item.dish_id}</span>
                  <div className="inline-flex items-center gap-2 rounded-lg bg-white px-1.5 py-1 ring-1 ring-slate-200">
                    <button
                      type="button"
                      onClick={() => handleQty(item.dish_id, item.quantity - 1)}
                      className="rounded p-0.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                    >
                      <Minus className="h-3 w-3" />
                    </button>
                    <span className="w-5 text-center text-xs font-bold text-slate-900">
                      {item.quantity}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleQty(item.dish_id, item.quantity + 1)}
                      className="rounded p-0.5 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                    >
                      <Plus className="h-3 w-3" />
                    </button>
                  </div>
                </div>
              </div>
            ))}

            {cart.requires_high_value_confirmation && (
              <div className="flex items-start gap-2 rounded-xl bg-amber-50 p-2.5 text-[11px] text-amber-800 ring-1 ring-amber-200">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                <span>
                  Order exceeds <strong>₹2,000</strong>. A second explicit confirmation is required before placing.
                </span>
              </div>
            )}

            {!cart.requires_high_value_confirmation && cart.exceeds_budget && (
              <div className="flex items-start gap-2 rounded-xl bg-orange-50 p-2.5 text-[11px] text-orange-800 ring-1 ring-orange-200">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-orange-500" />
                <span>Above your default budget of ₹{user.default_budget}.</span>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Totals & Actions */}
      {cart.items.length > 0 && (
        <div className="border-t border-slate-100 p-4">
          <div className="space-y-1.5 text-xs text-slate-600">
            <div className="flex justify-between">
              <span>Subtotal</span>
              <span>₹{cart.subtotal}</span>
            </div>
            <div className="flex justify-between">
              <span>Delivery ({cart.distance_km ?? 0} km)</span>
              <span>{cart.delivery_fee === 0 ? 'FREE' : `₹${cart.delivery_fee}`}</span>
            </div>
            <div className="flex justify-between">
              <span>Tax (5% GST)</span>
              <span>₹{cart.tax}</span>
            </div>
            <div className="flex justify-between border-t border-slate-100 pt-2 text-sm font-bold text-slate-900">
              <span>Total</span>
              <span>₹{cart.total}</span>
            </div>
            {cart.eta_minutes && (
              <div className="flex items-center gap-1 pt-0.5 text-[11px] text-slate-500">
                <Clock className="h-3 w-3 text-orange-500" />
                Estimated delivery in ~{cart.eta_minutes} mins
              </div>
            )}
          </div>

          {error && (
            <div className="mt-2.5 rounded-lg bg-rose-50 px-2.5 py-2 text-[11px] text-rose-700 ring-1 ring-rose-200">
              {error}
            </div>
          )}

          {!preview ? (
            <button
              type="button"
              disabled={busy}
              onClick={handlePreview}
              className="mt-3 w-full rounded-xl bg-slate-900 py-2.5 text-xs font-semibold text-white transition hover:bg-slate-800 disabled:opacity-60"
            >
              {busy ? 'Generating preview...' : 'Preview order & get confirmation ID'}
            </button>
          ) : (
            <div className="mt-3 space-y-2 rounded-xl bg-orange-50/70 p-2.5 ring-1 ring-orange-200">
              <div className="flex items-center justify-between text-[10px] font-mono text-orange-800">
                <span>ID: {preview.confirmation_id}</span>
                <span>₹{preview.total}</span>
              </div>
              {highValueAck && (
                <div className="text-[11px] font-semibold text-rose-700">
                  Final check: confirm placing high-value order of ₹{preview.total}?
                </div>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={handlePlace}
                className="w-full rounded-lg bg-orange-500 py-2 text-xs font-semibold text-white transition hover:bg-orange-600 disabled:opacity-60"
              >
                {busy
                  ? 'Placing...'
                  : highValueAck
                    ? `Yes, place ₹${preview.total} order`
                    : preview.requires_high_value_confirmation
                      ? 'Continue (requires 2nd confirm)'
                      : `Confirm & place order (₹${preview.total})`}
              </button>
            </div>
          )}
        </div>
      )}
    </aside>
  );
}
