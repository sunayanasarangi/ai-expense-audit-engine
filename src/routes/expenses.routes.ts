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
import type { CreateExpenseInput } from '../schemas/expense.schema.js';
import type { ParseReceiptInput } from '../schemas/expense.schema.js';

import { db as defaultDb } from '../db/index.js';
import { expensesTable } from '../db/schema.js';
import { desc, eq } from 'drizzle-orm';
import { requireAuth } from '../middleware/auth.js';

export type ExpenseParserFn = (rawText: string) => Promise<ParsedExpenseResult>;

export function createExpensesRouter(
  db: typeof defaultDb = defaultDb,
  parseFn: ExpenseParserFn = parseExpenseFromText
): Router {
  const router = Router();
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
      const [createdExpense] = await db
        .insert(expensesTable)
        .values({ ...req.body, userId: req.user.id }) //...req.body object spread to include req.user.id
        .returning();

      res.status(201).json({
        message: 'Expense created successfully',
        data: createdExpense,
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
      const parsedExpense = await parseFn(req.body.rawText);
      return res.status(200).json({
        message: 'Receipt parsed successfully',
        data: parsedExpense.data,
        provider: parsedExpense.provider,
        fallbackTriggered: parsedExpense.fallbackTriggered,
      });
    }
  );
  return router;
}
