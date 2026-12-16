# System Architecture — AI Expense Audit Engine

## High-Level Request, Audit & Vector Embedding Flow

```mermaid
flowchart TD
    Client["Client / API Consumer"]

    subgraph Express["Express 5 Application (src/app.ts)"]
        direction TB
        MW["Middleware Pipeline\n(helmet, cors, express.json, requireAuth, requireRole, validateSchema)"]
        AuthRouter["/auth Routes\n(register, login -> JWT)"]
        ExpRouter["/expenses Routes\n(GET, POST, POST /parse, GET /search, POST /:id/audit)"]
        PolRouter["/policies Routes\n(GET, POST [admin], PATCH [admin])"]
        AdminRouter["/admin Routes\n(POST /embeddings/backfill [admin])"]
    end

    subgraph Services["Domain & AI Services (DI-Enabled)"]
        direction TB
        ParserSvc["expense-parser.service.ts\nGemini 3.5 Flash-Lite -> Groq Failover\n(ParserRunner DI)"]
        AuditSvc["policy-audit.service.ts\nHybrid Semantic Policy Match + Deterministic Rules\n+ AI Compliance Audit (ModelAuditRunner DI)"]
        EmbedSvc["embedding.service.ts\nGemini Embedding 001 (768-dim)\nGraceful null on Write / 503 on Search\n(EmbeddingRunner DI)"]
    end

    subgraph NeonDB["Neon Cloud PostgreSQL + pgvector"]
        direction TB
        UsersTbl[("usersTable\n(id, email, passwordHash, role)")]
        ExpensesTbl[("expensesTable\n(...fields, auditStatus, auditNotes,\nembedding vector(768) + HNSW idx)")]
        PoliciesTbl[("policiesTable\n(category, maxAmount, requiresReceipt, description,\nembedding vector(768) + HNSW idx)")]
    end

    Client -->|HTTP + Bearer JWT| MW
    MW --> AuthRouter
    MW --> ExpRouter
    MW --> PolRouter
    MW --> AdminRouter

    AuthRouter <--> UsersTbl

    ExpRouter -->|POST /parse| ParserSvc
    ExpRouter -->|POST, save:true & POST /:id/audit| AuditSvc
    AuditSvc -->|Exact Category + pgvector cosineDistance| PoliciesTbl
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

| Layer                      | Module / File                                      | Responsibility                                                                                                                                                                                                                             |
| :------------------------- | :------------------------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Entry & App Factory**    | `src/index.ts`, `src/app.ts`                       | Configures security headers, JSON parsing, global error handling, mounts `/auth`, `/expenses`, `/policies`, `/admin`, and injects `db`, `ParserRunner`, `EmbeddingRunner`, and `ModelAuditRunner`.                                         |
| **Security & Validation**  | `src/middleware/auth.middleware.ts`, `validate.ts` | Verifies JWT tokens (`requireAuth`), enforces RBAC (`requireRole('admin')`), and validates body, params, & query payloads via Zod schemas.                                                                                                 |
| **Admin Maintenance**      | `src/routes/admin.routes.ts`                       | Exposes admin-only `POST /admin/embeddings/backfill` to sequentially heal `NULL` expense and policy embeddings in idempotent batches of `50`.                                                                                              |
| **Expense Parser Service** | `src/services/expense-parser.service.ts`           | Extracts structured expense JSON from unstructured text with primary Gemini -> secondary Groq failover and dynamic date injection.                                                                                                         |
| **Policy Audit Service**   | `src/services/policy-audit.service.ts`             | Retrieves exact-category + top-`3` `pgvector` policies (`cosineDistance`), runs scoped deterministic checks (`maxAmount`, `requiresReceipt`), and evaluates qualitative policy compliance via LLM (`Gemini -> Groq`) with outage fallback. |
| **Embedding Service**      | `src/services/embedding.service.ts`                | Formats expense/policy text, generates `768`-dim vectors via `gemini-embedding-001`, degrades gracefully (`null`) on writes, and surfaces errors (`503`) on `GET /expenses/search`.                                                        |
| **Persistence & Vectors**  | `src/db/schema.ts`, `src/db/index.ts`              | Drizzle ORM schema & pooled Neon PostgreSQL connection with `pgvector` extension, `vector(768)` columns, HNSW `vector_cosine_ops` indexes, and tenant-scoped `cosineDistance` queries.                                                     |
| **Automated Verification** | `src/index.test.ts`, `*.service.test.ts`           | 43 deterministic `node:test` unit & integration tests verifying auth, RBAC, LLM failover, hybrid semantic policy auditing, `AUDIT_OUTAGE` degradation, on-demand `POST /expenses/:id/audit`, `cosineDistance` ranking, and backfill.       |

## Hybrid Semantic Policy Audit Engine (Week 5 · Day 5)

- **Hybrid Policy Retrieval:** Combines exact SQL `category` matching with `pgvector` `cosineDistance` (`topK = 3`, threshold `0.45`) over embedded policy descriptions so miscategorized expenses still match relevant company rules.
- **Cross-Category Guardrails:** Deterministic `maxAmount` and `requiresReceipt` checks run only on exact-category matches or the `#1` top semantic policy (`idx === 0`), preventing secondary vector neighbors from triggering unrelated dollar-limit false positives.
- **Qualitative AI Compliance & Graceful Degradation:** Evaluates nuanced policy text rules via structured LLM output (`Gemini -> Groq` failover). Double AI audit outages degrade gracefully to deterministic-only verdicts without blocking expense persistence (`201 Created`).
- **On-Demand Re-Audit (`POST /expenses/:id/audit`):** Reuses existing expense embeddings (or backfills `NULL` vectors on the fly) to re-evaluate updated company policies under strict tenant isolation (`404 Not Found` for non-owners).
