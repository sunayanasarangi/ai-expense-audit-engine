# src/schemas/CLAUDE.md

Schema-specific conventions for Zod v4 validation files in `src/schemas/` (inherits project-wide rules from root `CLAUDE.md`).

## Zod v4 & TypeScript Conventions

- **Namespace Import:** Always import Zod v4 using `import * as z from 'zod';` (do not use default imports).
- **Enum Tuples (`as const`):** Define allowed enum lists as exported `as const` tuple arrays before passing them to `z.enum(...)` (e.g., `export const AllowedCategories = ['Food', ...] as const;`).
- **UTC ISO Dates:** Validate calendar dates with `z.iso.date({ error: '...' })` and default to UTC `YYYY-MM-DD` (`() => new Date().toISOString().split('T')`).
- **Error Formatting:** Rely on top-level `z.flattenError(result.error)` in middleware rather than deprecated `.flatten()`.
- **Single Source of Truth (`z.infer`):** Always export an inferred TypeScript type alias immediately below every exported schema (e.g., `export type CreateExpenseInput = z.infer<typeof expenseSchema>;`).
- **Forward Compatibility:** Keep optional AI-enrichment fields (such as `merchant` and `notes`) `.optional()` so manual REST payloads and structured LLM extractions share one schema.
