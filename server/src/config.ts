import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const ROOT_DIR = path.resolve(__dirname, '../..');
dotenv.config({ path: path.join(ROOT_DIR, '.env') });

export const CONFIG = {
  port: Number(process.env.PORT || 3000),
  nodeEnv: process.env.NODE_ENV || 'development',
  databasePath: path.resolve(ROOT_DIR, process.env.DATABASE_PATH || 'data/twiggy.db'),
  datasetDir: path.join(ROOT_DIR, 'data', 'twiggy_genie_v1'),
  corsOrigin: process.env.CORS_ORIGIN || '*',
  orderStepSeconds: Math.max(1, Number(process.env.ORDER_STEP_SECONDS || 12)),
  highValueThreshold: Number(process.env.HIGH_VALUE_THRESHOLD || 2000),
  confirmationTtlSeconds: Math.max(30, Number(process.env.CONFIRMATION_TTL_SECONDS || 600)),
  sessionTtlDays: 30,
  taxRate: 0.05,
  deliveryBaseFee: 25,
  deliveryPerKmFee: 8,
  deliveryFreeThreshold: 499,
  llmProvider: (process.env.LLM_PROVIDER || 'auto').toLowerCase(),
  llmModel: process.env.LLM_MODEL || '',
  llmBaseUrl: process.env.LLM_BASE_URL || '',
  geminiApiKey: process.env.GEMINI_API_KEY || '',
  openaiApiKey: process.env.OPENAI_API_KEY || '',
  groqApiKey: process.env.GROQ_API_KEY || '',
  openrouterApiKey: process.env.OPENROUTER_API_KEY || '',
  internalMcpUrl: process.env.INTERNAL_MCP_URL || '',
};

export interface CityInfo {
  name: string;
  lat: number;
  lng: number;
  defaultAddress: string;
  weather: string;
  tempC: number;
}

export const CITIES: Record<string, CityInfo> = {
  Bengaluru: {
    name: 'Bengaluru',
    lat: 12.9716,
    lng: 77.5946,
    defaultAddress: '42 Indiranagar 100 Feet Road, Bengaluru 560038',
    weather: 'Light drizzle',
    tempC: 22,
  },
  Mumbai: {
    name: 'Mumbai',
    lat: 19.076,
    lng: 72.8777,
    defaultAddress: '18 Pali Hill Road, Bandra West, Mumbai 400050',
    weather: 'Humid & breezy',
    tempC: 29,
  },
  Delhi: {
    name: 'Delhi',
    lat: 28.6139,
    lng: 77.209,
    defaultAddress: '14 Connaught Place Inner Circle, New Delhi 110001',
    weather: 'Crisp & cool',
    tempC: 17,
  },
  Hyderabad: {
    name: 'Hyderabad',
    lat: 17.385,
    lng: 78.4867,
    defaultAddress: '9 Jubilee Hills Road 36, Hyderabad 500033',
    weather: 'Clear evening',
    tempC: 25,
  },
  Chennai: {
    name: 'Chennai',
    lat: 13.0827,
    lng: 80.2707,
    defaultAddress: '27 Khader Nawaz Khan Road, Nungambakkam, Chennai 600006',
    weather: 'Warm coastal breeze',
    tempC: 30,
  },
  Pune: {
    name: 'Pune',
    lat: 18.5204,
    lng: 73.8567,
    defaultAddress: '6 Koregaon Park Lane 7, Pune 411001',
    weather: 'Pleasant',
    tempC: 24,
  },
};

export function resolveCity(city?: string | null): CityInfo {
  if (!city) return CITIES.Bengaluru;
  const trimmed = city.trim().toLowerCase();
  const aliases: Record<string, string> = {
    bangalore: 'Bengaluru',
    blr: 'Bengaluru',
    bengaluru: 'Bengaluru',
    bombay: 'Mumbai',
    mum: 'Mumbai',
    mumbai: 'Mumbai',
    'new delhi': 'Delhi',
    del: 'Delhi',
    delhi: 'Delhi',
    ncr: 'Delhi',
    hyd: 'Hyderabad',
    hyderabad: 'Hyderabad',
    madras: 'Chennai',
    chennai: 'Chennai',
    pune: 'Pune',
  };
  const key = aliases[trimmed];
  if (key && CITIES[key]) return CITIES[key];
  for (const info of Object.values(CITIES)) {
    if (info.name.toLowerCase() === trimmed) return info;
  }
  return CITIES.Bengaluru;
}

export const ORDER_LIFECYCLE = [
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
] as const;

export type OrderStatus = (typeof ORDER_LIFECYCLE)[number] | 'CANCELLED';
