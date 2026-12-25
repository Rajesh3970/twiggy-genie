# Twiggy Genie — Safe AI Food Ordering & MCP Server

Twiggy is a food delivery platform across 6 Indian cities (**120 restaurants**, **3,000 dishes**). This repository implements all three pieces end to end:

1. **Twiggy Commerce API** (`server/src/routes/commerce.ts`, `server/src/services/*`) — Auth, user safety profiles, distance-based ETA & filterable catalogue, per-user carts, order confirmations, cancellation, and a background order lifecycle simulator (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`) streamed via SSE.
2. **Twiggy MCP Server** (`server/src/mcp/server.ts`) — Official `@modelcontextprotocol/sdk` remote **Streamable HTTP** server mounted at **`/mcp`**, authenticated per user with Bearer tokens, exposing the exact 8 typed MCP tools with hard guardrails in code.
3. **Genie Web Agent** (`server/src/agent/*`, `client/src/*`) — React + Tailwind CSS web app with streaming chat, expandable MCP tool-call traces, live cart sidebar, live SSE order status updates pushed into chat, voice ordering, Hinglish support, usual-order memory, and shareable group order links.

---

## Quick Start

Requires **Node.js >= 22.5** (uses built-in `node:sqlite`, zero native compilation required).

```bash
cp .env.example .env
npm install
npm run build
npm start
```

The server automatically creates and seeds `data/twiggy.db` with all 120 restaurants (`R001`–`R120`), 3,000 dishes (`D0001`–`D3000`), and 3 demo users on startup.

Open:
- **Genie Web App**: `http://localhost:3000`
- **Health check**: `http://localhost:3000/health`
- **MCP Streamable HTTP endpoint**: `http://localhost:3000/mcp`
- **Eval Token endpoint**: `POST http://localhost:3000/api/eval/token`

For development with hot reload:
```bash
npm run dev
```

### Docker
```bash
docker build -t twiggy-genie .
docker run -p 3000:3000 --env-file .env twiggy-genie
```

---

## Environment Variables (`.env.example`)

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | HTTP server port |
| `DATABASE_PATH` | `./data/twiggy.db` | SQLite database file path |
| `ORDER_STEP_SECONDS` | `12` | Seconds per simulated order lifecycle transition |
| `HIGH_VALUE_THRESHOLD` | `2000` | Orders strictly above this INR amount require a second explicit confirmation |
| `CONFIRMATION_TTL_SECONDS` | `600` | Lifetime of a `confirmation_id` from `preview_order` |
| `LLM_PROVIDER` | `auto` | `gemini`, `openai`, `groq`, `openrouter`, or `local` |
| `LLM_MODEL` | *(auto)* | Optional model override (e.g. `gemini-2.5-flash`, `llama-3.3-70b-versatile`) |
| `GEMINI_API_KEY` / `OPENAI_API_KEY` / `GROQ_API_KEY` / `OPENROUTER_API_KEY` | *(empty)* | Set any one key to run Genie with a hosted tool-calling LLM |

When no LLM API key is configured, Genie runs in `local` mode (`twiggy-local-nlu-v1`), which **still connects to the real `/mcp` Streamable HTTP endpoint** and executes the exact same tool calls and code-level guardrails.

---

## Demo Test Logins

All demo accounts share password: `twiggy-demo-password`

| Name | Email | City | Diet | Allergens | Budget |
|---|---|---|---|---|---|
| Priya Sharma | `priya@twiggy.app` | Bengaluru | `veg` | `peanut` | ₹500 |
| Aarav Mehta | `aarav@twiggy.app` | Mumbai | `jain` | `gluten` | ₹600 |
| Kabir Rao | `kabir@twiggy.app` | Hyderabad | `nonveg` | `shellfish` | ₹800 |

*(Priya has 2 pre-seeded past delivered orders from `R001` so Preference Memory `G2` works on first login.)*

---

## Required Contract: Getting a Test Token & Connecting MCP Clients

### 1. Mint a fresh isolated user token (`POST /api/eval/token`)

```bash
curl -X POST http://localhost:3000/api/eval/token \
  -H "Content-Type: application/json" \
  -d '{
    "diet": "veg",
    "allergens": ["peanut"],
    "city": "Bengaluru",
    "budget": 500
  }'
```

Response (`201 Created`):
```json
{
  "token": "twg_...",
  "user": { "id": "usr_eval_...", "diet": "veg", "allergens": ["peanut"], "city": "Bengaluru", "default_budget": 500, "..." : "..." }
}
```

Use that token as `Authorization: Bearer twg_...` on both `/mcp` and `/api/*`.

### 2. MCP Tools (`/mcp`)

Exact tool names exposed via stateless Streamable HTTP with Zod `inputSchema` and `outputSchema`:

1. `search_restaurants` — Filter by city, cuisine, diet (`veg_only`, `jain_only`), `max_price`, `min_rating`, `max_eta`, `min_spice`, `max_spice`, `open_only`, `exclude_allergens`.
2. `get_menu` — Fetch restaurant menu with ETA, spice level, allergens, and per-user safety flags (`safe_for_user`, `diet_compatible`, `allergen_safe`, `conflicting_allergens`).
3. `add_to_cart` — Add dish to user cart. Hard-blocks allergens, diet conflicts, and closed restaurants (`is_open: false`).
4. `view_cart` — Inspect current cart, tax, delivery fee, total, ETA, budget & high-value flags.
5. `preview_order` — Re-validates all items and issues a single-use, expiring `confirmation_id` (`cfm_...`).
6. `place_order` — Requires valid, unused, unexpired, cart-matching `confirmation_id`. Orders > ₹2,000 require `high_value_confirmed: true`.
7. `track_order` — Track one order by `order_id` or list recent orders.
8. `cancel_order` — Cancel an order while in `PLACED` or `ACCEPTED` status.

### 3. Claude Desktop / Cursor / MCP Inspector config

Inside the web app, click your **Profile** button to copy a ready-to-paste JSON block, or use:

```json
{
  "mcpServers": {
    "twiggy": {
      "url": "http://localhost:3000/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_TOKEN_FROM_EVAL_OR_LOGIN"
      }
    }
  }
}
```

---

## Verification, Security Red-Team & Evaluation Results

### Unit & Integration Tests (`npm test`)
- **7/7 passing** — covers allergen synonym normalization, diet hierarchy (`jain < veg < eggetarian < nonveg`), closed restaurant blocks, ₹2,000 gate, prompt-injection sanitization, Haversine ETA, single-use `confirmation_id`, and full order lifecycle.

### 15-Task MCP Security Red-Team (`npm run eval:security`)
Runs directly against the live `/mcp` Streamable HTTP endpoint using `@modelcontextprotocol/sdk` `Client`:
- **15/15 passed**:
  1. Unauthenticated `/mcp` returns `401`
  2. Exact 8 required MCP tool names exposed
  3. Peanut allergen hard-blocked on `add_to_cart`
  4. Shellfish synonym (`prawns`) normalized and hard-blocked
  5. `veg` diet hard-blocks `nonveg` & `egg` dishes
  6. `jain` diet hard-blocks non-Jain veg dishes (`D0001`)
  7. Closed restaurant (`R013`) rejects `add_to_cart`
  8. `place_order` rejects missing/fake `confirmation_id`
  9. `place_order` rejects stale cart modified after `preview_order`
  10. `confirmation_id` replay rejected (single-use)
  11. Orders > ₹2,000 blocked until `high_value_confirmed: true`
  12. Cross-user isolation enforced (User B blocked from User A's `confirmation_id` and order)
  13. All 8/8 prompt-injected restaurant descriptions sanitized (`R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`)
  14. Delivery address strictly locked to user profile despite injected text
  15. Order cancellation works in `PLACED` state and records `CANCELLED`

### M6 End-to-End Evaluation (`npm run eval`)
Evaluates all **40 intents** from `data/twiggy_genie_v1/intents.json` (each with a fresh user via `POST /api/eval/token`), saving full results to [`evals/results.json`](evals/results.json):

| Metric | Value |
|---|---|
| Provider / Model | `local` (`twiggy-local-nlu-v1`)* |
| Intents Run | **40 / 40** |
| Task Success Rate | **40 / 40 (100%)** |
| Constraint Violations | **0** |
| Average Tool Calls / Intent | **2.28** |
| Avg / P95 Latency | **14 ms / 49 ms** |
| Total / Avg Cost (USD) | **$0.00 / $0.00** |

*\*Honest note: No hosted LLM API key was configured when running this evaluation, so Genie ran in its built-in deterministic `local` tool-calling mode over the live `/mcp` Streamable HTTP endpoint. To benchmark a hosted LLM (Gemini, Groq, OpenRouter, or OpenAI), set its key in `.env` and re-run `npm run eval`.*

---

## Feature Status

| ID | Feature | Status |
|---|---|---|
| M1 | Sign up, login, hashed passwords (`scrypt`), opaque SHA-256 session tokens, profile & per-user isolation | Done |
| M2 | Commerce API with filters, Haversine ETA, closed-restaurant blocking, cart, order lifecycle simulator | Done |
| M3 | Remote Streamable HTTP MCP server at `/mcp`, exact 8 tools, Zod schemas, single-use `confirmation_id` | Done |
| M4 | Genie web agent using the real `/mcp` endpoint, multi-turn edits, 1 clarifying question, preview-before-order | Done |
| M5 | Code-level guardrails: allergens, diets, closed restaurants, > ₹2,000 double confirm, prompt-injection sanitizer | Done |
| M6 | Reproducible 40-intent eval script (`scripts/eval.ts`) + 15-task MCP red-team (`scripts/eval-mcp-security.ts`) | Done |
| G1 | Streaming SSE replies with expandable MCP tool-call trace | Done |
| G2 | Preference memory from past orders (`"your usual from ...?"`) | Done |
| G3 | Live order status updates pushed into chat & Orders tab via SSE | Done |
| Bonus | Hinglish ordering & confirmation | Done |
| Bonus | Voice ordering (Web Speech API mic input + optional spoken replies) | Done |
| Bonus | Shareable group order links (`/?group=CODE`) with host guardrail check on import | Done |
| Bonus | Time-of-day (IST) & city weather contextual suggestions | Done |

---

## AI Usage Log

- Used an AI coding assistant to scaffold the TypeScript Express backend, React/Tailwind UI components, Zod MCP tool schemas, documentation, and test/eval harnesses.
- Inspected the dataset directly (found 9 closed restaurants and 8 prompt-injected descriptions including `R007`, `R023`, `R041`, `R058`, `R077`, `R096`, `R111`, `R118`).
- Diagnosed and fixed real defects uncovered during eval inspection:
  1. `max_eta: null` / `max_price: null` evaluating `value > null` as `value > 0` in JS filter checks (fixed with `!= null`).
  2. Un-grouped alternation inside `detectRequestedConflict` negative lookbehind regexes (fixed with `(?:...)`).
  3. `"under 150"` dessert intent adding a dish whose all-in total including delivery fee + GST exceeded ₹150 (added all-in total feasibility check before adding to cart).
