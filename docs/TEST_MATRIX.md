# Project Test Matrix (`ai-expense-audit-engine`)

> **Running Reference:** Maintained across every milestone to map implemented features, edge cases, automated `node:test` coverage (**48 passing tests**), and live Postman smoke verifications.

---

## 1. Authentication & Tenant Isolation (Weeks 2–3)

- **[Covered] User Registration & Login:** Valid email/password creates a user (`201 Created`) and returns a signed JWT (`200 OK`); duplicate emails return `409 Conflict`.
- **[Covered] Protected Route Guard (`requireAuth`):** Calling `/expenses`, `/policies`, or `/admin` without a `Bearer` token (or with an invalid/expired token) returns `401 Unauthorized`.
- **[Covered] Strict Tenant Isolation on Expenses:** `UserA` can only read, search, update, delete, and re-audit `UserA`'s expenses; `UserB` receives `404 Not Found` on `UserA`'s rows.

---

## 2. RBAC & Deterministic Policy Management (Week 3)

- **[Covered] Role-Based Access Control (`requireAdmin`):** Regular `employee` users receive `403 Forbidden` on `POST /policies`, `PATCH /policies/:id`, and `POST /admin/embeddings/backfill`; `admin` users succeed (`201` / `200`).
- **[Covered] Duplicate Policy Prevention:** Creating two policies for the same `category` (e.g., two `'Food'` policies) returns `409 Conflict` via PostgreSQL unique constraint.
- **[Covered] Deterministic Dollar Limit (`maxAmount`):** An expense exceeding its active policy's `maxAmount` (e.g., `$60` when `Food` cap is `$50`) is automatically `flagged` with a clear limit explanation.
- **[Covered] Deterministic Receipt Check (`requiresReceipt: true`):** When a policy has `requiresReceipt: true`, submitting an expense with missing/blank `merchant` (e.g., `merchant: null` or `'   '`) flags the expense even if `amount <= maxAmount`.
- **[Covered] Live Rule Updates (`PATCH /policies/:id`):** Updating a policy's `maxAmount` or `requiresReceipt` immediately applies to newly created or parsed expenses.

---

## 3. AI Natural-Language Expense Extraction & Failover (Week 4)

- **[Covered] Natural-Language Parsing (`POST /expenses/parse`):** Raw text like `"Team dinner 45"` extracts structured `{ title, amount, category, date, merchant, notes }` with 10-character `YYYY-MM-DD` date normalization; `save: false` previews without DB insert (`200 OK`), while `save: true` persists and audits (`201 Created`).
- **[Covered] Primary-to-Secondary AI Failover (`Gemini -> Groq`):** When Gemini throws a `429` rate limit or network error, `parseExpenseFromText` automatically fails over to Groq via `extractWithModel` (`groq-openai/gpt-oss-120b` -> `groq('openai/gpt-oss-120b')`) and sets `fallbackTriggered: true`.
- **[Covered] Total Extraction Outage (`503`):** When _both_ Gemini and Groq fail during extraction, the API returns `503 Service Unavailable`.

---

## 4. Vector Embeddings & Semantic Expense Search (Week 5 · Days 1–4)

- **[Covered] Embedding Generation & Security Stripping:** `POST /policies`, `PATCH /policies/:id`, `POST /expenses`, and `POST /expenses/parse (save: true)` store a `vector(768)` in PostgreSQL (`pgvector`) while stripping raw `embedding` arrays from HTTP JSON responses.
- **[Covered] Graceful Embedding Degradation on Save:** If the embedding provider throws a `429` quota error during `POST /expenses`, the expense still saves (`201 Created`) with `embedding: null`.
- **[Covered] Semantic Expense Ranking (`GET /expenses/search`):** Searching `"cab to airport"` ranks `"Uber ride to airport"` (`similarity: 1.0`) above `"Team lunch"` (`similarity: 0.0`), scoped strictly to `req.user.id`.
- **[Covered] Search Outage Handling (`503`):** If the embedding provider fails during `GET /expenses/search`, the endpoint returns `503 Service Unavailable` instead of crashing.
- **[Covered] Idempotent Admin Backfill (`POST /admin/embeddings/backfill`):** Backfills `embedding IS NULL` rows in batches and reports `{ processed, succeeded, failed }`; running it a second time processes `0` rows.

---

## 5. Hybrid Semantic Policy Matching & AI Audit Engine (Week 5 · Day 5)

- **[Covered] Semantic Policy Retrieval Without Cross-Category False Positives:**
  - _Scenario:_ `UserA` submits `"Uber ride to airport"` for `$120` under `category: 'Other'`.
  - _Verification:_ `pgvector` (`cosineDistance`) retrieves `'Transportation'` (`$150` cap) as top match and `'Food'` (`$50` cap) as secondary neighbor. Filtering deterministic numeric checks to `idx === 0 || p.category === expense.category` approves `$120` without false-flagging against `'Food'`.
