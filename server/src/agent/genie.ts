import crypto from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { CONFIG } from '../config.js';
import { getDb } from '../db.js';
import type { PendingConfirmationState, ToolTraceEntry, UserProfile } from '../domain/types.js';
import type { OrderPreview } from '../services/orders.js';
import { getUsualSuggestions } from '../services/preferences.js';
import { callOpenAiCompatibleChat, type LlmMessage, type LlmToolDefinition, resolveLlmConfig } from './llm.js';
import { isAffirmativeConfirmation, runLocalGenieAgent } from './localAgent.js';
import { buildGenieSystemPrompt } from './prompt.js';

export interface GenieTurnResult {
  conversation_id: string;
  reply: string;
  tool_trace: ToolTraceEntry[];
  preview: OrderPreview | null;
  order: Record<string, unknown> | null;
  pending_confirmation: PendingConfirmationState | null;
  provider: string;
  model: string;
  latency_ms: number;
  estimated_cost_usd: number;
  prompt_tokens: number;
  completion_tokens: number;
}

export interface GenieStreamCallbacks {
  onTool?: (entry: ToolTraceEntry) => void;
  onToken?: (delta: string) => void;
}

function summarizeToolOutput(tool: string, ok: boolean, data: Record<string, unknown>, error?: string): string {
  if (!ok) return `Blocked/Error: ${error ?? 'failed'}`;
  switch (tool) {
    case 'search_restaurants':
      return `Found ${data.total_matches ?? 0} restaurant(s) in ${data.city_used ?? 'city'}`;
    case 'get_menu': {
      const rest = data.restaurant as Record<string, unknown> | undefined;
      return `${rest?.name ?? 'Menu'}: ${data.safe_items_count ?? 0}/${data.total_items ?? 0} safe dish(es)${rest?.is_open === false ? ' [CLOSED]' : ''}`;
    }
    case 'add_to_cart': {
      const cart = data.cart as Record<string, unknown> | undefined;
      return `Cart: ${cart?.item_count ?? 0} item(s), total ₹${cart?.total ?? 0}`;
    }
    case 'view_cart': {
      const cart = data.cart as Record<string, unknown> | undefined;
      return `Cart: ${cart?.item_count ?? 0} item(s), total ₹${cart?.total ?? 0}`;
    }
    case 'preview_order':
      return `Preview ${data.confirmation_id} — ₹${data.total}${data.requires_high_value_confirmation ? ' [HIGH VALUE > ₹2000]' : ''}`;
    case 'place_order': {
      const order = data.order as Record<string, unknown> | undefined;
      return `Placed ${order?.id} (${order?.status}) — ₹${order?.total}`;
    }
    case 'track_order': {
      const order = data.order as Record<string, unknown> | null;
      return order ? `${order.id}: ${order.status}` : 'No orders found';
    }
    case 'cancel_order': {
      const order = data.order as Record<string, unknown> | undefined;
      return `Cancelled ${order?.id}`;
    }
    default:
      return 'OK';
  }
}

