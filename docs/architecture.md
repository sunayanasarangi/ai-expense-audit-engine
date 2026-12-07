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
```
