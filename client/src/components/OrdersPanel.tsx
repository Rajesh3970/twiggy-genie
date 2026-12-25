import { CheckCircle2, Clock, FastForward, MapPin, PackageCheck, XCircle } from 'lucide-react';
import { api } from '../api';
import type { Order, OrderStatus } from '../types';

const STEPS: OrderStatus[] = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
];

const LABELS: Record<OrderStatus, string> = {
  PLACED: 'Placed',
  ACCEPTED: 'Accepted',
  PREPARING: 'Preparing',
  OUT_FOR_DELIVERY: 'On the way',
  DELIVERED: 'Delivered',
  CANCELLED: 'Cancelled',
};

export function OrdersPanel({
  orders,
  onOrderUpdated,
}: {
  orders: Order[];
  onOrderUpdated: (order: Order) => void;
}) {
  const handleCancel = async (orderId: string) => {
    try {
      const res = await api.cancelOrder(orderId, 'Cancelled by user');
      onOrderUpdated(res.order);
    } catch (err) {
      alert(err instanceof Error ? err.message : 'Cannot cancel order');
    }
  };

  const handleStep = async (orderId: string) => {
    try {
      const res = await api.simulateOrderStep(orderId);
      onOrderUpdated(res.order);
    } catch {
      // ignore
    }
  };

  return (
    <div className="flex h-full flex-col rounded-2xl bg-white shadow-sm ring-1 ring-slate-200/80">
      <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
        <div>
          <h2 className="text-sm font-bold text-slate-900">Live Orders</h2>
          <p className="text-[11px] text-slate-500">
            Real-time SSE lifecycle updates (PLACED → DELIVERED)
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-50 px-2.5 py-1 text-[10px] font-semibold text-emerald-700 ring-1 ring-emerald-200">
          <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
          SSE Live
        </span>
      </div>

      <div className="flex-1 overflow-y-auto p-5 space-y-4">
        {orders.length === 0 ? (
          <div className="flex h-64 flex-col items-center justify-center text-center text-slate-400">
            <PackageCheck className="mb-2 h-9 w-9 stroke-[1.5]" />
            <p className="text-sm font-medium text-slate-600">No orders yet</p>
            <p className="mt-1 text-xs">Order via Genie chat or browse restaurants to watch live tracking here.</p>
          </div>
        ) : (
          orders.map((order) => {
            const activeIdx = STEPS.indexOf(order.status);
            const isCancelled = order.status === 'CANCELLED';
            const isActive = !isCancelled && order.status !== 'DELIVERED';

            return (
              <div
                key={order.id}
                className="rounded-2xl border border-slate-200 bg-slate-50/40 p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-slate-900">
                        {order.restaurant_name}
                      </span>
                      <span className="font-mono text-[11px] text-slate-400">{order.id}</span>
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-3 text-[11px] text-slate-500">
                      <span className="inline-flex items-center gap-1">
                        <MapPin className="h-3 w-3" />
                        {order.delivery_address}
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3 w-3" />
                        ETA ~{order.eta_minutes}m
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`rounded-full px-2.5 py-1 text-[11px] font-bold ${
                        isCancelled
                          ? 'bg-rose-100 text-rose-700'
                          : order.status === 'DELIVERED'
                            ? 'bg-emerald-100 text-emerald-700'
                            : 'bg-orange-100 text-orange-700'
                      }`}
                    >
                      {LABELS[order.status]}
                    </span>
                    <span className="text-sm font-bold text-slate-900">₹{order.total}</span>
                  </div>
                </div>

                {/* Progress bar */}
                {!isCancelled && (
                  <div className="mt-4 grid grid-cols-5 gap-1.5">
                    {STEPS.map((step, i) => {
                      const done = i <= activeIdx;
                      return (
                        <div key={step} className="space-y-1">
                          <div
                            className={`h-1.5 rounded-full transition-all ${
                              done ? 'bg-orange-500' : 'bg-slate-200'
                            }`}
                          />
                          <div
                            className={`flex items-center gap-1 text-[10px] font-medium ${
                              done ? 'text-slate-800' : 'text-slate-400'
                            }`}
                          >
                            {done && <CheckCircle2 className="h-2.5 w-2.5 text-orange-500" />}
                            <span className="truncate">{LABELS[step]}</span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}

                {isCancelled && (
                  <div className="mt-3 inline-flex items-center gap-1.5 text-xs text-rose-600">
                    <XCircle className="h-3.5 w-3.5" />
                    {order.cancelled_reason || 'Order cancelled'}
                  </div>
                )}

                {/* Items */}
                <div className="mt-3 flex flex-wrap gap-1.5 border-t border-slate-200/70 pt-3">
                  {order.items.map((item) => (
                    <span
                      key={item.dish_id}
                      className="rounded-lg bg-white px-2 py-1 text-[11px] font-medium text-slate-700 ring-1 ring-slate-200"
                    >
                      {item.quantity}× {item.name}
                    </span>
                  ))}
                </div>

                {/* Controls */}
                {isActive && (
                  <div className="mt-3 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => handleStep(order.id)}
                      className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-slate-800"
                    >
                      <FastForward className="h-3 w-3" />
                      Advance step
                    </button>
                    {order.can_cancel && (
                      <button
                        type="button"
                        onClick={() => handleCancel(order.id)}
                        className="rounded-lg bg-white px-2.5 py-1.5 text-[11px] font-semibold text-rose-600 ring-1 ring-rose-200 hover:bg-rose-50"
                      >
                        Cancel order
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
