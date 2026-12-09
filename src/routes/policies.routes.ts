import { Router } from 'express';
import type { Request, Response } from 'express';
import { db as defaultDb } from '../db/index.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { policiesTable } from '../db/schema.js';
import { validateSchema } from '../middleware/validate.js';
import { eq } from 'drizzle-orm';
import {
  createPolicySchema,
  updatePolicySchema,
  type CreatePolicyInput,
  type UpdatePolicyInput,
} from '../schemas/policy.schema.js';
import {
  generateEmbedding,
  tryGeneratingPolicyEmbedding,
  type EmbeddingRunner,
} from '../services/embedding.service.js';

export function createPoliciesRouter(
  db: typeof defaultDb = defaultDb,
  embedRunner: EmbeddingRunner = generateEmbedding
): Router {
  const router = Router();
  router.use(requireAuth);

  //GET '/' get all rows from policies table
  router.get('/', async (req: Request, res: Response) => {
    const policies = await db.select().from(policiesTable);
    return res.status(200).json({ data: policies });
  });

  //POST '/' Inserts a policy
  router.post(
    '/',
    requireRole('admin'),
    validateSchema(createPolicySchema),
    async (
      req: Request<Record<string, never>, unknown, CreatePolicyInput>,
      res: Response
    ) => {
      const { category, maxAmount, requiresReceipt, description, isActive } =
        req.body;

      const [existing] = await db
        .select()
        .from(policiesTable)
        .where(eq(policiesTable.category, category));

      if (existing)
        return res
          .status(409)
          .json({ error: `Policy for ${category} already exists. Use Patch` });

      const embedding = await tryGeneratingPolicyEmbedding(
        {
          category: category,
          maxAmount: maxAmount,
          requiresReceipt: requiresReceipt,
          description: description,
        },
        embedRunner
      );

      const [newPolicy] = await db
        .insert(policiesTable)
        .values({
          category,
          maxAmount,
          requiresReceipt,
          description,
          isActive,
          embedding,
        })
        .returning();

      if (!newPolicy)
        return res.status(500).json({ error: 'Failed to create Policy' });
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { embedding: _embedding, ...safePolicy } = newPolicy;

      return res.status(201).json({
        message: 'Policy successfully created',
        data: safePolicy,
      });
    }
  );

  //PATCH '/' Updates a policy
  router.patch(
    '/:id',
    requireRole('admin'),
    validateSchema(updatePolicySchema),
    async (
      req: Request<{ id: string }, unknown, UpdatePolicyInput>,
      res: Response
    ) => {
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id < 0)
        //!Number.isInteger(id) to reject NaN, 0, negative numbers, and floats
        return res.status(400).json({ error: 'Invalid Policy Id' });

      const [existing] = await db
        .select()
        .from(policiesTable)
        .where(eq(policiesTable.id, id))
        .limit(1);

      if (!existing) {
        return res.status(404).json({ error: 'Policy not found' });
      }

      const embedding = await tryGeneratingPolicyEmbedding(
        {
          category: existing.category,
          maxAmount: req.body.maxAmount ?? existing.maxAmount,
          requiresReceipt: req.body.requiresReceipt ?? existing.requiresReceipt,
          description:
            req.body.description !== undefined
              ? req.body.description
              : existing.description,
        },
        embedRunner
      );

      const [updatedPolicy] = await db
        .update(policiesTable)
        .set({ ...req.body, embedding })
        .where(eq(policiesTable.id, id))
        .returning();

      if (!updatedPolicy)
        return res.status(404).json({ error: 'Policy update failed' });

      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { embedding: _embedding, ...safePolicy } = updatedPolicy;

      return res
        .status(200)
        .json({ message: 'Update successful', data: safePolicy });
    }
  );
  return router;
}