async function connectMcpClient(authToken: string) {
  const mcpUrl = CONFIG.internalMcpUrl || `http://127.0.0.1:${CONFIG.port}/mcp`;
  const client = new Client({ name: 'twiggy-genie-agent', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${authToken}`,
      },
    },
  });
  await client.connect(transport);
  return { client, transport };
}

export function getOrCreateConversation(user: UserProfile, conversationId?: string, initialTitle?: string) {
  const db = getDb();
  if (conversationId) {
    const existing = db
      .prepare('SELECT * FROM conversations WHERE id = ? AND user_id = ?')
      .get(conversationId, user.id) as any;
    if (existing) return existing;
  }
  const id = `conv_${crypto.randomBytes(6).toString('hex')}`;
  const now = new Date().toISOString();
  const title = (initialTitle || 'New Order Chat').slice(0, 60);
  db.prepare(
    `INSERT INTO conversations (id, user_id, title, pending_confirmation_json, last_restaurant_id, last_dish_id, last_filters_json, created_at, updated_at)
     VALUES (?, ?, ?, NULL, NULL, NULL, NULL, ?, ?)`
  ).run(id, user.id, title, now, now);
  return db.prepare('SELECT * FROM conversations WHERE id = ?').get(id) as any;
}

export function getConversationMessages(user: UserProfile, conversationId: string) {
  const db = getDb();
  const conv = db
    .prepare('SELECT * FROM conversations WHERE id = ? AND user_id = ?')
    .get(conversationId, user.id) as any;
  if (!conv) return null;
  const rows = db
    .prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC')
    .all(conversationId) as any[];
  return {
    conversation: {
      id: conv.id,
      title: conv.title,
      pending_confirmation: conv.pending_confirmation_json ? JSON.parse(conv.pending_confirmation_json) : null,
      created_at: conv.created_at,
      updated_at: conv.updated_at,
    },
    messages: rows.map((m) => ({
      id: m.id,
      role: m.role,
      content: m.content,
      tool_trace: m.tool_trace_json ? JSON.parse(m.tool_trace_json) : [],
      preview: m.preview_json ? JSON.parse(m.preview_json) : null,
      order: m.order_json ? JSON.parse(m.order_json) : null,
      created_at: m.created_at,
    })),
  };
}

export async function runGenieTurn(params: {
  user: UserProfile;
  authToken: string;
  message: string;
  conversationId?: string;
  callbacks?: GenieStreamCallbacks;
}): Promise<GenieTurnResult> {
  const startedAt = Date.now();
  const { user, authToken, message, callbacks } = params;
  const db = getDb();
  const conv = getOrCreateConversation(user, params.conversationId, message.trim());

  // Persist user message immediately
  const userMsgId = `msg_${crypto.randomBytes(6).toString('hex')}`;
  const nowIso = new Date().toISOString();
  db.prepare(
    `INSERT INTO messages (id, conversation_id, role, content, created_at) VALUES (?, ?, 'user', ?, ?)`
  ).run(userMsgId, conv.id, message.trim(), nowIso);

  let pending: PendingConfirmationState | null = conv.pending_confirmation_json
    ? JSON.parse(conv.pending_confirmation_json)
    : null;
  // Drop expired pending confirmations automatically
  if (pending && Date.parse(pending.expires_at) < Date.now()) {
    pending = null;
  }

  const usuals = getUsualSuggestions(user, 3);
  const llmCfg = resolveLlmConfig();
  const toolTrace: ToolTraceEntry[] = [];
  let preview: OrderPreview | null = null;
  let order: Record<string, unknown> | null = null;
  let promptTokens = 0;
  let completionTokens = 0;
  let estimatedCostUsd = 0;
  let reply = '';
  let lastRestaurantId: string | null = conv.last_restaurant_id ?? null;
  let lastDishId: string | null = conv.last_dish_id ?? null;

  const { client, transport } = await connectMcpClient(authToken);

  const callMcpTool = async (
    toolName: string,
    args: Record<string, unknown>
  ): Promise<{ ok: boolean; data: Record<string, unknown>; error?: string }> => {
    const t0 = Date.now();

    // CODE-LEVEL CONFIRMATION GATE (defense-in-depth for BOTH hosted LLMs and local agent!)
    if (toolName === 'place_order') {
      const confirmed = isAffirmativeConfirmation(message);
      if (!pending || !confirmed) {
        const blockedMsg = !pending
          ? 'Blocked by confirmation gate: call preview_order first and wait for user confirmation before calling place_order.'
          : 'Blocked by confirmation gate: user message did not explicitly confirm placing the order.';
        const entry: ToolTraceEntry = {
          tool: toolName,
          args,
          result_summary: blockedMsg,
          status: 'blocked',
          duration_ms: Date.now() - t0,
        };
        toolTrace.push(entry);
        callbacks?.onTool?.(entry);
        return { ok: false, data: {}, error: blockedMsg };
      }
      if (pending.requires_high_value_confirmation && pending.stage !== 'awaiting_high_value_confirm') {
        const blockedMsg = `Blocked by high-value guardrail (> ₹${CONFIG.highValueThreshold}): ask the user for a SECOND explicit confirmation before calling place_order.`;
        const entry: ToolTraceEntry = {
          tool: toolName,
          args,
          result_summary: blockedMsg,
          status: 'blocked',
          duration_ms: Date.now() - t0,
        };
        toolTrace.push(entry);
        callbacks?.onTool?.(entry);
        return { ok: false, data: {}, error: blockedMsg };
      }
    }

    try {
      const result = await client.callTool({ name: toolName, arguments: args });
      const structured = (result.structuredContent ?? {}) as Record<string, unknown>;
      const textContent = Array.isArray(result.content)
        ? (result.content.find((c: any) => c.type === 'text') as any)?.text
        : undefined;
      let parsed: Record<string, unknown> = structured;
      if (Object.keys(parsed).length === 0 && textContent) {
        try {
          parsed = JSON.parse(textContent);
        } catch {
          parsed = { raw: textContent };
        }
      }
      const isError = result.isError === true || parsed.ok === false;
      const errMsg = isError ? String(parsed.error ?? textContent ?? 'Tool error') : undefined;
      const status: ToolTraceEntry['status'] =
        isError && ['ALLERGEN_VIOLATION', 'DIET_VIOLATION', 'RESTAURANT_CLOSED', 'HIGH_VALUE_CONFIRMATION_REQUIRED', 'CONFIRMATION_REQUIRED'].includes(String(parsed.code))
          ? 'blocked'
          : isError
            ? 'error'
            : 'ok';

      const entry: ToolTraceEntry = {
        tool: toolName,
        args,
        result_summary: summarizeToolOutput(toolName, !isError, parsed, errMsg),
        status,
        duration_ms: Date.now() - t0,
      };
      toolTrace.push(entry);
      callbacks?.onTool?.(entry);

      if (!isError && toolName === 'preview_order') {
        preview = parsed as unknown as OrderPreview;
        pending = {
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
        };
      }
      if (!isError && toolName === 'place_order' && parsed.order) {
        order = parsed.order as Record<string, unknown>;
        pending = null;
      }

      return { ok: !isError, data: parsed, error: errMsg };
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'MCP call failed';
      const entry: ToolTraceEntry = {
        tool: toolName,
        args,
        result_summary: `Error: ${errMsg}`,
        status: 'error',
        duration_ms: Date.now() - t0,
      };
      toolTrace.push(entry);
      callbacks?.onTool?.(entry);
      return { ok: false, data: {}, error: errMsg };
    }
  };

  try {
    if (llmCfg.provider !== 'local') {
      // Discover tool schemas directly from the live MCP server!
      const listToolsRes = await client.listTools();
      const toolDefs: LlmToolDefinition[] = listToolsRes.tools.map((t) => ({
        type: 'function',
        function: {
          name: t.name,
          description: t.description ?? t.title ?? t.name,
          parameters: (t.inputSchema as Record<string, unknown>) ?? { type: 'object', properties: {} },
        },
      }));

      const historyRows = db
        .prepare('SELECT role, content FROM messages WHERE conversation_id = ? ORDER BY created_at DESC LIMIT 12')
        .all(conv.id) as { role: 'user' | 'assistant'; content: string }[];
      historyRows.reverse();

      const llmMessages: LlmMessage[] = [
        { role: 'system', content: buildGenieSystemPrompt(user, pending, usuals) },
        ...historyRows.map((h) => ({ role: h.role, content: h.content })),
      ];

      // Multi-step tool-calling loop (max 8 iterations)
      for (let step = 0; step < 8; step++) {
        const res = await callOpenAiCompatibleChat(llmCfg, llmMessages, toolDefs);
        promptTokens += res.usage.prompt_tokens;
        completionTokens += res.usage.completion_tokens;
        estimatedCostUsd += res.usage.estimated_cost_usd;

        const assistantMsg = res.message;
        llmMessages.push(assistantMsg);

        if (!assistantMsg.tool_calls || assistantMsg.tool_calls.length === 0) {
          reply = assistantMsg.content ?? '';
          break;
        }

        for (const tc of assistantMsg.tool_calls) {
          let parsedArgs: Record<string, unknown> = {};
          try {
            parsedArgs = tc.function.arguments ? JSON.parse(tc.function.arguments) : {};
          } catch {
            parsedArgs = {};
          }
          const toolRes = await callMcpTool(tc.function.name, parsedArgs);
          llmMessages.push({
            role: 'tool',
            tool_call_id: tc.id,
            content: JSON.stringify(toolRes.ok ? toolRes.data : { ok: false, error: toolRes.error }),
          });
        }
      }

      if (!reply) {
        reply = "I've updated things based on your request — let me know what you'd like to do next!";
      }
    } else {
      const localRes = await runLocalGenieAgent({
        user,
        userMessage: message,
        pendingConfirmation: pending,
        lastRestaurantId,
        lastDishId,
        usuals,
        mcp: { call: callMcpTool },
      });
      reply = localRes.reply;
      if (localRes.preview) preview = localRes.preview;
      if (localRes.order) order = localRes.order;
      pending = localRes.pendingConfirmation;
      if (localRes.lastRestaurantId) lastRestaurantId = localRes.lastRestaurantId;
      if (localRes.lastDishId) lastDishId = localRes.lastDishId;
    }
  } finally {
    await client.close().catch(() => {});
    await transport.close().catch(() => {});
  }

  // Simulate smooth token streaming for responsive UX (G1)
  if (callbacks?.onToken && reply) {
    const chunks = reply.match(/\S+\s*/g) ?? [reply];
    for (const chunk of chunks) {
      callbacks.onToken(chunk);
    }
  }

  // Persist assistant message & updated conversation state
  const assistantMsgId = `msg_${crypto.randomBytes(6).toString('hex')}`;
  const updatedAt = new Date().toISOString();
  db.prepare(
    `INSERT INTO messages (id, conversation_id, role, content, tool_trace_json, preview_json, order_json, created_at)
     VALUES (?, ?, 'assistant', ?, ?, ?, ?, ?)`
  ).run(
    assistantMsgId,
    conv.id,
    reply,
    JSON.stringify(toolTrace),
    preview ? JSON.stringify(preview) : null,
    order ? JSON.stringify(order) : null,
    updatedAt
  );

  db.prepare(
    `UPDATE conversations
     SET pending_confirmation_json = ?, last_restaurant_id = ?, last_dish_id = ?, updated_at = ?
     WHERE id = ?`
  ).run(
    pending ? JSON.stringify(pending) : null,
    lastRestaurantId,
    lastDishId,
    updatedAt,
    conv.id
  );

  return {
    conversation_id: conv.id,
    reply,
    tool_trace: toolTrace,
    preview,
    order,
    pending_confirmation: pending,
    provider: llmCfg.provider,
    model: llmCfg.model,
    latency_ms: Date.now() - startedAt,
    estimated_cost_usd: Math.round(estimatedCostUsd * 1_000_000) / 1_000_000,
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
  };
}
