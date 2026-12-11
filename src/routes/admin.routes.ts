import { Router } from 'express';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { db as defaultDb } from '../db/index.js';
import { expensesTable, policiesTable } from '../db/schema.js';
import { eq } from 'drizzle-orm';

import type { Request, Response } from 'express';
import { isNull } from 'drizzle-orm';
import {
  tryGenerateExpenseEmbedding,
  generateEmbedding,
  type EmbeddingRunner,
  tryGeneratingPolicyEmbedding,
} from '../services/embedding.service.js';

export function createAdminRouter(
  db: typeof defaultDb = defaultDb,
  runner: EmbeddingRunner = generateEmbedding
): Router {
  const router = Router();
  router.use(requireAuth);

  //POST /embeddings/backfill Admin Vector Backfill Endpoint
  router.post(
    '/embeddings/backfill',
    requireRole('admin'),
    async (req: Request, res: Response) => {
      let expensesBackfilled = 0;
      let expensesFailed = 0;

      let policiesBackfilled = 0;
      let policiesFailed = 0;

      //backfill missing embeddings in expenses table
      const missingExpenseEmbeddings = await db
        .select()
        .from(expensesTable)
        .where(isNull(expensesTable.embedding))
        .limit(50);

      if (missingExpenseEmbeddings) {
        for (const row of missingExpenseEmbeddings) {
          const vector = await tryGenerateExpenseEmbedding(row, runner);
          if (vector !== null) {
            await db
              .update(expensesTable)
              .set({ embedding: vector })
              .where(eq(expensesTable.id, row.id));
            expensesBackfilled += 1;
          } else expensesFailed += 1;
        }
        return res.status(200).json({
          message: 'Embedding backfill completed for expenses table',
          data: {
            expenses: {
              processed: missingExpenseEmbeddings.length,
              updated: expensesBackfilled,
              failed: expensesFailed,
            },
          },
        });
      }

      //backfill missing embeddings in policy table
      const missingPolicyEmbeddings = await db
        .select()
        .from(policiesTable)
        .where(isNull(policiesTable.embedding))
        .limit(50);

      if (missingPolicyEmbeddings) {
        for (const row of missingPolicyEmbeddings) {
          const vector = await tryGeneratingPolicyEmbedding(row, runner);
          if (vector != null) {
            await db
              .update(policiesTable)
              .set({ embedding: vector })
              .where(eq(policiesTable.id, row.id));
            policiesBackfilled += 1;
          } else policiesFailed += 1;
        }
        return res.status(200).json({
          message: 'Embedding backfill completed for policies table',
          data: {
            policies: {
              processed: missingPolicyEmbeddings,
              updated: policiesBackfilled,
              failed: policiesFailed,
            },
          },
        });
      }
    }
  );
  return router;
}
