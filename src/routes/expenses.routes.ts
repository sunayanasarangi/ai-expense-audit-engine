import { Router } from 'express';
import type { Request, Response } from 'express';

import { validateSchema } from '../middleware/validate.js';

import {
  expenseSchema,
  parseReceiptSchema,
} from '../schemas/expense.schema.js';

import {
  parseExpenseFromText,
  type ParsedExpenseResult,
} from '../services/expense-parser.service.js';
import { evaluateExpenseAgainstPolicy } from '../services/policy-audit.service.js';
import type { CreateExpenseInput } from '../schemas/expense.schema.js';
import type { ParseReceiptInput } from '../schemas/expense.schema.js';

import { db as defaultDb } from '../db/index.js';
import { expensesTable } from '../db/schema.js';
import { desc, eq } from 'drizzle-orm';
import { requireAuth } from '../middleware/auth.js';
import {
  generateEmbedding,
  tryGenerateExpenseEmbedding,
  type EmbeddingRunner,
} from '../services/embedding.service.js';

export type ExpenseParserFn = (rawText: string) => Promise<ParsedExpenseResult>;

export function createExpensesRouter(
  db: typeof defaultDb = defaultDb,
  parseFn: ExpenseParserFn = parseExpenseFromText,
  embedRunner: EmbeddingRunner = generateEmbedding
): Router {
  const router = Router();
  //this ensures all endpoints require a valid JWT
  router.use(requireAuth);

  // POST / (Insert & Return Created Row):
  router.post(
    '/',
    validateSchema(expenseSchema),
    async (
      req: Request<Record<string, never>, unknown, CreateExpenseInput>,
      res: Response
    ) => {
      if (!req.user) return res.status(401).json({ error: 'Unauthorised' });
      const auditResult = await evaluateExpenseAgainstPolicy(
        {
          amount: req.body.amount,
          category: req.body.category,
          merchant: req.body.merchant,
        },
        db
      );

      const embedding = await tryGenerateExpenseEmbedding(
        {
          title: req.body.title,
          category: req.body.category,
          merchant: req.body.merchant,
          notes: req.body.notes,
        },
        embedRunner
      );

      const [createdExpense] = await db
        .insert(expensesTable)
        .values({
          ...req.body,
          userId: req.user.id,
          auditStatus: auditResult.auditStatus,
          auditNotes: auditResult.auditNotes,
          embedding: embedding,
        }) //...req.body object spread to include req.user.id
        .returning();

      if (!createdExpense)
        return res.status(500).json({ error: 'Failed to create Expense' });

      // eslint-disable-next-line @typescript-eslint/no-unused-vars
      const { embedding: _embedding, ...safeExpense } = createdExpense;

      res.status(201).json({
        message: 'Expense created successfully',
        data: safeExpense,
      });
    }
  );

  // GET / (Return All Rows):
  router.get('/', async (req: Request, res: Response) => {
    if (!req.user) return res.status(401).json({ error: 'Unauthorised' });
    //Query all rows sorted newest-first
    const expenses = await db
      .select()
      .from(expensesTable)
      .where(eq(expensesTable.userId, req.user.id))
      .orderBy(desc(expensesTable.createdAt));
    res.status(200).json({ data: expenses });
  });

  //POST /parse (parse an expense)
  router.post(
    '/parse',
    validateSchema(parseReceiptSchema),
    async (
      req: Request<Record<string, never>, unknown, ParseReceiptInput>,
      res: Response
    ) => {
      if (!req.user) return res.status(401).json({ error: 'Unauthorised' });
      const { rawText, save } = req.body;
      const parsedExpense = await parseFn(rawText);
      if (save) {
        const auditResult = await evaluateExpenseAgainstPolicy(
          {
            amount: parsedExpense.data.amount,
            category: parsedExpense.data.category,
            merchant: parsedExpense.data.merchant,
          },
          db
        );
        const embedding = await tryGenerateExpenseEmbedding(
          {
            title: parsedExpense.data.title,
            category: parsedExpense.data.category,
            merchant: parsedExpense.data.merchant,
            notes: parsedExpense.data.notes,
          },
          embedRunner
        );
        const [createdExpense] = await db
          .insert(expensesTable)
          .values({
            ...parsedExpense.data,
            userId: req.user.id,
            auditStatus: auditResult.auditStatus,
            auditNotes: auditResult.auditNotes,
            embedding: embedding,
          })
          .returning();
        if (!createdExpense)
          return res.status(500).json({ error: 'Failed to create Expense' });

        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { embedding: _embedding, ...safeExpense } = createdExpense;

        return res.status(201).json({
          message: 'Receipt parsed and saved successfully',
          data: safeExpense,
          provider: parsedExpense.provider,
          fallbackTriggered: parsedExpense.fallbackTriggered,
        });
      } else {
        return res.status(200).json({
          message: 'Receipt parsed successfully',
          data: parsedExpense.data,
          provider: parsedExpense.provider,
          fallbackTriggered: parsedExpense.fallbackTriggered,
        });
      }
    }
  );
  return router;
}
