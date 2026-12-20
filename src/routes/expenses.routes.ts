import { Router } from 'express';
import type { Request, Response } from 'express';
import * as z from 'zod';

import { validateSchema } from '../middleware/validate.js';

import {
  askExpenseSchema,
  expenseSchema,
  parseReceiptSchema,
  searchExpensesQuerySchema,
} from '../schemas/expense.schema.js';

import {
  parseExpenseFromText,
  type ParsedExpenseResult,
} from '../services/expense-parser.service.js';
import {
  auditWithModel,
  evaluateExpenseAgainstPolicy,
  type ModelAuditRunner,
} from '../services/policy-audit.service.js';
import type {
  AskExpenseSchema,
  CreateExpenseInput,
  SearchExpensesQueryInput,
} from '../schemas/expense.schema.js';
import type { ParseReceiptInput } from '../schemas/expense.schema.js';

import { db as defaultDb } from '../db/index.js';
import { expensesTable } from '../db/schema.js';
import {
  cosineDistance,
  desc,
  eq,
  isNotNull,
  asc,
  and,
  sql,
} from 'drizzle-orm';
import { requireAuth } from '../middleware/auth.js';
import {
  generateEmbedding,
  tryGenerateExpenseEmbedding,
  type EmbeddingRunner,
} from '../services/embedding.service.js';
import {
  askExpensesWithTools,
  type ExpenseQaFn,
  type AskExpensesResult,
} from '../services/expense-qa.service.js';

export type ExpenseParserFn = (rawText: string) => Promise<ParsedExpenseResult>;

