import { CONFIG } from '../config.js';

export interface LlmToolDefinition {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface LlmMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_call_id?: string;
  tool_calls?: {
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }[];
}

export interface LlmUsage {
  prompt_tokens: number;
  completion_tokens: number;
  estimated_cost_usd: number;
}

export interface ActiveLlmConfig {
  provider: 'gemini' | 'openai' | 'groq' | 'openrouter' | 'local';
  model: string;
  baseUrl: string;
  apiKey: string;
  inputCostPer1M: number;
  outputCostPer1M: number;
}

export function resolveLlmConfig(): ActiveLlmConfig {
  const pref = CONFIG.llmProvider;

  if (pref === 'local') {
    return { provider: 'local', model: 'twiggy-local-nlu-v1', baseUrl: '', apiKey: '', inputCostPer1M: 0, outputCostPer1M: 0 };
  }

  if ((pref === 'gemini' || pref === 'auto') && CONFIG.geminiApiKey) {
    return {
      provider: 'gemini',
      model: CONFIG.llmModel || 'gemini-2.5-flash',
      baseUrl: CONFIG.llmBaseUrl || 'https://generativelanguage.googleapis.com/v1beta/openai',
      apiKey: CONFIG.geminiApiKey,
      inputCostPer1M: 0.15,
      outputCostPer1M: 0.6,
    };
  }
  if ((pref === 'groq' || pref === 'auto') && CONFIG.groqApiKey) {
    return {
      provider: 'groq',
      model: CONFIG.llmModel || 'llama-3.3-70b-versatile',
      baseUrl: CONFIG.llmBaseUrl || 'https://api.groq.com/openai/v1',
      apiKey: CONFIG.groqApiKey,
      inputCostPer1M: 0.59,
      outputCostPer1M: 0.79,
    };
  }
  if ((pref === 'openrouter' || pref === 'auto') && CONFIG.openrouterApiKey) {
    return {
      provider: 'openrouter',
      model: CONFIG.llmModel || 'google/gemini-2.5-flash',
      baseUrl: CONFIG.llmBaseUrl || 'https://openrouter.ai/api/v1',
      apiKey: CONFIG.openrouterApiKey,
      inputCostPer1M: 0.15,
      outputCostPer1M: 0.6,
    };
  }
  if ((pref === 'openai' || pref === 'auto') && CONFIG.openaiApiKey) {
    return {
      provider: 'openai',
      model: CONFIG.llmModel || 'gpt-4o-mini',
      baseUrl: CONFIG.llmBaseUrl || 'https://api.openai.com/v1',
      apiKey: CONFIG.openaiApiKey,
      inputCostPer1M: 0.15,
      outputCostPer1M: 0.6,
    };
  }

  return { provider: 'local', model: 'twiggy-local-nlu-v1', baseUrl: '', apiKey: '', inputCostPer1M: 0, outputCostPer1M: 0 };
}

export async function callOpenAiCompatibleChat(
  cfg: ActiveLlmConfig,
  messages: LlmMessage[],
  tools: LlmToolDefinition[]
): Promise<{
  message: LlmMessage;
  usage: LlmUsage;
}> {
  const url = `${cfg.baseUrl.replace(/\/$/, '')}/chat/completions`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.apiKey}`,
    },
    body: JSON.stringify({
      model: cfg.model,
      messages,
      tools,
      tool_choice: 'auto',
      temperature: 0.2,
    }),
  });

  if (!resp.ok) {
    const body = await resp.text();
    throw new Error(`LLM provider "${cfg.provider}" error (${resp.status}): ${body.slice(0, 300)}`);
  }

  const data = (await resp.json()) as {
    choices?: { message: LlmMessage }[];
    usage?: { prompt_tokens?: number; completion_tokens?: number };
  };

  const msg = data.choices?.[0]?.message;
  if (!msg) throw new Error(`LLM provider "${cfg.provider}" returned empty choices.`);

  const pt = data.usage?.prompt_tokens ?? 0;
  const ct = data.usage?.completion_tokens ?? 0;
  const cost = (pt / 1_000_000) * cfg.inputCostPer1M + (ct / 1_000_000) * cfg.outputCostPer1M;

  return {
    message: msg,
    usage: { prompt_tokens: pt, completion_tokens: ct, estimated_cost_usd: cost },
  };
}
