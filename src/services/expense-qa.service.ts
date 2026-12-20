import { tool, generateText, stepCountIs } from 'ai';
import * as z from 'zod';
import { sql, eq, and, or, gte, lt, ilike, desc, like } from 'drizzle-orm';
import { google } from '@ai-sdk/google';
import { groq } from '@ai-sdk/groq';

import { db as defaultDB } from '../db/index.js';
import { expensesTable } from '../db/schema.js';
import { AllowedCategories, QA_SYSTEM_PROMPT } from '../shared/constants.js';

export type AskExpensesResult = {
  answer: string;
  toolsUsed: Array<string>;
  provider: AiProviderName;
  fallbackTriggered: boolean;
};

export type AiProviderName =
  'gemini-3.5-flash-lite' | 'groq-openai/gpt-oss-120b';

export type ModelQaRunner = (
  provider: AiProviderName,
  system: string,
  question: string,
  tools: ExpenseTools
) => Promise<{ text: string; toolsUsed: Array<string> }>;

export const defaultQaRunner: ModelQaRunner = async (
  provider,
  system,
  question,
  tools
) => {
  // 1. Translate app's provider name into a Vercel AI SDK model object
  const model =
    provider === 'gemini-3.5-flash-lite'
      ? google('gemini-3.5-flash-lite')
      : groq('openai/gpt-oss-120b');

  // 2. Run the multi-step tool loop (up to 5 LLM <-> tool round-trips)
  const result = await generateText({
    model,
    system,
    prompt: question,
    tools,
    stopWhen: stepCountIs(5),
  });

  // 3. Collect unique tool names invoked across all steps in order
  //3.1 Collect every tool name called across all steps (may include duplicates)
  const allToolNames: Array<string> = [];
  for (const step of result.steps) {
    for (const call of step.toolCalls) {
      allToolNames.push(call.toolName);
    }
  }
  //3.2 Remove duplicates while keeping the order each tool was called first
  const uniqueToolNames = new Set(allToolNames);
  //3.3 Convert the set back to Array for Json and return type
  const toolsUsed = Array.from(uniqueToolNames);

  //4. Return only the clean summary expected by askExpensesWithTools
  return { text: result.text, toolsUsed };
};

export type ExpenseQaFn = (
  userID: number,
  question: string
) => Promise<AskExpensesResult>;