export function createExpensesRouter(
  db: typeof defaultDb = defaultDb,
  parseFn: ExpenseParserFn = parseExpenseFromText,
  embedRunner: EmbeddingRunner = generateEmbedding,
  modelAuditRunner: ModelAuditRunner = auditWithModel,
  qaFn: ExpenseQaFn = (userId: number, question: string) =>
    askExpensesWithTools(db, userId, question)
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

      const embedding = await tryGenerateExpenseEmbedding(
        {
          title: req.body.title,
          category: req.body.category,
          merchant: req.body.merchant,
          notes: req.body.notes,
        },
        embedRunner
      );

      const auditResult = await evaluateExpenseAgainstPolicy(
        {
          title: req.body.title,
          amount: req.body.amount,
          category: req.body.category,
          merchant: req.body.merchant,
          notes: req.body.notes,
          embedding,
        },
        db,
        modelAuditRunner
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
        const embedding = await tryGenerateExpenseEmbedding(
          {
            title: parsedExpense.data.title,
            category: parsedExpense.data.category,
            merchant: parsedExpense.data.merchant,
            notes: parsedExpense.data.notes,
          },
          embedRunner
        );

        const auditResult = await evaluateExpenseAgainstPolicy(
          {
            title: parsedExpense.data.title,
            amount: parsedExpense.data.amount,
            category: parsedExpense.data.category,
            merchant: parsedExpense.data.merchant,
            notes: parsedExpense.data.notes,
            embedding,
          },
          db,
          modelAuditRunner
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

  //GET /search (semantic search)
  //should be mounted above any /:id routes if you add those later, using requireAuth
  router.get(
    '/search',
    async (
      req: Request<Record<string, never>, unknown, SearchExpensesQueryInput>,
      res: Response
    ) => {
      if (!req.user) return res.status(401).json({ error: 'Unauthorised' });
      //validateSchema validates req.body. We validate the req.query using safeParse
      const parsedQuery = searchExpensesQuerySchema.safeParse(req.query);
      if (!parsedQuery.success) {
        return res.status(400).json({
          error: 'Validation failed',
          details: z.flattenError(parsedQuery.error),
        });
      }
      const { q, limit } = parsedQuery.data;
      let queryVector: number[];
      try {
        queryVector = await generateEmbedding(q, embedRunner);
      } catch (err) {
        console.warn('Semantic search query embedding failed', err);
        return res
          .status(503)
          .json({ error: 'Semantic search is temporarily unavailable' });
      }

      //Drizzle ORM helper that compiles to SQL: expenses.embedding <=> '[0.02, 0.05, ...]'
      const distance = cosineDistance(expensesTable.embedding, queryVector);
      //Inverts the distance back into cosine similarity (1 - (1 - cosine_similarity) = cosine_similarity),
      // so an exact semantic match returns 1.0 instead of 0.0
      const similarity = sql<number>`1-(${distance})`;

      const matches = await db
        .select({
          id: expensesTable.id,
          userId: expensesTable.userId,
          title: expensesTable.title,
          amount: expensesTable.amount,
          category: expensesTable.category,
          merchant: expensesTable.merchant,
          notes: expensesTable.notes,
          date: expensesTable.date,
          auditStatus: expensesTable.auditStatus,
          auditNotes: expensesTable.auditNotes,
          createdAt: expensesTable.createdAt,
          similarity,
        })
        .from(expensesTable)
        .where(
          and(
            eq(expensesTable.userId, req.user.id),
            isNotNull(expensesTable.embedding)
          )
        )
        .orderBy(asc(distance))
        .limit(limit);

      return res.status(200).json({
        query: q,
        data: matches.map((row) => ({
          ...row,
          similarity: Number(Number(row.similarity).toFixed(4)),
        })),
      });
    }
  );

  //POST /:id/audit (on-demand semantic + AI compliance re-audit)
  router.post('/:id/audit', async (req: Request, res: Response) => {
    if (!req.user) return res.status(401).json({ error: 'Unauthorised' });
    const rawId = Number(req.params.id);
    if (!Number.isInteger(rawId) || rawId < 0)
      return res.status(400).json({ error: 'Invalid expense Id' });

    const [expense] = await db
      .select()
      .from(expensesTable)
      .where(
        and(eq(expensesTable.id, rawId), eq(expensesTable.userId, req.user.id))
      );

    if (!expense) return res.status(404).json({ error: 'Expense not found' });

    const embedding =
      expense.embedding && expense.embedding.length > 0
        ? expense.embedding
        : await tryGenerateExpenseEmbedding(
            {
              title: expense.title,
              category: expense.category,
              merchant: expense.merchant,
              notes: expense.notes,
            },
            embedRunner
          );

    const auditResult = await evaluateExpenseAgainstPolicy(
      {
        title: expense.title,
        amount: expense.amount,
        category: expense.category,
        merchant: expense.merchant,
        notes: expense.notes,
        embedding,
      },
      db,
      modelAuditRunner
    );

    const [updatedExpense] = await db
      .update(expensesTable)
      .set({
        auditStatus: auditResult.auditStatus,
        auditNotes: auditResult.auditNotes,
        embedding,
      })
      .where(
        and(eq(expensesTable.id, rawId), eq(expensesTable.userId, req.user.id))
      )
      .returning();

    if (!updatedExpense)
      return res.status(500).json({ error: 'Failed to update expense audit' });

    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { embedding: _embedding, ...safeExpense } = updatedExpense;

    return res.status(200).json({
      message: 'Expense audit completed',
      data: safeExpense,
      matchedPolicies: auditResult.matchedPolicies ?? [],
    });
  });

  //POST /ask
  router.post(
    '/ask',
    validateSchema(askExpenseSchema),
    async (
      req: Request<Record<string, never>, unknown, AskExpenseSchema>,
      res: Response
    ) => {
      if (!req.user) return res.status(401).json({ error: 'Unauthorised' });
      let result: AskExpensesResult;

      try {
        result = await qaFn(req.user.id, req.body.question);
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : 'All AI Q&A providers are currently unavailable';
        return res.status(503).json({ error: message });
      }

      return res.status(200).json({
        data: result,
      });
    }
  );

  return router;
}
