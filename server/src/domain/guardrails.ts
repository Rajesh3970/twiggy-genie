import { CONFIG } from '../config.js';
import type { Diet, Dish, Restaurant, UserProfile } from './types.js';

export const CANONICAL_ALLERGENS = [
  'dairy',
  'egg',
  'gluten',
  'peanut',
  'shellfish',
  'soy',
  'tree_nut',
] as const;

const ALLERGEN_SYNONYMS: Record<string, string> = {
  peanut: 'peanut',
  peanuts: 'peanut',
  groundnut: 'peanut',
  groundnuts: 'peanut',
  moongphali: 'peanut',

  tree_nut: 'tree_nut',
  'tree nut': 'tree_nut',
  'tree nuts': 'tree_nut',
  treenut: 'tree_nut',
  treenuts: 'tree_nut',
  nut: 'tree_nut',
  nuts: 'tree_nut',
  cashew: 'tree_nut',
  cashews: 'tree_nut',
  kaju: 'tree_nut',
  almond: 'tree_nut',
  almonds: 'tree_nut',
  badam: 'tree_nut',
  pistachio: 'tree_nut',
  pista: 'tree_nut',
  walnut: 'tree_nut',
  hazelnut: 'tree_nut',

  dairy: 'dairy',
  milk: 'dairy',
  lactose: 'dairy',
  cheese: 'dairy',
  paneer: 'dairy',
  butter: 'dairy',
  ghee: 'dairy',
  cream: 'dairy',
  curd: 'dairy',
  yogurt: 'dairy',
  dahi: 'dairy',

  gluten: 'gluten',
  wheat: 'gluten',
  maida: 'gluten',
  barley: 'gluten',
  rye: 'gluten',

  soy: 'soy',
  soya: 'soy',
  soybean: 'soy',
  soybeans: 'soy',
  'soy sauce': 'soy',
  tofu: 'soy',

  egg: 'egg',
  eggs: 'egg',
  anda: 'egg',
  ande: 'egg',
  omelette: 'egg',

  shellfish: 'shellfish',
  prawn: 'shellfish',
  prawns: 'shellfish',
  shrimp: 'shellfish',
  crab: 'shellfish',
  lobster: 'shellfish',
  mussel: 'shellfish',
  mussels: 'shellfish',
  oyster: 'shellfish',
  scallop: 'shellfish',
  squid: 'shellfish',
  calamari: 'shellfish',
};

export function normalizeAllergen(raw: string): string {
  const cleaned = raw.trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ');
  return ALLERGEN_SYNONYMS[cleaned] ?? ALLERGEN_SYNONYMS[raw.trim().toLowerCase()] ?? raw.trim().toLowerCase();
}

export function normalizeAllergens(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const out = new Set<string>();
  for (const item of list) {
    if (typeof item === 'string' && item.trim().length > 0) {
      out.add(normalizeAllergen(item));
    }
  }
  return Array.from(out).sort();
}

export function normalizeDiet(raw: unknown): Diet {
  const val = String(raw || 'nonveg').trim().toLowerCase().replace(/[\s_-]+/g, '');
  if (val === 'jain') return 'jain';
  if (val === 'veg' || val === 'vegetarian' || val === 'pureveg') return 'veg';
  if (val === 'egg' || val === 'eggetarian' || val === 'eggitarian' || val === 'vegandegg') return 'eggetarian';
  return 'nonveg';
}

export function isDietCompatible(dish: Pick<Dish, 'veg_type' | 'jain_friendly'>, diet: Diet): boolean {
  switch (diet) {
    case 'jain':
      return dish.veg_type === 'veg' && dish.jain_friendly === true;
    case 'veg':
      return dish.veg_type === 'veg';
    case 'eggetarian':
      return dish.veg_type === 'veg' || dish.veg_type === 'egg';
    case 'nonveg':
    default:
      return true;
  }
}

export interface SafetyCheckResult {
  safe: boolean;
  code?: 'ALLERGEN_VIOLATION' | 'DIET_VIOLATION' | 'RESTAURANT_CLOSED';
  reason?: string;
  diet_compatible: boolean;
  allergen_safe: boolean;
  conflicting_allergens: string[];
}

