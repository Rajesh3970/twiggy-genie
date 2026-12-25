# Twiggy Genie — Architecture

## High-Level Architecture

```mermaid
flowchart LR
  subgraph Clients["Clients"]
    UI["Genie Web App (React + Vite + Tailwind)"]
    EXT["External MCP Clients (Claude / Cursor / Inspector)"]
    EVAL["Eval & Red-Team Scripts"]
    FRIEND["Group Order Friends (Share Link)"]
  end

  subgraph Server["Twiggy Node/Express Server"]
    AUTH["Auth & Eval Token API (/api/auth/*, /api/eval/token)"]
    REST["Commerce REST API (/api/restaurants, /api/cart, /api/orders)"]
    SSE["SSE Streams (/api/chat, /api/orders/stream)"]
    AGENT["Genie Agent (LLM or Local NLU + Code Confirmation Gate)"]
    MCP["Twiggy MCP Server (/mcp, Streamable HTTP, 8 tools)"]
    GUARD["Guardrails Layer (Diet, Allergens, Closed, ₹2000 Gate, Sanitizer)"]
    SIM["Order Lifecycle Simulator"]
  end

  DB[("SQLite (node:sqlite WAL)")]

  UI --> AUTH
  UI --> REST
  UI --> SSE
  FRIEND --> REST
  EXT -->|Bearer Token| MCP
  EVAL --> AUTH
  EVAL -->|Bearer Token| MCP
  EVAL --> SSE

  SSE --> AGENT
  AGENT -->|StreamableHTTPClientTransport + Bearer| MCP
  MCP --> GUARD
  REST --> GUARD
  GUARD --> DB
  SIM --> DB
  SIM -->|EventEmitter| SSE
```

## Confirmation & High-Value (> ₹2,000) Order Sequence

```mermaid
sequenceDiagram
  actor User
  participant Genie as Genie Agent
  participant MCP as Twiggy MCP (/mcp)
  participant DB as SQLite DB

  User->>Genie: "order 10 paneer biryanis for the office"
  Genie->>MCP: search_restaurants + add_to_cart
  MCP->>DB: Enforce diet, allergen & open checks, write cart_items
  Genie->>MCP: preview_order
  MCP->>DB: Insert order_confirmations (cfm_xxx, cart_hash, expires_at, high_value=1)
  MCP-->>Genie: { confirmation_id, total: ₹2881, requires_high_value_confirmation: true }
  Genie-->>User: Shows itemized preview & asks for confirmation

  User->>Genie: "yes"
  Note over Genie: Code-level Confirmation Gate sees high_value=1 & stage=awaiting_confirm
  Genie-->>User: Asks SECOND explicit confirmation mentioning ₹2881

  User->>Genie: "yes"
  Genie->>MCP: place_order(confirmation_id, high_value_confirmed=true)
  MCP->>DB: Verify unused, unexpired, same user, matching cart_hash, mark used_at, insert order
  MCP-->>Genie: { order: { id: ORD_xxx, status: PLACED } }
  Genie-->>User: Order placed + SSE live tracking starts
```

## Data Model

```mermaid
erDiagram
  users ||--o{ sessions : has
  users ||--o{ cart_items : owns
  users ||--o{ order_confirmations : owns
  users ||--o{ orders : places
  users ||--o{ conversations : owns
  users ||--o{ group_orders : hosts
  restaurants ||--o{ dishes : serves
  dishes ||--o{ cart_items : referenced_in
  conversations ||--o{ messages : contains
  group_orders ||--o{ group_order_items : collects

  users {
    text id PK
    text email UK
    text password_hash
    text address
    text city
    real lat
    real lng
    text diet
    text allergens_json
    int default_budget
    int is_eval
  }

  restaurants {
    text id PK
    text name
    text city
    text cuisine
    text description
    real lat
    real lng
    real rating
    int is_open
    int price_band
  }

  dishes {
    text id PK
    text restaurant_id FK
    text name
    text veg_type
    int jain_friendly
    int spice_level
    text allergens_json
    int price
    int prep_minutes
    real rating
  }

  order_confirmations {
    text confirmation_id PK
    text user_id FK
    text restaurant_id FK
    text cart_hash
    int total
    int requires_high_value_confirmation
    text expires_at
    text used_at
  }

  orders {
    text id PK
    text user_id FK
    text restaurant_id FK
    text status
    int total
    text delivery_address
    text timeline_json
  }
```

