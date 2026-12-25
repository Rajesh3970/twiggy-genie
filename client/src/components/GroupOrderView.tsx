import { useEffect, useState } from 'react';
import { Check, Copy, Plus, ShoppingCart, Users } from 'lucide-react';
import { api } from '../api';
import type { Cart, DishSummary, GroupOrder, UserProfile } from '../types';
import { DietDot, SpiceBadge } from './Badges';

export function GroupOrderView({
  code,
  user,
  onCartImported,
  onBack,
}: {
  code: string;
  user: UserProfile | null;
  onCartImported?: (cart: Cart) => void;
  onBack?: () => void;
}) {
  const [group, setGroup] = useState<GroupOrder | null>(null);
  const [menu, setMenu] = useState<DishSummary[]>([]);
  const [participantName, setParticipantName] = useState(user?.name.split(' ')[0] ?? '');
  const [copied, setCopied] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  const load = async () => {
    try {
      const res = await api.getGroup(code);
      setGroup(res.group);
      setMenu(res.menu);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Group order not found');
    }
  };

  useEffect(() => {
    load();
    const id = setInterval(load, 5000);
    return () => clearInterval(id);
  }, [code]);

  const shareUrl = `${window.location.origin}/?group=${code}`;

  const handleCopy = async () => {
    await navigator.clipboard.writeText(shareUrl);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleAdd = async (dishId: string) => {
    if (!participantName.trim()) {
      setError('Enter your name before adding dishes.');
      return;
    }
    setError('');
    try {
      const res = await api.addGroupItem(code, participantName.trim(), dishId, 1);
      setGroup(res.group);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add item');
    }
  };

  const handleImport = async () => {
    setError('');
    setNotice('');
    try {
      const res = await api.importGroup(code);
      setGroup(res.group);
      const cartRes = await api.getCart();
      onCartImported?.(cartRes.cart);
      if (res.skipped.length > 0) {
        setNotice(
          `Imported ${res.added_count} safe item(s). Skipped ${res.skipped.length} item(s) blocked by your diet/allergen guardrails: ${res.skipped.map((s) => `${s.dish_name} (${s.participant_name})`).join(', ')}.`
        );
      } else {
        setNotice(`Imported ${res.added_count} item(s) into your cart!`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed');
    }
  };

  if (error && !group) {
    return (
      <div className="mx-auto max-w-xl rounded-2xl bg-white p-8 text-center shadow-sm ring-1 ring-slate-200">
        <p className="text-sm font-semibold text-rose-600">{error}</p>
        {onBack && (
          <button type="button" onClick={onBack} className="mt-4 rounded-xl bg-slate-900 px-4 py-2 text-xs text-white">
            Back to Twiggy
          </button>
        )}
      </div>
    );
  }

  if (!group) return <div className="py-16 text-center text-xs text-slate-400">Loading group order...</div>;

  const isHost = user && user.id === group.host_user_id;

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-white p-5 shadow-sm ring-1 ring-slate-200">
        <div>
          <div className="flex items-center gap-2">
            <Users className="h-5 w-5 text-orange-500" />
            <h2 className="font-display text-lg font-bold text-slate-900">{group.title}</h2>
            <span className="rounded-full bg-orange-50 px-2.5 py-0.5 font-mono text-xs font-bold text-orange-700 ring-1 ring-orange-200">
              {group.code}
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Hosted by <strong>{group.host_name}</strong> · {group.restaurant_name} · {group.participants.length} participant(s)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 rounded-xl bg-slate-100 px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-200"
          >
            {copied ? <Check className="h-3.5 w-3.5 text-emerald-600" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? 'Link copied!' : 'Copy share link'}
          </button>
          {isHost && group.status === 'OPEN' && group.items.length > 0 && (
            <button
              type="button"
              onClick={handleImport}
              className="inline-flex items-center gap-1.5 rounded-xl bg-orange-500 px-4 py-2 text-xs font-semibold text-white hover:bg-orange-600"
            >
              <ShoppingCart className="h-3.5 w-3.5" />
              Import to my cart (₹{group.total})
            </button>
          )}
          {onBack && (
            <button type="button" onClick={onBack} className="rounded-xl px-3 py-2 text-xs font-medium text-slate-500 hover:bg-slate-100">
              Close
            </button>
          )}
        </div>
      </div>

      {notice && (
        <div className="rounded-xl bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-800 ring-1 ring-emerald-200">
          {notice}
        </div>
      )}
      {error && (
        <div className="rounded-xl bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-700 ring-1 ring-rose-200">
          {error}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200 lg:col-span-2">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold text-slate-900">Add your items</h3>
            <input
              value={participantName}
              onChange={(e) => setParticipantName(e.target.value)}
              placeholder="Your name (e.g. Rohan)"
              className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs outline-none focus:border-orange-400"
            />
          </div>
          <div className="grid gap-2.5 sm:grid-cols-2 max-h-[520px] overflow-y-auto pr-1">
            {menu.map((d) => (
              <div key={d.id} className="flex items-center justify-between rounded-xl border border-slate-200 p-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <DietDot vegType={d.veg_type} jain={d.jain_friendly} />
                    <span className="truncate text-xs font-semibold text-slate-900">{d.name}</span>
                  </div>
                  <div className="mt-1 flex items-center gap-2 text-[11px] text-slate-500">
                    <span>₹{d.price}</span>
                    <SpiceBadge level={d.spice_level} />
                  </div>
                </div>
                <button
                  type="button"
                  disabled={group.status !== 'OPEN'}
                  onClick={() => handleAdd(d.id)}
                  className="ml-2 inline-flex shrink-0 items-center gap-1 rounded-lg bg-orange-500 px-2.5 py-1.5 text-[11px] font-semibold text-white hover:bg-orange-600 disabled:opacity-40"
                >
                  <Plus className="h-3 w-3" />
                  Add
                </button>
              </div>
            ))}
          </div>
        </div>

        <div className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-slate-200">
          <h3 className="text-sm font-bold text-slate-900">Group bag ({group.items.length})</h3>
          <div className="mt-3 space-y-2 max-h-[460px] overflow-y-auto">
            {group.items.length === 0 ? (
              <p className="py-8 text-center text-xs text-slate-400">No items added yet. Share the link with friends!</p>
            ) : (
              group.items.map((item) => (
                <div key={item.id} className="rounded-xl bg-slate-50 p-2.5 text-xs">
                  <div className="flex justify-between font-semibold text-slate-900">
                    <span>{item.quantity}× {item.dish_name}</span>
                    <span>₹{item.line_total}</span>
                  </div>
                  <div className="mt-0.5 text-[11px] text-slate-500">Added by {item.participant_name}</div>
                </div>
              ))
            )}
          </div>
          <div className="mt-3 flex justify-between border-t border-slate-100 pt-3 text-sm font-bold text-slate-900">
            <span>Group total</span>
            <span>₹{group.total}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
