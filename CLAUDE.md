# CLAUDE.md

This file provides architectural guidance and coding conventions for AI assistants working in this repository.

## Project Overview

- **Name:** AI Expense & Policy Audit Engine (`ai-expense-audit-engine`)
- **Current Phase:** Phase 1 — Week 3 Complete (Strict TypeScript + Node.js v22 LTS + Express v5 + Zod v4 + SQLite/Drizzle ORM + JWT Auth)
- **Planned Evolution:** Vercel AI SDK (`ai`) structured extraction & tool-calling Q&A backed by free Google Gemini (`gemini-2.5-flash` / `text-embedding-004`) with Groq (`Llama 3.3`) fallback and PostgreSQL `pgvector` Hybrid RAG (Weeks 4–6), standalone MCP Server (Week 7), and Swagger `/docs`, Docker, Redis & GitHub Actions CI/CD (Weeks 8–10).

## Commands

- `npm run dev` — Start development server via `tsx watch --env-file-if-exists=.env src/index.ts`
- `npm run typecheck` — Run strict TypeScript compiler checks (`tsc --noEmit`)
- `npm run build` — Compile `src/**/*.ts` into `dist/**/*.js` (`tsc`)
- `npm test` — Run unit and integration tests via `tsx --env-file-if-exists=.env --test src/index.test.ts` (isolated `:memory:` SQLite)
- `npm run lint` — Run ESLint + `typescript-eslint` across `src/`
- `npm run format` — Format code with Prettier
- `npm run db:push` — Push Drizzle schema changes (`src/db/schema.ts`) to SQLite (`local.db`)

## Architecture & Conventions

- **Strict TypeScript & ESM (`NodeNext`):** Native ES Modules (`"type": "module"`) compiled under `"strict": true`, `"noUncheckedIndexedAccess": true`, and `"verbatimModuleSyntax": true` (no `"allowJs"`). Always include explicit `.js` file extensions in relative imports (`import { db } from '../db/index.js'`), use `import type` for compile-time-only imports, use `{ }` curly braces for named exports (`validateSchema`, `expenseSchema`, `registerSchema`, `loginSchema`, `db`, `usersTable`, `expensesTable`), and use the `node:` protocol prefix for built-in modules (`node:crypto`, `node:util`, `node:test`, `node:http`).
- **File Naming & Hierarchical Context:** Use `*.schema.ts` for Zod validation schemas (`src/schemas/` — see `src/schemas/CLAUDE.md` for schema-specific rules), `*.routes.ts` for Express routers (`src/routes/`), global Express `Request` augmentations in `src/types/express.d.ts`, and pure cryptographic/domain helpers in `src/utils/`.
- **Validation (Zod v4):** Use `import * as z from 'zod'` and top-level formatters (`z.email()`, `z.iso.date()`). Export `z.infer<typeof ...>` types immediately below every schema (`CreateExpenseInput`, `RegisterInput`, `LoginInput`). Format validation errors using top-level `z.flattenError(result.error)` (do not use deprecated `.flatten()`).
- **Middleware & Separation of Concerns:** Type middlewares with `RequestHandler` (`import type { RequestHandler } from 'express'`). Use the domain-agnostic `validateSchema(schema)` factory in `src/middleware/validate.ts` to sanitize `req.body` (`req.body = result.data`) before route handlers run. Keep `verifyToken(token: string)` in `src/utils/auth.ts` as a pure helper that throws on invalid/expired tokens, and translate JWT failures (and missing `payload.sub` / non-string `payload.email`) into `401 Unauthorized` responses inside `requireAuth` (`src/middleware/auth.ts`).
- **Authentication & Tenant Isolation:** Hash passwords with `node:crypto` (`scrypt` + `randomBytes(16)` + `timingSafeEqual`) and sign/verify `HS256` JWTs (`sub: String(user.id)`) with `jose` in `src/utils/auth.ts`. Fail closed if `JWT_SECRET` is unset (never hardcode fallback secrets), never return `passwordHash` in API responses, guard `if (!req.user)` in protected handlers, and scope all `/expenses` queries strictly by `req.user.id`.
- **Database (Drizzle ORM + SQLite):** Define SQLite tables in `src/db/schema.ts` using `drizzle-orm/sqlite-core` (defining parent `usersTable` above `expensesTable`), export inferred types (`UserRecord`, `NewUser`, `ExpenseRecord`, `NewExpense`) via `$inferSelect` and `$inferInsert`, and import `{ db }` from `src/db/index.ts`. Always use `.$defaultFn(() => new Date().toISOString())` for dynamic timestamps (never static `.default(...)`), never chain `.hash()` on column builders, and import query helpers (`eq`, `desc`) from `'drizzle-orm'` (never call `col.desc()`).
- **Express v5 Typing, Error Handling & API Envelopes:** Type route handlers with `Request<Record<string, never>, unknown, InputType>` (avoid `{}` due to `@typescript-eslint/no-empty-object-type`). Async route errors propagate automatically to the `ErrorRequestHandler`-typed 4-argument global error handler `(err, _req, res, _next)` at the bottom of `src/app.ts` (narrowing `err instanceof Error` and prefixing unused parameters with `_`). Keep JSON response envelopes uniform (`{ data }` / `{ message, data }` on success, `{ error }` on failure).
- **Testing:** Write unit and HTTP integration tests in `src/index.test.ts` using built-in `node:test` (`describe`, `it`, `mock.fn()`) and `node:assert/strict` with ephemeral port `0` (`app.listen(0)`), explicit `new Promise<void>`, and isolated `DB_FILE_NAME=:memory:` + `pushSQLiteSchema` from `'drizzle-kit/api'`.
