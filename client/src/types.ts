export type Diet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export type VegType = 'veg' | 'egg' | 'nonveg';
export type OrderStatus =
  | 'PLACED'
  | 'ACCEPTED'
  | 'PREPARING'
  | 'OUT_FOR_DELIVERY'
  | 'DELIVERED'
  | 'CANCELLED';

export interface UserProfile {
  id: string;
  email: string;
  name: string;
  address: string;
  city: string;
  lat: number;
  lng: number;
  diet: Diet;
  allergens: string[];
  default_budget: number;
  is_eval: boolean;
}

export interface CityInfo {
  name: string;
  lat: number;
  lng: number;
  defaultAddress: string;
  weather: string;
  tempC: number;
}

export interface DishSummary {
  id: string;
  restaurant_id?: string;
  name: string;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  eta_minutes: number;
  rating: number;
  safe_for_user?: boolean;
  diet_compatible?: boolean;
  allergen_safe?: boolean;
  conflicting_allergens?: string[];
  safety_note?: string | null;
}

export interface RestaurantCard {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  merchant_text_sanitized?: boolean;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
  distance_km: number;
  eta_minutes: number;
  delivery_fee_estimate: number;
  min_dish_price: number | null;
  safe_dish_count: number;
  matching_dishes: DishSummary[];
}

export interface CartItem {
  dish_id: string;
  restaurant_id: string;
  restaurant_name: string;
  name: string;
  quantity: number;
  unit_price: number;
  line_total: number;
  veg_type: VegType;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  prep_minutes: number;
}

export interface Cart {
  restaurant_id: string | null;
  restaurant_name: string | null;
  restaurant_is_open: boolean | null;
  items: CartItem[];
  item_count: number;
  subtotal: number;
  delivery_fee: number;
  tax: number;
  total: number;
  distance_km: number | null;
  eta_minutes: number | null;
  exceeds_budget: boolean;
  user_budget: number;
  requires_high_value_confirmation: boolean;
}

export interface OrderPreview {
  confirmation_id: string;
  expires_at: string;
  restaurant_id: string;
  restaurant_name: string;
  items: {
    dish_id: string;
    name: string;
    quantity: number;
    unit_price: number;
    line_total: number;
  }[];
  subtotal: number;
  delivery_fee: number;
  tax: number;
  total: number;
  delivery_address: string;
  eta_minutes: number;
  exceeds_budget: boolean;
  user_budget: number;
  requires_high_value_confirmation: boolean;
  high_value_threshold: number;
  warnings: string[];
}

export interface Order {
  id: string;
  restaurant_id: string;
  restaurant_name: string;
  status: OrderStatus;
  items: {
    dish_id: string;
    name: string;
    quantity: number;
    unit_price: number;
    line_total: number;
  }[];
  subtotal: number;
  delivery_fee: number;
  tax: number;
  total: number;
  delivery_address: string;
  eta_minutes: number;
  created_at: string;
  updated_at: string;
  cancelled_reason: string | null;
  timeline: { status: OrderStatus; timestamp: string; note: string }[];
  can_cancel: boolean;
}

export interface ToolTraceEntry {
  tool: string;
  args: Record<string, unknown>;
  result_summary: string;
  status: 'ok' | 'blocked' | 'error';
  duration_ms: number;
}

export interface PendingConfirmationState {
  confirmation_id: string;
  expires_at: string;
  total: number;
  restaurant_name: string;
  requires_high_value_confirmation: boolean;
  stage: 'awaiting_confirm' | 'awaiting_high_value_confirm';
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  tool_trace?: ToolTraceEntry[];
  preview?: OrderPreview | null;
  order?: Order | null;
  created_at: string;
}

export interface UsualSuggestion {
  restaurant_id: string;
  restaurant_name: string;
  is_open: boolean;
  dish_id: string;
  dish_name: string;
  unit_price: number;
  order_count: number;
}

export interface SuggestionsResponse {
  slot: string;
  city: string;
  weather: string;
  temp_c: number;
  greeting: string;
  prompts: string[];
  usuals: UsualSuggestion[];
}

export interface GroupOrder {
  code: string;
  title: string;
  host_name: string;
  host_user_id: string;
  restaurant_id: string;
  restaurant_name: string;
  restaurant_is_open: boolean;
  status: 'OPEN' | 'CHECKED_OUT' | 'CLOSED';
  items: {
    id: string;
    participant_name: string;
    dish_id: string;
    dish_name: string;
    unit_price: number;
    quantity: number;
    line_total: number;
    allergens: string[];
    veg_type: string;
  }[];
  total: number;
  participants: string[];
}