- **[Covered] Qualitative AI Compliance Flagging (`ModelAuditRunner` / `auditWithModel`):**
  - _Scenario:_ `UserA` submits `"Client dinner with cocktails"` (`$40` under `$50` `Food` cap, `merchant: 'Bistro'`).
  - _Verification:_ Passes deterministic numeric/receipt rules, then LLM compliance review (`auditWithModel` mapping `AiProviderName` to `gemini-3.5-flash-lite` / `groq('openai/gpt-oss-120b')`) flags `"Alcoholic beverages are non-reimbursable"` (`auditStatus: 'flagged'`).
- **[Covered] Graceful Degradation on Double AI Audit Outage (`AUDIT_OUTAGE`):**
  - _Scenario:_ Both Gemini and Groq throw an error during audit on a `$90` `Food` expense (`maxAmount: 50`).
  - _Verification:_ Unlike `POST /expenses/parse` (`503`), the audit engine catches the AI outage, saves the expense (`201 Created`), and still flags the deterministic `$50.00` cap violation.
- **[Covered] On-Demand Re-Audit & Tenant Isolation (`POST /expenses/:id/audit`):**
  - _Scenario:_ `UserB` calls `POST /expenses/:id/audit` on `UserA`'s expense -> `404 Not Found`; `UserA` calls it -> `200 OK` returning updated `auditStatus`, `auditNotes`, and `matchedPolicies` (with `embedding` stripped).

---

## 6. Tool-Calling Expense Q&A & Failover (`POST /expenses/ask`) (Week 6 · Days 1–2)

- **[Covered] Authentication & Input Validation:** Unauthenticated calls to `POST /expenses/ask` return `401 Unauthorized`; whitespace-only or `< 3` char questions (`question: ' '`) fail `askExpenseSchema` with `400 Bad Request`.
- **[Covered] Grounded Primary-Provider Response (`gemini-3.5-flash-lite`):** Returns `200 OK` with `provider: 'gemini-3.5-flash-lite'`, `fallbackTriggered: false`, and `toolsUsed: ['getMonthlySpendByCategory']`, injecting runtime `Current date: YYYY-MM-DD.` into `system`.
- **[Covered] Provider Failover (`Gemini -> Groq`):** On primary `429` error (`FAILOVER_TEST`), fails over sequentially to `'groq-openai/gpt-oss-120b'` (`groq('openai/gpt-oss-120b')`) with `fallbackTriggered: true` and `toolsUsed: ['searchTransactions']`.
- **[Covered] Dual-Provider Q&A Outage (`503`):** When both providers fail (`QA_OUTAGE`), returns `503 Service Unavailable` with error `'All AI Q&A providers are currently unavailable'`.
- **[Covered] Drizzle Tool Execution & Tenant Isolation (`createExpenseTools`):**
  - `getMonthlySpendByCategory({ year: 2026, month: 12 })` sums `UserA`'s `Food` spend (`50`) and excludes `UserB`'s `900`.
  - `searchTransactions` matches `UserA`'s merchant case-insensitively (`'mac'` -> `1` match, `amount: 50`) and excludes `UserB`'s `'Magestic'` (`[]`).
  - `compareMonths` performs point-to-point comparison (`2026-10` vs `2026-12` skips `2026-11`, returning `difference: 30`), defaults empty months (`2026-11`) to `{ total: 0, count: 0 }`, and preserves negative signed deltas (`difference: -50`).

---

## 7. Live Postman Smoke Verification (`POST /expenses/ask` — Week 6 · Day 2)

> Executed manually against `npm run dev` (`tsx --env-file-if-exists=.env --watch src/index.ts`) with live free-tier `GOOGLE_GENERATIVE_AI_API_KEY` credentials (kept outside offline `npm test`).

- **[Verified] Auth Setup & Seeded Non-Adjacent Months:** Registered & logged in `SmokeUser` (`POST /auth/register` -> `201`, `POST /auth/login` -> `200` JWT) and seeded `2026-10-15` (`Transportation`, `$20`, `'Metro Rail'`) and `2026-12-10` (`Food`, `$50`, `'MacDonalds'`), leaving `2026-11` empty.
- **[Verified] Single-Month Category Spend (`getMonthlySpendByCategory`):** Prompt `"How much did I spend by category in December 2026?"` invoked `toolsUsed: ["getMonthlySpendByCategory"]` (`provider: "gemini-3.5-flash-lite"`, `fallbackTriggered: false`) and grounded the answer on `$50.00` in `Food`.
- **[Verified] Merchant Keyword Lookup (`searchTransactions`):** Prompt `"Find my MacDonalds transactions"` invoked `toolsUsed: ["searchTransactions"]` and returned the `2026-12-10` `MacDonalds` (`$50.00`, `Food`) transaction.
- **[Verified] Point-to-Point Month Comparison (`compareMonths` — Non-Adjacent & Empty Month):**
  - Prompt `"Compare my total spending between 2026-10 and 2026-12."` invoked `toolsUsed: ["compareMonths"]`, skipped `2026-11`, and reported the `$30` increase (`$20` -> `$50`).
  - Prompt `"Compare my total spending between 2026-12 and 2026-11."` invoked `toolsUsed: ["compareMonths"]`, returned `$0` across `0` transactions for `2026-11` vs. `$50` across `1` transaction for `2026-12`, and accurately explained the `$50` chronological increase from November to December.
    Test_matrix.md
    Displaying Test_matrix.md.