export function createExpenseTools(db = defaultDB, userId: number) {
  return {
    getMonthlySpendByCategory: tool({
      description:
        'Get total spending grouped by category for a specific calendar year and month (1-12).',
      inputSchema: z.object({
        year: z.number().min(2000).max(2100),
        month: z.number().min(1).max(12),
      }),
      execute: async ({ year, month }) => {
        const startDate = `${year}-${String(month).padStart(2, '0')}-01`;
        const nextYear = month === 12 ? year + 1 : year;
        const nextMonth = month === 12 ? 1 : month + 1;
        const endDate = `${nextYear}-${String(nextMonth).padStart(2, '0')}-01`;

        const rows = await db
          .select({
            category: expensesTable.category,
            total: sql<number>`COALESCE(SUM(${expensesTable.amount}), 0)`,
          })
          .from(expensesTable)
          .where(
            and(
              eq(expensesTable.userId, userId),
              gte(expensesTable.date, startDate),
              lt(expensesTable.date, endDate)
            )
          )
          .groupBy(expensesTable.category);

        return rows.map((row) => ({
          category: row.category,
          total: Number(row.total),
        }));
      },
    }),
    searchTransactions: tool({
      description:
        'Search personal expense transactions by keyword in title, merchant, or notes, optionally filtered by category.',
      inputSchema: z.object({
        query: z.string().min(1),
        category: z.enum(AllowedCategories).optional(),
        limit: z.number().int().min(1).max(20).default(10),
      }),
      execute: async ({ query, category, limit }) => {
        const pattern = `%${query}%`;
        const rows = await db
          .select({
            id: expensesTable.id,
            title: expensesTable.title,
            amount: expensesTable.amount,
            category: expensesTable.category,
            date: expensesTable.date,
            merchant: expensesTable.merchant,
            notes: expensesTable.notes,
          })
          .from(expensesTable)
          .where(
            and(
              eq(expensesTable.userId, userId),
              or(
                ilike(expensesTable.title, pattern),
                ilike(expensesTable.merchant, pattern),
                ilike(expensesTable.notes, pattern)
              ),
              category ? eq(expensesTable.category, category) : undefined
            )
          )
          .orderBy(desc(expensesTable.date))
          .limit(limit);

        return rows.map((row) => ({
          id: row.id,
          title: row.title,
          amount: Number(row.amount),
          merchant: row.merchant,
          notes: row.notes,
          date: row.date,
          category: row.category,
        }));
      },
    }),
    compareMonths: tool({
      description:
        'Compare total spending and transaction counts between two months formatted as YYYY-MM. ' +
        'Returns difference as monthB.total - monthA.total (negative means spending decreased in monthB).',
      inputSchema: z.object({
        monthA: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
        monthB: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
        category: z.enum(AllowedCategories).optional(),
      }),
      execute: async ({ monthA, monthB, category }) => {
        const summarizeMonth = async (
          month: string
        ): Promise<{ month: string; total: number; count: number }> => {
          const conditions = [
            eq(expensesTable.userId, userId),
            like(expensesTable.date, `${month}-%`),
          ];

          if (category) conditions.push(eq(expensesTable.category, category));

          const [row] = await db
            .select({
              count: sql<number>`COUNT(*)`,
              total: sql<number>`COALESCE(SUM(${expensesTable.amount}), 0)`,
            })
            .from(expensesTable)
            .where(and(...conditions));

          return {
            month,
            total: Number(row?.total ?? 0),
            count: Number(row?.count ?? 0),
          };
        };

        const [summaryA, summaryB] = await Promise.all([
          summarizeMonth(monthA),
          summarizeMonth(monthB),
        ]);

        const difference = Number((summaryB.total - summaryA.total).toFixed(2));

        return {
          monthA: summaryA,
          monthB: summaryB,
          difference,
        };
      },
    }),
  };
}

export async function askExpensesWithTools(
  db = defaultDB,
  userId: number,
  question: string,
  runner: ModelQaRunner = defaultQaRunner
): Promise<AskExpensesResult> {
  // 1. Build tools bound to this authenticated userId (never from LLM input)
  const tools = createExpenseTools(db, userId);

  // 2. Append today's YYYY-MM-DD date so relative terms ("this month", "last month") resolve
  const today = new Date().toISOString().slice(0, 10);
  const system = `${QA_SYSTEM_PROMPT}\nCurrent date: ${today}.`;

  // 3. Try primary provider (Gemini)
  try {
    const { text, toolsUsed } = await runner(
      'gemini-3.5-flash-lite',
      system,
      question,
      tools
    );
    return {
      answer: text,
      toolsUsed,
      provider: 'gemini-3.5-flash-lite',
      fallbackTriggered: false,
    };
  } catch (primaryError) {
    console.warn(
      'Expense Q&A primary provider (Gemini) failed, falling back to Groq',
      primaryError
    );
  }

  // 4. Try fallback provider (Groq)
  try {
    const { text, toolsUsed } = await runner(
      'groq-openai/gpt-oss-120b',
      system,
      question,
      tools
    );
    return {
      answer: text,
      toolsUsed,
      provider: 'groq-openai/gpt-oss-120b',
      fallbackTriggered: true,
    };
  } catch (secondaryError) {
    console.error('Expense Q&A Groq failed:', secondaryError);
    throw Object.assign(
      new Error('All AI Q&A providers are currently unavailable'),
      { status: 503 }
    );
  }
}

export type ExpenseTools = ReturnType<typeof createExpenseTools>;
