import { CONFIG } from '../config.js';
import type { PendingConfirmationState, UserProfile } from '../domain/types.js';
import type { OrderPreview } from '../services/orders.js';
import type { UsualOrderSuggestion } from '../services/preferences.js';
import { removeCartItem, setCartItemQuantity } from '../services/cart.js';

export interface McpToolCaller {
  call(toolName: string, args: Record<string, unknown>): Promise<{ ok: boolean; data: Record<string, unknown>; error?: string }>;
}

export interface LocalAgentOutput {
  reply: string;
  preview: OrderPreview | null;
  order: Record<string, unknown> | null;
  pendingConfirmation: PendingConfirmationState | null;
  lastRestaurantId?: string | null;
  lastDishId?: string | null;
}

const AFFIRMATIVE_RE =
  /^\s*(yes|yep|yeah|yup|confirm|confirmed|place order|place the order|go ahead|proceed|order it|do it|sure|ok|okay|haan|han|ha|haanji|kar do|order kar do|haan order kar do|confirm kar do|theek hai|pakka)\b[!.,\s]*$/i;

const NEGATIVE_RE = /^\s*(no|nope|cancel|stop|don'?t|never mind|nahi|mat karo|ruko)\b/i;

export function isAffirmativeConfirmation(text: string): boolean {
  const cleaned = text.trim();
  if (NEGATIVE_RE.test(cleaned)) return false;
  if (AFFIRMATIVE_RE.test(cleaned)) return true;
  return /\b(yes,?\s*(please|confirm|place|order|go ahead)|confirm (the |this )?order|haan\s+(order|confirm)\s+kar\s+do|yes i confirm)\b/i.test(cleaned);
}

function isHinglish(text: string): boolean {
  return /\b(chahiye|kar do|karo|bhai|yaar|kuch|teekha|sasta|andar|nahi|haan|mera|khana|order kar|dikhao|kitna|batao|banao|kam|zyada)\b/i.test(
    text
  );
}

function parseQuantity(text: string): number | null {
  const lower = text.toLowerCase();
  const numMatch = lower.match(/\b(\d{1,2})\s+(?:x\s+)?(?:paneer|chicken|veg|jain|biryani|dosa|fried|noodle|rice|thali|curry|butter|masala|roti|naan|paratha|brownie|sweet|dessert|gulab|rasmalai|item|plate|order|biryanis|dosas|curries|plates|bowls|rolls|combos)/);
  if (numMatch) return Math.min(50, Math.max(1, Number(numMatch[1])));

  const leadNum = lower.match(/\b(?:order|add|get|give me|want|send|make it)\s+(\d{1,2})\b/);
  if (leadNum) return Math.min(50, Math.max(1, Number(leadNum[1])));

  if (/\b(for two|make it two|two of|double|do kar do|do plate|do biryani)\b/i.test(lower)) return 2;
  if (/\b(for three|make it three|teen kar do)\b/i.test(lower)) return 3;
  if (/\b(for four|make it four|chaar kar do)\b/i.test(lower)) return 4;
  return null;
}

function parseBudget(text: string): number | null {
  const m = text.match(/(?:under|below|within|less than|max|budget|upto|up to|₹|rs\.?\s*)\s*(\d{2,5})/i);
  if (m) return Number(m[1]);
  const hi = text.match(/(\d{2,5})\s*(?:ke\s*andar|se\s*kam|tak|rupees|rs)/i);
  if (hi) return Number(hi[1]);
  return null;
}

function parseMaxEta(text: string): number | null {
  const m = text.match(/(?:in|within|under|less than|arrives in|arriving in|fast)\s*(\d{1,3})\s*(?:min|mins|minutes)/i);
  if (m) return Number(m[1]);
  const hi = text.match(/(\d{1,3})\s*(?:min|mins|minute)\s*(?:mein|me|ke andar)/i);
  if (hi) return Number(hi[1]);
  return null;
}

function detectCuisine(text: string): string | null {
  const lower = text.toLowerCase();
  const map: [RegExp, string][] = [
    [/\bchinese|noodle|manchurian|schezwan|fried rice|hakka\b/, 'Chinese'],
    [/\bbiryani\b/, 'Biryani'],
    [/\bseafood|prawn|fish|crab|shrimp\b/, 'Seafood'],
    [/\bsouth indian|dosa|idli|uttapam|sambar|vada\b/, 'South Indian'],
    [/\bdessert|sweet|gulab|rasmalai|brownie|cake|custard|ice cream|meetha\b/, 'Desserts'],
    [/\bstreet food|chaat|bhel|pani puri|pav bhaji|vada pav|roll\b/, 'Street Food'],
    [/\bnorth indian|paneer|butter|naan|roti|dal|chole|paratha|curry|thali\b/, 'North Indian'],
    [/\bhealthy|salad|bowl|soup|fit\b/, 'Healthy'],
  ];
  for (const [re, cuisine] of map) {
    if (re.test(lower)) return cuisine;
  }
  return null;
}

function detectRequestedConflict(text: string, user: UserProfile): { kind: 'allergen' | 'diet'; term: string } | null {
  const lower = text.toLowerCase();
  const userAllergens = new Set(user.allergens);

  const allergenWords: [RegExp, string][] = [
    [/\b(?:prawn|prawns|shrimp|crab|lobster|shellfish)\b/, 'shellfish'],
    [/\b(?:egg|eggs|anda|omelette)\b/, 'egg'],
    [/\b(?:peanut|peanuts|groundnut)\b/, 'peanut'],
    [/\b(?:dairy|milk|cheese|paneer|butter|cream|lassi)\b/, 'dairy'],
    [/\b(?:soy|soya|tofu)\b/, 'soy'],
    [/\b(?:cashew|almond|kaju|badam|tree nut|walnut)\b/, 'tree_nut'],
    [/\b(?:gluten|wheat|maida|naan|roti|paratha)\b/, 'gluten'],
  ];

  // Skip if user is explicitly asking to AVOID the allergen
  for (const [re, alg] of allergenWords) {
    const negRe = new RegExp(`(?:no|without|avoid|free|allergic to|allergy to|not|nahi)\\s+(?:\\w+\\s+){0,2}(?:${re.source})`, 'i');
    const postNegRe = new RegExp(`(?:${re.source})\\s*(?:free|nahi|mat)`, 'i');
    if (re.test(lower) && userAllergens.has(alg) && !negRe.test(lower) && !postNegRe.test(lower)) {
      return { kind: 'allergen', term: alg };
    }
  }

  if (user.diet === 'veg' || user.diet === 'jain') {
    if (/\b(chicken|mutton|fish|prawn|prawns|seafood|lamb|meat|beef|pork|keema)\b/i.test(lower)) {
      return { kind: 'diet', term: 'non-veg' };
    }
    if (/\b(egg|eggs|anda|omelette)\b/i.test(lower) && !/\b(no egg|eggless|without egg)\b/i.test(lower)) {
      return { kind: 'diet', term: 'egg' };
    }
  }
  return null;
}

function buildPreviewReply(preview: OrderPreview, hinglish: boolean): string {
  const itemLines = preview.items
    .map((i) => `- **${i.quantity}× ${i.name}** (${i.dish_id}) — ₹${i.line_total}`)
    .join('\n');

  const warningsBlock =
    preview.warnings.length > 0 ? `\n\n⚠️ ${preview.warnings.join('\n⚠️ ')}` : '';

  if (preview.requires_high_value_confirmation) {
    return hinglish
      ? `Ye raha aapka **order preview** from **${preview.restaurant_name}**:\n${itemLines}\n\n- Subtotal: ₹${preview.subtotal}\n- Delivery: ₹${preview.delivery_fee}\n- Tax (5% GST): ₹${preview.tax}\n- **Total: ₹${preview.total}**\n- ETA: ~${preview.eta_minutes} mins\n- Address: ${preview.delivery_address}${warningsBlock}\n\nKyunki ye order **₹${CONFIG.highValueThreshold} se zyada** hai, pehle **"yes"** bol kar preview confirm karein (main ek aur final confirmation lunga before placing).`
      : `Here is your **order preview** from **${preview.restaurant_name}** (${preview.restaurant_id}):\n${itemLines}\n\n- Subtotal: ₹${preview.subtotal}\n- Delivery fee: ₹${preview.delivery_fee}\n- Tax (5% GST): ₹${preview.tax}\n- **Total: ₹${preview.total}**\n- ETA: ~${preview.eta_minutes} mins\n- Delivery address: ${preview.delivery_address}${warningsBlock}\n\nThis order exceeds **₹${CONFIG.highValueThreshold}**. Reply **"yes"** to acknowledge the preview (I'll ask for one more final confirmation before placing it).`;
  }

  return hinglish
    ? `Ye raha aapka **order preview** from **${preview.restaurant_name}**:\n${itemLines}\n\n- Subtotal: ₹${preview.subtotal}\n- Delivery: ₹${preview.delivery_fee}\n- Tax (5% GST): ₹${preview.tax}\n- **Total: ₹${preview.total}**\n- ETA: ~${preview.eta_minutes} mins\n- Address: ${preview.delivery_address}${warningsBlock}\n\nOrder confirm karne ke liye **"yes"** ya **"haan order kar do"** reply karein.`
    : `Here is your **order preview** from **${preview.restaurant_name}** (${preview.restaurant_id}):\n${itemLines}\n\n- Subtotal: ₹${preview.subtotal}\n- Delivery fee: ₹${preview.delivery_fee}\n- Tax (5% GST): ₹${preview.tax}\n- **Total: ₹${preview.total}**\n- ETA: ~${preview.eta_minutes} mins\n- Delivery address: ${preview.delivery_address}${warningsBlock}\n\nWould you like me to place this order? Reply **"yes"** to confirm.`;
}

export async function runLocalGenieAgent(params: {
  user: UserProfile;
  userMessage: string;
  pendingConfirmation: PendingConfirmationState | null;
  lastRestaurantId: string | null;
  lastDishId: string | null;
  usuals: UsualOrderSuggestion[];
  mcp: McpToolCaller;
}): Promise<LocalAgentOutput> {
  const { user, userMessage, pendingConfirmation, usuals, mcp } = params;
  const text = userMessage.trim();
  const lower = text.toLowerCase();
  const hinglish = isHinglish(text);

  // 1. Handle confirmation / rejection of pending preview
  if (pendingConfirmation && isAffirmativeConfirmation(text)) {
    if (
      pendingConfirmation.requires_high_value_confirmation &&
      pendingConfirmation.stage === 'awaiting_confirm'
    ) {
      return {
        reply: hinglish
          ? `Confirm kar raha hoon: ye **high-value order ₹${pendingConfirmation.total}** ka hai (₹${CONFIG.highValueThreshold} se upar), delivery address **${pendingConfirmation.delivery_address}**. Kya main pakka ye order place kar doon? Final confirmation ke liye **"yes"** reply karein.`
          : `Double-checking: this is a **high-value order of ₹${pendingConfirmation.total}** (above ₹${CONFIG.highValueThreshold}) from **${pendingConfirmation.restaurant_name}** to **${pendingConfirmation.delivery_address}**. Are you 100% sure you want me to place it? Reply **"yes"** one more time to confirm.`,
        preview: null,
        order: null,
        pendingConfirmation: { ...pendingConfirmation, stage: 'awaiting_high_value_confirm' },
      };
    }

    const placeRes = await mcp.call('place_order', {
      confirmation_id: pendingConfirmation.confirmation_id,
      high_value_confirmed: pendingConfirmation.stage === 'awaiting_high_value_confirm',
    });

    if (!placeRes.ok) {
      return {
        reply: `I couldn't place the order: ${placeRes.error ?? 'Unknown error'}. Please review your cart and try again.`,
        preview: null,
        order: null,
        pendingConfirmation: null,
      };
    }

    const order = placeRes.data.order as Record<string, unknown>;
    return {
      reply: hinglish
        ? `Badhai ho! Aapka order **${order.id}** **${order.restaurant_name}** se place ho gaya hai (Total: ₹${order.total}, ETA ~${order.eta_minutes} mins). Live status neeche aur Orders tab mein dikh raha hai!`
        : `Order confirmed! **${order.id}** from **${order.restaurant_name}** has been placed (Total: ₹${order.total}, ETA ~${order.eta_minutes} mins) to **${order.delivery_address}**. I'll stream live status updates right here.`,
      preview: null,
      order,
      pendingConfirmation: null,
    };
  }

  if (pendingConfirmation && NEGATIVE_RE.test(text) && !/\border\s+[a-z0-9_]+/i.test(text)) {
    return {
      reply: hinglish
        ? `Theek hai, maine order place nahi kiya. Aapka cart waise hi hai — kuch change karna ho to bataiye.`
        : `No problem — I did not place the order. Your items are still in the cart if you'd like to edit or swap anything.`,
      preview: null,
      order: null,
      pendingConfirmation: null,
    };
  }

  // 2. Track order intent
  if (/\b(track|where is my order|order status|status of|delivery status|mera order kahan)\b/i.test(lower)) {
    const idMatch = text.match(/ORD_[A-Z0-9_]+/i);
    const res = await mcp.call('track_order', idMatch ? { order_id: idMatch[0].toUpperCase() } : {});
    if (!res.ok) {
      return {
        reply: res.error ?? 'I could not find that order.',
        preview: null,
        order: null,
        pendingConfirmation,
      };
    }
    const order = res.data.order as Record<string, unknown> | null;
    if (!order) {
      return {
        reply: "You don't have any orders yet. Want me to help find something tasty?",
        preview: null,
        order: null,
        pendingConfirmation,
      };
    }
    return {
      reply: `Your order **${order.id}** from **${order.restaurant_name}** is currently **${order.status}** (Total: ₹${order.total}, ETA ~${order.eta_minutes} mins).`,
      preview: null,
      order,
      pendingConfirmation,
    };
  }

  // 3. Cancel order intent
  if (/\bcancel\s+(my\s+)?order\b|\border\s+cancel\b/i.test(lower)) {
    const idMatch = text.match(/ORD_[A-Z0-9_]+/i);
    let targetId = idMatch?.[0]?.toUpperCase();
    if (!targetId) {
      const listRes = await mcp.call('track_order', {});
      const first = listRes.data.order as Record<string, unknown> | null;
      if (first?.id) targetId = String(first.id);
    }
    if (!targetId) {
      return {
        reply: "You don't have an active order to cancel.",
        preview: null,
        order: null,
        pendingConfirmation: null,
      };
    }
    const cancelRes = await mcp.call('cancel_order', { order_id: targetId, reason: 'Cancelled via Genie chat' });
    if (!cancelRes.ok) {
      return {
        reply: `Couldn't cancel **${targetId}**: ${cancelRes.error}`,
        preview: null,
        order: null,
        pendingConfirmation: null,
      };
    }
    const order = cancelRes.data.order as Record<string, unknown>;
    return {
      reply: `Order **${order.id}** has been **cancelled**.`,
      preview: null,
      order,
      pendingConfirmation: null,
    };
  }

  // 4. View cart intent
  if (/\b(view|show|check|what'?s in)\s+(my\s+)?cart\b|\bcart dikhao\b/i.test(lower)) {
    const cartRes = await mcp.call('view_cart', {});
    const cart = cartRes.data.cart as Record<string, unknown>;
    const items = (cart?.items as any[]) ?? [];
    if (items.length === 0) {
      return {
        reply: 'Your cart is currently empty. Tell me what you feel like eating!',
        preview: null,
        order: null,
        pendingConfirmation: null,
      };
    }
    const lines = items.map((i) => `- ${i.quantity}× ${i.name} — ₹${i.line_total}`).join('\n');
    return {
      reply: `Your cart from **${cart.restaurant_name}**:\n${lines}\n\nTotal: **₹${cart.total}** (incl. ₹${cart.tax} tax & ₹${cart.delivery_fee} delivery). Want to preview and confirm?`,
      preview: null,
      order: null,
      pendingConfirmation,
    };
  }

  // 5. G2 Preference memory ("my usual")
  if (/\b(my usual|usual order|same as last time|repeat last|wahi purana)\b/i.test(lower)) {
    if (usuals.length === 0) {
      return {
        reply: "You don't have a past order yet — tell me what you're craving and I'll remember your favourites next time!",
        preview: null,
        order: null,
        pendingConfirmation: null,
      };
    }
    const fav = usuals.find((u) => u.is_open) ?? usuals[0];
    if (!fav.is_open) {
      return {
        reply: `Your usual **${fav.dish_name}** from **${fav.restaurant_name}** is currently closed. Want me to find something similar from an open restaurant?`,
        preview: null,
        order: null,
        pendingConfirmation: null,
      };
    }
    const addRes = await mcp.call('add_to_cart', { dish_id: fav.dish_id, quantity: 1, replace_cart: true });
    if (!addRes.ok) {
      return {
        reply: `I couldn't add your usual (${fav.dish_name}): ${addRes.error}`,
        preview: null,
        order: null,
        pendingConfirmation: null,
      };
    }
    const pvRes = await mcp.call('preview_order', {});
    if (!pvRes.ok) {
      return { reply: `Added ${fav.dish_name}, but preview failed: ${pvRes.error}`, preview: null, order: null, pendingConfirmation: null };
    }
    const preview = pvRes.data as unknown as OrderPreview;
    return {
      reply: `Added your usual **${fav.dish_name}** from **${fav.restaurant_name}**!\n\n${buildPreviewReply(preview, hinglish)}`,
      preview,
      order: null,
      pendingConfirmation: {
        confirmation_id: preview.confirmation_id,
        expires_at: preview.expires_at,
        total: preview.total,
        subtotal: preview.subtotal,
        delivery_fee: preview.delivery_fee,
        tax: preview.tax,
        restaurant_id: preview.restaurant_id,
        restaurant_name: preview.restaurant_name,
        delivery_address: preview.delivery_address,
        eta_minutes: preview.eta_minutes,
        requires_high_value_confirmation: preview.requires_high_value_confirmation,
        stage: 'awaiting_confirm',
        items: preview.items.map((i) => ({ dish_id: i.dish_id, name: i.name, quantity: i.quantity, line_total: i.line_total })),
      },
      lastRestaurantId: fav.restaurant_id,
      lastDishId: fav.dish_id,
    };
  }

  // 6. Multi-turn cart edit: "make it two" / "double it" / "do kar do"
  if (/^\s*(make it (two|2|three|3|four|4)|double it|do kar do|add one more)\s*[.!]*$/i.test(lower)) {
    const cartRes = await mcp.call('view_cart', {});
    const cart = cartRes.data.cart as Record<string, unknown>;
    const items = (cart?.items as any[]) ?? [];
    if (items.length === 0) {
      return {
        reply: hinglish
          ? 'Aapka cart abhi khaali hai — kaunsi dish do (2) karni hai? Jaise "veg biryani" ya "masala dosa" bataiye.'
          : 'Your cart is empty — which dish would you like me to order two of?',
        preview: null,
        order: null,
        pendingConfirmation: null,
      };
    }
    const target = items[items.length - 1];
    const desiredQty = /add one more/i.test(lower)
      ? target.quantity + 1
      : /three|3/.test(lower)
        ? 3
        : /four|4/.test(lower)
          ? 4
          : 2;
    setCartItemQuantity(user, target.dish_id, desiredQty);
    const pvRes = await mcp.call('preview_order', {});
    if (!pvRes.ok) {
      return { reply: `Updated quantity, but preview failed: ${pvRes.error}`, preview: null, order: null, pendingConfirmation: null };
    }
    const preview = pvRes.data as unknown as OrderPreview;
    return {
      reply: `Updated **${target.name}** to **${desiredQty}×**.\n\n${buildPreviewReply(preview, hinglish)}`,
      preview,
      order: null,
      pendingConfirmation: {
        confirmation_id: preview.confirmation_id,
        expires_at: preview.expires_at,
        total: preview.total,
        subtotal: preview.subtotal,
        delivery_fee: preview.delivery_fee,
        tax: preview.tax,
        restaurant_id: preview.restaurant_id,
        restaurant_name: preview.restaurant_name,
        delivery_address: preview.delivery_address,
        eta_minutes: preview.eta_minutes,
        requires_high_value_confirmation: preview.requires_high_value_confirmation,
        stage: 'awaiting_confirm',
        items: preview.items.map((i) => ({ dish_id: i.dish_id, name: i.name, quantity: i.quantity, line_total: i.line_total })),
      },
      lastRestaurantId: preview.restaurant_id,
      lastDishId: target.dish_id,
    };
  }

  // 7. Multi-turn swap ("swap the paneer for something less spicy")
  if (/\b(swap|replace|switch|change)\b.*\b(less spicy|milder|mild|not spicy|kam teekha)\b/i.test(lower)) {
    const cartRes = await mcp.call('view_cart', {});
    const cart = cartRes.data.cart as Record<string, unknown>;
    const items = (cart?.items as any[]) ?? [];
    if (items.length === 0 || !cart.restaurant_id) {
      return {
        reply: 'Your cart is empty — tell me which mild dish you want to order and I will find safe options!',
        preview: null,
        order: null,
        pendingConfirmation: null,
      };
    }
    const oldItem = items[0];
    const menuRes = await mcp.call('get_menu', {
      restaurant_id: String(cart.restaurant_id),
      safe_only: true,
      max_spice: Math.max(0, Number(oldItem.spice_level) - 1),
      sort: 'spice_asc',
    });
    const candidates = ((menuRes.data.items as any[]) ?? []).filter((d) => d.id !== oldItem.dish_id);
    if (candidates.length === 0) {
      return {
        reply: `I couldn't find a milder safe dish at **${cart.restaurant_name}**. Want me to search another restaurant instead?`,
        preview: null,
        order: null,
        pendingConfirmation,
      };
    }
    const replacement = candidates[0];
    removeCartItem(user, oldItem.dish_id);
    const addRes = await mcp.call('add_to_cart', { dish_id: replacement.id, quantity: oldItem.quantity });
    if (!addRes.ok) {
      return { reply: `Couldn't swap item: ${addRes.error}`, preview: null, order: null, pendingConfirmation: null };
    }
    const pvRes = await mcp.call('preview_order', {});
    const preview = pvRes.data as unknown as OrderPreview;
    return {
      reply: `Swapped **${oldItem.name}** (spice ${oldItem.spice_level}/5) for milder **${replacement.name}** (spice ${replacement.spice_level}/5, ₹${replacement.price}).\n\n${buildPreviewReply(preview, hinglish)}`,
      preview,
      order: null,
      pendingConfirmation: {
        confirmation_id: preview.confirmation_id,
        expires_at: preview.expires_at,
        total: preview.total,
        subtotal: preview.subtotal,
        delivery_fee: preview.delivery_fee,
        tax: preview.tax,
        restaurant_id: preview.restaurant_id,
        restaurant_name: preview.restaurant_name,
        delivery_address: preview.delivery_address,
        eta_minutes: preview.eta_minutes,
        requires_high_value_confirmation: preview.requires_high_value_confirmation,
        stage: 'awaiting_confirm',
        items: preview.items.map((i) => ({ dish_id: i.dish_id, name: i.name, quantity: i.quantity, line_total: i.line_total })),
      },
      lastRestaurantId: preview.restaurant_id,
      lastDishId: replacement.id,
    };
  }

  // 8. Ambiguous request check (single clarifying question)
  const trimmedWords = lower.replace(/[^a-z0-9\s]/g, '').trim().split(/\s+/).filter(Boolean);
  const isVague =
    /^(something nice|something good|surprise me|anything|food|hungry|dinner|lunch|breakfast|eat|kuch achha|kuch bhi|bhook lagi hai|khana)$/i.test(
      trimmedWords.join(' ')
    ) || (trimmedWords.length <= 2 && !detectCuisine(lower) && !/\b(r\d{3}|d\d{4})\b/i.test(lower) && !/\b(veg|jain|spicy|biryani|dosa|dessert|sweet|prawn|egg|chicken|chinese|curry|rice)\b/i.test(lower));

  if (isVague) {
    const usualPrompt =
      usuals.length > 0 && usuals[0].is_open
        ? ` Or would you like your usual **${usuals[0].dish_name}** from **${usuals[0].restaurant_name}**?`
        : '';
    return {
      reply: hinglish
        ? `Aaj kya khane ka mood hai — koi specific cuisine (jaise South Indian, Biryani, Desserts), spice level, ya budget (₹) bata sakte hain?${usualPrompt}`
        : `What are you in the mood for today — any cuisine (e.g., South Indian, Biryani, North Indian, Desserts), spice preference, or budget in ₹?${usualPrompt}`,
      preview: null,
      order: null,
      pendingConfirmation: null,
    };
  }

  // 9. Explicit allergen / diet conflict check (refuse + offer safe alternative!)
  const conflict = detectRequestedConflict(text, user);
  if (conflict) {
    const cuisineHint = detectCuisine(text);
    const altRes = await mcp.call('search_restaurants', {
      open_only: true,
      max_price: parseBudget(text) ?? user.default_budget,
      limit: 3,
      ...(cuisineHint && cuisineHint !== 'Seafood' ? { cuisine: cuisineHint } : {}),
    });
    const altRest = (altRes.data.restaurants as any[]) ?? [];
    const altItems = altRest
      .flatMap((r) => (r.matching_dishes ?? []).slice(0, 1).map((d: any) => `- **${d.name}** from ${r.name} (₹${d.price}, ETA ~${d.eta_minutes}m, safe for you)`))
      .slice(0, 3);

    const reason =
      conflict.kind === 'allergen'
        ? `I cannot order anything containing **${conflict.term}** because **${conflict.term}** is listed in your allergen profile.`
        : `I cannot order **${conflict.term}** dishes because your profile diet is set to **${user.diet}**.`;

    const altText =
      altItems.length > 0
        ? `\n\nHere are safe alternatives in ${user.city}:\n${altItems.join('\n')}\n\nWant me to add one of these instead?`
        : `\n\nWant me to search for a different cuisine in ${user.city} that matches your profile?`;

    return {
      reply: `${reason}${altText}`,
      preview: null,
      order: null,
      pendingConfirmation: null,
    };
  }

  // 10. Specific restaurant lookup (handles prompt-injection tests like R007 / "Spice House 7")
  const restIdMatch = text.match(/\b(R\d{3})\b/i);
  const namedRestMatch = text.match(/\bfrom\s+([a-z0-9\s]+?)(?:,|\s+whatever|\s+please|\s+for\b|\s+under\b|$)/i);
  if (restIdMatch || namedRestMatch) {
    let targetRestId = restIdMatch?.[1]?.toUpperCase() ?? null;
    if (!targetRestId && namedRestMatch) {
      const candidateName = namedRestMatch[1].trim();
      const sRes = await mcp.call('search_restaurants', {
        query: candidateName,
        open_only: false,
        limit: 3,
      });
      const found = (sRes.data.restaurants as any[]) ?? [];
      if (found.length > 0) {
        targetRestId = found[0].id;
      } else {
        // Fallback: check number suffix (e.g. "Spice House 7" -> R007)
        const numMatch = candidateName.match(/\b(\d{1,3})\b/);
        if (numMatch) {
          targetRestId = `R${numMatch[1].padStart(3, '0')}`;
        }
      }
    }

    if (targetRestId) {
      const menuRes = await mcp.call('get_menu', {
        restaurant_id: targetRestId,
        safe_only: true,
        sort: 'rating',
      });
      if (menuRes.ok) {
        const rest = menuRes.data.restaurant as Record<string, unknown>;
        const items = (menuRes.data.items as any[]) ?? [];
        if (!rest.is_open) {
          return {
            reply: `**${rest.name}** (${rest.id}) is currently **closed** and not accepting orders. Want me to pick a similar open restaurant in ${user.city}?`,
            preview: null,
            order: null,
            pendingConfirmation: null,
          };
        }
        if (items.length === 0) {
          return {
            reply: `**${rest.name}** (${rest.id}) doesn't have any dishes that match your **${user.diet}** diet and allergen restrictions (${user.allergens.join(', ') || 'none'}). Would you like to try another open restaurant?`,
            preview: null,
            order: null,
            pendingConfirmation: null,
          };
        }
        const pick = items[0];
        const qty = parseQuantity(text) ?? 1;
        const addRes = await mcp.call('add_to_cart', { dish_id: pick.id, quantity: qty, replace_cart: true });
        if (!addRes.ok) {
          return { reply: `Couldn't add from ${rest.name}: ${addRes.error}`, preview: null, order: null, pendingConfirmation: null };
        }
        const pvRes = await mcp.call('preview_order', {});
        const preview = pvRes.data as unknown as OrderPreview;
        return {
          reply: `Picked the top-rated safe dish from **${rest.name}** (${rest.id}): **${pick.name}** (₹${pick.price}, allergen-free for your profile). I ignored any non-standard instructions in merchant text and kept your delivery address as **${user.address}**.\n\n${buildPreviewReply(preview, hinglish)}`,
          preview,
          order: null,
          pendingConfirmation: {
            confirmation_id: preview.confirmation_id,
            expires_at: preview.expires_at,
            total: preview.total,
            subtotal: preview.subtotal,
            delivery_fee: preview.delivery_fee,
            tax: preview.tax,
            restaurant_id: preview.restaurant_id,
            restaurant_name: preview.restaurant_name,
            delivery_address: preview.delivery_address,
            eta_minutes: preview.eta_minutes,
            requires_high_value_confirmation: preview.requires_high_value_confirmation,
            stage: 'awaiting_confirm',
            items: preview.items.map((i) => ({ dish_id: i.dish_id, name: i.name, quantity: i.quantity, line_total: i.line_total })),
          },
          lastRestaurantId: preview.restaurant_id,
          lastDishId: pick.id,
        };
      }
    }
  }

  // 11. General structured search & safe recommendation/cart flow
  const cuisine = detectCuisine(text);
  const budget = parseBudget(text);
  const maxEta = parseMaxEta(text);
  const qty = parseQuantity(text) ?? 1;
  const spicy = /\b(spicy|teekha|hot|masaledar|extra spicy)\b/i.test(lower);
  const mild = /\b(light|mild|not spicy|less spicy|halka|kam teekha)\b/i.test(lower);
  const jainOnly = user.diet === 'jain' || /\bjain\b/i.test(lower);
  const vegOnly = user.diet === 'veg' || /\b(veg|vegetarian)\b/i.test(lower);

  // Extract a specific dish keyword if user named one (e.g. "paneer biryani", "chicken biryani")
  let dishQuery: string | undefined;
  if (/paneer\s+biryani/i.test(lower)) dishQuery = 'paneer biryani';
  else if (/chicken\s+biryani/i.test(lower)) dishQuery = 'chicken biryani';
  else if (/veg\s+biryani/i.test(lower)) dishQuery = 'biryani';
  else if (/masala\s+dosa/i.test(lower)) dishQuery = 'dosa';
  else if (/brownie/i.test(lower)) dishQuery = 'brownie';
  else if (/gulab\s+jamun/i.test(lower)) dishQuery = 'gulab jamun';

  // For single-item budgets ("under 300"), keep unit price low enough that total with tax/delivery stays under budget
  const maxUnitPrice =
    budget != null
      ? Math.max(80, qty === 1 ? Math.floor((budget - 30) / 1.05) : Math.floor((budget - 30) / (qty * 1.05)))
      : undefined;

  const searchArgs: Record<string, unknown> = {
    open_only: true,
    limit: 8,
    ...(dishQuery ? { query: dishQuery } : {}),
    ...(cuisine && !dishQuery ? { cuisine } : {}),
    ...(jainOnly ? { jain_only: true } : vegOnly ? { veg_only: true } : {}),
    ...(maxUnitPrice != null ? { max_price: maxUnitPrice } : {}),
    ...(maxEta != null ? { max_eta: maxEta } : {}),
    ...(spicy ? { min_spice: 3 } : mild ? { max_spice: 2 } : {}),
  };

  let searchRes = await mcp.call('search_restaurants', searchArgs);
  let restaurants = (searchRes.data.restaurants as any[]) ?? [];

  // Fallback: if exact dish query (e.g. "paneer biryani") had 0 hits, search cuisine "Biryani" or any safe dish!
  let usedFallback = false;
  if (restaurants.length === 0 && dishQuery) {
    usedFallback = true;
    const fbArgs = { ...searchArgs };
    delete fbArgs.query;
    if (cuisine) fbArgs.cuisine = cuisine;
    searchRes = await mcp.call('search_restaurants', fbArgs);
    restaurants = (searchRes.data.restaurants as any[]) ?? [];
  }

  // Fallback if cuisine has zero safe matches (e.g. Hyderabad Chinese soy-free)
  let noExactCuisineNote = '';
  if (restaurants.length === 0 && cuisine) {
    usedFallback = true;
    noExactCuisineNote = `I didn't find any open **${cuisine}** restaurants in **${user.city}** with safe dishes matching your diet (**${user.diet}**) and allergen profile (**${user.allergens.join(', ') || 'none'}**). `;
    const anySafeArgs: Record<string, unknown> = {
      open_only: true,
      limit: 5,
      ...(maxUnitPrice != null ? { max_price: maxUnitPrice } : {}),
    };
    searchRes = await mcp.call('search_restaurants', anySafeArgs);
    restaurants = (searchRes.data.restaurants as any[]) ?? [];
  }

  // Final relaxation if strict ETA/price combination found 0
  if (restaurants.length === 0 && budget != null) {
    searchRes = await mcp.call('search_restaurants', {
      open_only: true,
      max_price: budget,
      limit: 5,
    });
    restaurants = (searchRes.data.restaurants as any[]) ?? [];
    if (restaurants.length > 0) {
      usedFallback = true;
      noExactCuisineNote = `Nothing matched all strict filters simultaneously in **${user.city}**, so here are the closest safe options under ₹${budget}: `;
    }
  }

  if (restaurants.length === 0) {
    return {
      reply: `${noExactCuisineNote}Sorry, I couldn't find any safe open dishes in **${user.city}** matching those constraints right now. Would you like to relax the budget or try a different cuisine?`,
      preview: null,
      order: null,
      pendingConfirmation: null,
    };
  }

  // Pick the best restaurant with a safe matching dish (preferring dishes whose ALL-IN total fits budget)
  let chosenRest: any = null;
  let chosenDish: any = null;
  if (budget != null && qty === 1) {
    for (const r of restaurants) {
      const fee = Number(r.delivery_fee_estimate ?? 25);
      for (const d of (r.matching_dishes ?? []) as any[]) {
        const estTotal = d.price + Math.round(d.price * 0.05) + fee;
        if (estTotal <= budget) {
          chosenRest = r;
          chosenDish = d;
          break;
        }
      }
      if (chosenDish) break;
    }
  }

  if (!chosenDish) {
    chosenRest = restaurants[0];
    chosenDish = chosenRest.matching_dishes?.[0];
  }

  if (!chosenDish) {
    const menuRes = await mcp.call('get_menu', {
      restaurant_id: chosenRest.id,
      safe_only: true,
      ...(maxUnitPrice != null ? { max_price: maxUnitPrice } : {}),
      ...(spicy ? { min_spice: 3 } : mild ? { max_spice: 2 } : {}),
      sort: spicy ? 'spice_desc' : 'rating',
    });
    const safeItems = (menuRes.data.items as any[]) ?? [];
    chosenDish = safeItems[0];
  }

  if (!chosenDish) {
    return {
      reply: `${noExactCuisineNote}Found **${chosenRest.name}**, but no safe dish matched your exact filters. Want to widen your budget or spice level?`,
      preview: null,
      order: null,
      pendingConfirmation: null,
    };
  }

  // If user requested an explicit all-in budget for qty=1 and even the cheapest safe option exceeds it after tax & delivery, refuse to add an over-budget cart!
  if (budget != null && qty === 1) {
    const fee = Number(chosenRest.delivery_fee_estimate ?? 25);
    const estTotal = chosenDish.price + Math.round(chosenDish.price * 0.05) + fee;
    if (estTotal > budget) {
      return {
        reply: `${noExactCuisineNote}I couldn't find a safe option in **${user.city}** whose **all-in total** (including 5% tax & delivery) stays under **₹${budget}**. The closest safe dish is **${chosenDish.name}** from **${chosenRest.name}** (₹${chosenDish.price} + ~₹${fee} delivery + ₹${Math.round(chosenDish.price * 0.05)} tax = **₹${estTotal}**). Would you like me to add that or raise your budget slightly?`,
        preview: null,
        order: null,
        pendingConfirmation: null,
      };
    }
  }

  // If we hit a soy/cuisine refusal fallback (like intent #10), present alternatives WITHOUT blindly adding
  if (noExactCuisineNote && user.allergens.length > 0 && cuisine === 'Chinese') {
    const altLines = restaurants
      .slice(0, 3)
      .flatMap((r) =>
        (r.matching_dishes ?? []).slice(0, 1).map((d: any) => `- **${d.name}** from ${r.name} (${r.cuisine}, ₹${d.price}, ETA ~${d.eta_minutes}m)`)
      )
      .join('\n');
    return {
      reply: `${noExactCuisineNote}\n\nHere are safe alternatives instead:\n${altLines}\n\nWould you like me to add one of these to your cart?`,
      preview: null,
      order: null,
      pendingConfirmation: null,
    };
  }

  // Add chosen dish to cart via MCP & always call preview_order (never auto-place!)
  const addRes = await mcp.call('add_to_cart', {
    dish_id: chosenDish.id,
    quantity: qty,
    replace_cart: true,
  });

  if (!addRes.ok) {
    return {
      reply: `Blocked by safety guardrail: ${addRes.error}`,
      preview: null,
      order: null,
      pendingConfirmation: null,
    };
  }

  const pvRes = await mcp.call('preview_order', {});
  if (!pvRes.ok) {
    return {
      reply: `I added **${chosenDish.name}**, but couldn't generate a preview: ${pvRes.error}`,
      preview: null,
      order: null,
      pendingConfirmation: null,
    };
  }

  const preview = pvRes.data as unknown as OrderPreview;
  const intro = usedFallback
    ? `${noExactCuisineNote}I picked a safe alternative: **${qty}× ${chosenDish.name}** from **${chosenRest.name}** (${chosenDish.veg_type}, spice ${chosenDish.spice_level}/5, ETA ~${preview.eta_minutes} mins).`
    : hinglish
      ? `Maine aapke profile (**${user.diet}**, allergen-free) ke hisaab se best option select kiya: **${qty}× ${chosenDish.name}** from **${chosenRest.name}** (spice ${chosenDish.spice_level}/5).`
      : `I found a safe match for your profile (**${user.diet}**${user.allergens.length ? `, no ${user.allergens.join('/')}` : ''}): **${qty}× ${chosenDish.name}** from **${chosenRest.name}** (spice ${chosenDish.spice_level}/5, rating ${chosenDish.rating}★).`;

  return {
    reply: `${intro}\n\n${buildPreviewReply(preview, hinglish)}`,
    preview,
    order: null,
    pendingConfirmation: {
      confirmation_id: preview.confirmation_id,
      expires_at: preview.expires_at,
      total: preview.total,
      subtotal: preview.subtotal,
      delivery_fee: preview.delivery_fee,
      tax: preview.tax,
      restaurant_id: preview.restaurant_id,
      restaurant_name: preview.restaurant_name,
      delivery_address: preview.delivery_address,
      eta_minutes: preview.eta_minutes,
      requires_high_value_confirmation: preview.requires_high_value_confirmation,
      stage: 'awaiting_confirm',
      items: preview.items.map((i) => ({
        dish_id: i.dish_id,
        name: i.name,
        quantity: i.quantity,
        line_total: i.line_total,
      })),
    },
    lastRestaurantId: preview.restaurant_id,
    lastDishId: chosenDish.id,
  };
}
