# System Architecture — AI Expense Audit Engine

## High-Level Request, Audit & Vector Embedding Flow

```mermaid
flowchart TD
    Client["Client / API Consumer"]

    subgraph Express["Express 5 Application (src/app.ts)"]
        direction TB
        MW["Middleware Pipeline\n(helmet, cors, express.json, requireAuth, requireRole, validateSchema)"]
        AuthRouter["/auth Routes\n(register, login -> JWT)"]
        ExpRouter["/expenses Routes\n(GET, POST, POST /parse, GET /search)"]
        PolRouter["/policies Routes\n(GET, POST [admin], PATCH [admin])"]
        AdminRouter["/admin Routes\n(POST /embeddings/backfill [admin])"]
    end

    subgraph Services["Domain & AI Services (DI-Enabled)"]
        direction TB
        ParserSvc["expense-parser.service.ts\nGemini 3.5 Flash-Lite -> Groq Failover\n(ParserRunner DI)"]
        AuditSvc["policy-audit.service.ts\nDeterministic Rule Evaluation\n(approved / flagged + auditNotes)"]
        EmbedSvc["embedding.service.ts\nGemini Embedding 001 (768-dim)\nGraceful null on Write / 503 on Search\n(EmbeddingRunner DI)"]
    end

    subgraph NeonDB["Neon Cloud PostgreSQL + pgvector"]
        direction TB
        UsersTbl[("usersTable\n(id, email, passwordHash, role)")]
        ExpensesTbl[("expensesTable\n(...fields, auditStatus, auditNotes,\nembedding vector(768) + HNSW idx)")]
        PoliciesTbl[("policiesTable\n(category, maxAmount, requiresReceipt,\nembedding vector(768) + HNSW idx)")]
    end

    Client -->|HTTP + Bearer JWT| MW
    MW --> AuthRouter
    MW --> ExpRouter
    MW --> PolRouter
    MW --> AdminRouter

    AuthRouter <--> UsersTbl

    ExpRouter -->|POST /parse| ParserSvc
    ExpRouter -->|POST & save:true| AuditSvc
    AuditSvc -->|Read Active Rule| PoliciesTbl
    ExpRouter -->|Build & Embed Expense / Query| EmbedSvc
    ExpRouter <-->|Persist, Strip _embedding & cosineDistance Search| ExpensesTbl

    PolRouter -->|SELECT + Merge on PATCH| PoliciesTbl
    PolRouter -->|Build & Embed Policy| EmbedSvc
    PolRouter <-->|Persist & Strip _embedding| PoliciesTbl

    AdminRouter -->|Sequential Backfill NULL Vectors| EmbedSvc
    AdminRouter <-->|Select & Update Missing Embeddings| ExpensesTbl
    AdminRouter <-->|Select & Update Missing Embeddings| PoliciesTbl
```

## Component Inspector

| Layer                      | Module / File                                      | Responsibility                                                                                                                                                                         |
| :------------------------- | :------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Entry & App Factory**    | `src/index.ts`, `src/app.ts`                       | Configures security headers, JSON parsing, global error handling, mounts `/auth`, `/expenses`, `/policies`, `/admin`, and injects `db`, `ParserRunner`, and `EmbeddingRunner`.         |
| **Security & Validation**  | `src/middleware/auth.middleware.ts`, `validate.ts` | Verifies JWT tokens (`requireAuth`), enforces RBAC (`requireRole('admin')`), and validates body & query payloads via Zod schemas.                                                      |
| **Admin Maintenance**      | `src/routes/admin.routes.ts`                       | Exposes admin-only `POST /admin/embeddings/backfill` to sequentially heal `NULL` expense and policy embeddings in idempotent batches of `50`.                                          |
| **Expense Parser Service** | `src/services/expense-parser.service.ts`           | Extracts structured expense JSON from unstructured text with primary Gemini -> secondary Groq failover and dynamic date injection.                                                     |
| **Policy Audit Service**   | `src/services/policy-audit.service.ts`             | Evaluates expenses against active category policies (`maxAmount`, `requiresReceipt`) to compute `auditStatus` and `auditNotes`.                                                        |
| **Embedding Service**      | `src/services/embedding.service.ts`                | Formats expense/policy text, generates `768`-dim vectors via `gemini-embedding-001`, degrades gracefully (`null`) on writes, and surfaces errors (`503`) on `GET /expenses/search`.    |
| **Persistence & Vectors**  | `src/db/schema.ts`, `src/db/index.ts`              | Drizzle ORM schema & pooled Neon PostgreSQL connection with `pgvector` extension, `vector(768)` columns, HNSW `vector_cosine_ops` indexes, and tenant-scoped `cosineDistance` queries. |
| **Automated Verification** | `src/index.test.ts`, `*.service.test.ts`           | 39 deterministic `node:test` unit & integration tests verifying auth, RBAC, LLM failover, policy auditing, orthogonal-vector `cosineDistance` ranking, `503` outages, and backfill.    |