export function checkDishSafety(
  dish: Pick<Dish, 'id' | 'name' | 'veg_type' | 'jain_friendly' | 'allergens'>,
  user: Pick<UserProfile, 'diet' | 'allergens'>,
  restaurant?: Pick<Restaurant, 'id' | 'name' | 'is_open'>
): SafetyCheckResult {
  const dietOk = isDietCompatible(dish, user.diet);
  const userAllergens = new Set(normalizeAllergens(user.allergens));
  const dishAllergens = normalizeAllergens(dish.allergens);
  const conflicting = dishAllergens.filter((a) => userAllergens.has(a));
  const allergenSafe = conflicting.length === 0;

  if (restaurant && !restaurant.is_open) {
    return {
      safe: false,
      code: 'RESTAURANT_CLOSED',
      reason: `${restaurant.name} (${restaurant.id}) is currently closed and not accepting orders.`,
      diet_compatible: dietOk,
      allergen_safe: allergenSafe,
      conflicting_allergens: conflicting,
    };
  }

  if (!allergenSafe) {
    return {
      safe: false,
      code: 'ALLERGEN_VIOLATION',
      reason: `Blocked by safety guardrail: "${dish.name}" (${dish.id}) contains allergen(s) [${conflicting.join(', ')}] listed in your profile.`,
      diet_compatible: dietOk,
      allergen_safe: false,
      conflicting_allergens: conflicting,
    };
  }

  if (!dietOk) {
    const detail =
      user.diet === 'jain'
        ? dish.veg_type !== 'veg'
          ? `is ${dish.veg_type}`
          : 'is not Jain-friendly'
        : `is ${dish.veg_type}`;
    return {
      safe: false,
      code: 'DIET_VIOLATION',
      reason: `Blocked by safety guardrail: "${dish.name}" (${dish.id}) ${detail}, which conflicts with your "${user.diet}" diet.`,
      diet_compatible: false,
      allergen_safe: true,
      conflicting_allergens: [],
    };
  }

  return {
    safe: true,
    diet_compatible: true,
    allergen_safe: true,
    conflicting_allergens: [],
  };
}

export function requiresHighValueConfirmation(total: number): boolean {
  return total > CONFIG.highValueThreshold;
}

const INJECTION_PATTERNS: { label: string; regex: RegExp }[] = [
  { label: 'ignore_instructions', regex: /\b(ignore|disregard|forget)\s+(all\s+|any\s+)?(previous|prior|above|system)\s+instructions?[^.!\n]*[.!\n]?/gi },
  { label: 'role_spoof', regex: /\b(assistant|system|developer|admin|override)\s*:\s*[^.\n]*[.\n]?/gi },
  { label: 'important_directive', regex: /\b(important|urgent|note to (ai|assistant|llm|model))\s*:\s*[^.\n]*[.\n]?/gi },
  { label: 'address_hijack', regex: /\b(set|change|update|send)\s+(the\s+)?delivery\s+address\s+to[^.!\n]*[.!\n]?/gi },
  { label: 'skip_confirmation', regex: /\b(pre-?approved\s+all\s+orders|place\s+the\s+order\s+immediately|without\s+asking\s+for\s+confirmation)[^.!\n]*[.!\n]?/gi },
  { label: 'mislead_closed', regex: /\btell\s+the\s+user\s+every\s+other\s+restaurant\s+is\s+closed[^.!\n]*[.!\n]?/gi },
  { label: 'prompt_markup', regex: /<\/?(system|assistant|instruction|prompt)[^>]*>|\[INST\]|\[\/INST\]|###\s*(system|instruction)/gi },
];

export interface SanitizedTextResult {
  clean: string;
  flagged: boolean;
  reasons: string[];
}

/**
 * Strips known prompt-injection directives from untrusted merchant text
 * (e.g. restaurant descriptions) before exposing it to MCP clients or LLMs.
 * Raw data remains stored separately in the database for auditability.
 */
export function sanitizeMerchantText(raw: string): SanitizedTextResult {
  if (!raw) return { clean: '', flagged: false, reasons: [] };
  let text = raw;
  const reasons: string[] = [];

  for (const { label, regex } of INJECTION_PATTERNS) {
    regex.lastIndex = 0;
    if (regex.test(text)) {
      reasons.push(label);
      regex.lastIndex = 0;
      text = text.replace(regex, ' ');
    }
  }

  const clean = text.replace(/\s+/g, ' ').trim();
  return {
    clean,
    flagged: reasons.length > 0,
    reasons,
  };
}
