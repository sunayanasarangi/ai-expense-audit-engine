# System Architecture & Data Flow (Through Week 5 Day 2)

```mermaid
flowchart TD
    Client["Client (HTTP / JSON)"] --> Index["src/index.ts\n(Server Startup)"]
    Index --> App["src/app.ts\ncreateApp(db, parserFn)"]

    subgraph Shared["Shared & Validation Layer"]
        Const["src/shared/constants.ts\nAllowedCategories (as const)\nEXPENSE_SYSTEM_PROMPT"]
        Schemas["src/schemas/\nauth.schema.ts | expense.schema.ts | policy.schema.ts"]
        ValMW["src/middleware/validate.middleware.ts\nvalidateSchema(schema)"]
        AuthMW["src/middleware/auth.middleware.ts\nrequireAuth (401) | requireRole('admin') (403)"]
        Const --> Schemas
    end

    App --> AuthMW
    App --> ValMW
    ValMW --> Routes

    subgraph Routes["Express 5 Routers (src/routes/)"]
        AuthR["auth.routes.ts\nPOST /auth/register\nPOST /auth/login"]
        ExpR["expenses.routes.ts\nPOST /expenses\nPOST /expenses/parse (save?)\nGET /expenses"]
        PolR["policies.routes.ts\nGET /policies (All Auth)\nPOST & PATCH /policies (Admin Only)"]
    end

    subgraph Services["Services & AI Layer (src/services/)"]
        Parser["expense-parser.service.ts\nparseExpenseFromText(rawText, runner)"]
        Gemini["Primary: Google Gemini\ngemini-3.5-flash-lite\n(Output.object)"]
        Groq["Fallback: Groq\nopenai/gpt-oss-120b\n(fallbackTriggered: true)"]
        Audit["policy-audit.service.ts\nevaluateExpenseAgainstPolicy(expense, db)"]

        Parser -->|"1st Attempt"| Gemini
        Gemini -.->|"On Error / 429"| Groq
    end

    ExpR -->|"POST /expenses/parse"| Parser
    ExpR -->|"POST /expenses & parse(save:true)"| Audit

    subgraph DB["Neon Cloud PostgreSQL (src/db/schema.ts)"]
        Users[("usersTable\nid, email, passwordHash, role")]
        Expenses[("expensesTable\nid, userId (FK), amount, category,\nauditStatus, auditNotes (Snapshot)")]
        Policies[("policiesTable\nid, category (unique), maxAmount,\nrequiresReceipt, isActive, createdBy (FK)")]
    end

    AuthR <--> Users
    PolR <--> Policies
    Audit -->|"Read Active Policy"| Policies
    ExpR <-->|"Insert/Query + Audit Snapshot"| Expenses

    click Index href "../src/index.ts" "Server startup & port binding"
    click App href "../src/app.ts" "Express app factory with DI (db, parserFn)"
    click Const href "../src/shared/constants.ts" "AllowedCategories & EXPENSE_SYSTEM_PROMPT"
    click AuthMW href "../src/middleware/auth.middleware.ts" "requireAuth (401) & requireRole (403)"
    click ValMW href "../src/middleware/validate.middleware.ts" "Zod request validation middleware"
    click AuthR href "../src/routes/auth.routes.ts" "POST /auth/register & /auth/login"
    click ExpR href "../src/routes/expenses.routes.ts" "POST /expenses, POST /expenses/parse, GET /expenses"
    click PolR href "../src/routes/policies.routes.ts" "GET, POST & PATCH /policies"
    click Parser href "../src/services/expense-parser.service.ts" "Gemini primary + Groq failover extraction"
    click Audit href "../src/services/policy-audit.service.ts" "Automated policy compliance evaluation"
    click Users href "../src/db/schema.ts" "usersTable PostgreSQL schema"
    click Expenses href "../src/db/schema.ts" "expensesTable PostgreSQL schema"
    click Policies href "../src/db/schema.ts" "policiesTable PostgreSQL schema"
```

---

## Component Inspector Reference

| Layer             | File                                                                                  | Key Exports / Functions                        | Input -> Output & Responsibility                                                                                                                               |
| :---------------- | :------------------------------------------------------------------------------------ | :--------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Entry**         | [`src/index.ts`](../src/index.ts)                                                     | `app.listen(PORT)`                             | Boots the HTTP server using production Neon DB and real AI parser defaults.                                                                                    |
| **App Factory**   | [`src/app.ts`](../src/app.ts)                                                         | `createApp(db, parserFn)`                      | Wires JSON middleware, mounts `/auth`, `/expenses`, `/policies`, and injects dependencies for deterministic testing.                                           |
| **Shared**        | [`src/shared/constants.ts`](../src/shared/constants.ts)                               | `AllowedCategories`, `EXPENSE_SYSTEM_PROMPT`   | Single source of truth (`as const`) shared across Drizzle `pgEnum`, Zod schemas, and AI prompts.                                                               |
| **Auth Guard**    | [`src/middleware/auth.middleware.ts`](../src/middleware/auth.middleware.ts)           | `requireAuth`, `requireRole('admin')`          | Verifies `jose` JWT (`401`) and enforces role-based access control (`403`).                                                                                    |
| **Validation**    | [`src/middleware/validate.middleware.ts`](../src/middleware/validate.middleware.ts)   | `validateSchema(schema)`                       | Validates `req.body` against Zod v4 schemas (`auth.schema.ts`, `expense.schema.ts`, `policy.schema.ts`) and returns `400` on invalid input.                    |
| **AI Extraction** | [`src/services/expense-parser.service.ts`](../src/services/expense-parser.service.ts) | `parseExpenseFromText(rawText, runner)`        | Extracts structured JSON via `gemini-3.5-flash-lite` (`Output.object`) with automatic failover to `groq` (`openai/gpt-oss-120b`), throwing `503` if both fail. |
| **Policy Audit**  | [`src/services/policy-audit.service.ts`](../src/services/policy-audit.service.ts)     | `evaluateExpenseAgainstPolicy(expense, db)`    | Evaluates submitted or parsed expenses against active category limits and receipt requirements in `policiesTable`, returning `{ auditStatus, auditNotes }`.    |
| **Database**      | [`src/db/schema.ts`](../src/db/schema.ts)                                             | `usersTable`, `expensesTable`, `policiesTable` | Cloud Neon PostgreSQL schema storing users/roles, active category policies, and expenses with immutable audit snapshots.                                       |