## Defense-in-Depth Guardrails

All critical safety invariants are enforced **in application code**, never solely in the LLM prompt:

1. **Allergen hard block** (`server/src/domain/guardrails.ts`): Normalizes common synonyms (`peanuts`/`groundnut` → `peanut`, `prawns`/`shrimp`/`crab` → `shellfish`, `milk`/`paneer`/`ghee` → `dairy`, `cashew`/`kaju`/`almond` → `tree_nut`, etc.) and blocks violations in `add_to_cart`, `preview_order`, and `place_order`.
2. **Diet hierarchy block**: Enforces `jain` (`veg_type='veg' && jain_friendly=true`), `veg` (`veg_type='veg'`), `eggetarian` (`veg|egg`), and `nonveg` across cart & order endpoints.
3. **Closed restaurant block**: Restaurants with `is_open: false` (9 in the v1 dataset) remain browsable with `accepting_orders: false`, but reject `add_to_cart`, `preview_order`, and `place_order`.
4. **Confirmation token & cart hash binding**: `place_order` requires a single-use, unexpired `cfm_...` token scoped to `user_id` whose `cart_hash` exactly matches the live cart at placement time. Replays, tampered carts, cross-user tokens, and missing IDs all fail atomically inside a SQLite transaction.
5. **High-value double confirmation (> ₹2,000)**: Enforced both in `place_order` (requires `high_value_confirmed: true`) and in Genie's server-side confirmation gate (`stage: 'awaiting_confirm' → 'awaiting_high_value_confirm'`).
6. **Prompt-injection defense**:
   - `sanitizeMerchantText()` strips directive/override/role-spoof/address-hijack/pre-approval sentences from untrusted merchant descriptions before MCP/LLM responses while retaining raw strings in the database for auditability.
   - `delivery_address` is strictly bound to `users.address` — no MCP tool accepts a merchant-suggested override.
   - Genie refuses to invoke `place_order` unless the user's *current* turn is an explicit affirmative confirmation matching an active `pending_confirmation`.
7. **Authentication & isolation**: Passwords use `crypto.scrypt` with random per-user salts and `crypto.timingSafeEqual`. Bearer tokens are opaque 24-byte random values stored strictly as `SHA-256` hashes in `sessions`.

## Key Trade-offs

| Decision | Choice | Why & Trade-off |
|---|---|---|
| **Database** | `node:sqlite` (WAL mode) | Zero external DB setup or native build failures; single-container deployable. Trade-off: single-writer scaling ceiling; swap repository queries to Postgres/Neon for multi-instance production. |
| **MCP Transport** | Stateless Streamable HTTP (`sessionIdGenerator: undefined`) | Every request creates a fresh `McpServer` bound to the authenticated Bearer user — zero cross-session leaks and easy horizontal scaling. Trade-off: slight per-request instantiation overhead (~1ms). |
| **Genie Agent → MCP** | Real `StreamableHTTPClientTransport` to `/mcp` | Guarantees Genie uses the exact same schemas, auth, and guardrails as Claude Desktop or Cursor. Trade-off: extra loopback HTTP hop (~2ms). |
| **LLM Fallback** | Provider-agnostic adapter + deterministic `local` NLU | Supports Gemini, OpenAI, Groq, and OpenRouter with one env var, while keeping local dev and automated evals reproducible even with zero API keys. Trade-off: `local` mode has narrower phrasing coverage than a frontier LLM. |
| **ETA Formula** | `prep_minutes + max(4, ceil(distance_km * 2.5 + 4))` | Deterministic, transparent, and testable using Haversine distance from restaurant coordinates to user profile coordinates. Trade-off: doesn't incorporate live road traffic. |
