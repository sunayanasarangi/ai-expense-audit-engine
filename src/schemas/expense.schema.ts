import * as z from 'zod';

//Add `as const` at the end of this array so Zod infers literal union types

import { AllowedCategories } from '../shared/constants.js';

export const expenseSchema = z.object({
  title: z
    .string({
      error: (issue) =>
        issue.input == undefined
          ? 'Title is required'
          : `Title must be text, received ${typeof issue.input}`,
    })
    .trim()
    .min(1, { message: 'Title cannot be empty' })
    .max(100, { message: 'Title cannot exceed 100 characters' }),

  amount: z
    .number({ error: 'Amount must be a number' })
    .min(0.01, { message: 'Amount must be greater than 0' }),

  category: z.enum(AllowedCategories, {
    message: `Category must be one of ${AllowedCategories.join(', ')}`,
  }),

  date: z.iso
    .date({ error: 'Date must be in YYYY-MM-DD format' })
    .optional()
    .default(() => new Date().toISOString().slice(0, 10)),

  merchant: z.string().trim().max(100).optional(),

  notes: z.string().trim().max(500).optional(),
});

export const parseReceiptSchema = z.object({
  rawText: z
    .string({
      error: (issue) =>
        issue.input == undefined
          ? 'Receipt is required'
          : `Receipt should be text, received ${typeof issue.input}`,
    })
    .trim()
    .min(5, { error: 'Receipt text must be atleast 5 characters' })
    .max(2000),
  save: z.boolean().optional().default(false),
});

export const aiExpenseExtractionSchema = z.object({
  title: z
    .string({
      error: (issue) =>
        issue.input == undefined
          ? 'Title is required'
          : `Title must be text, received ${typeof issue.input}`,
    })
    .trim()
    .min(1, { message: 'Title cannot be empty' })
    .max(100, { message: 'Title cannot exceed 100 characters' }),

  amount: z
    .number({ error: 'Amount must be a number' })
    .min(0.01, { message: 'Amount must be greater than 0' }),

  category: z.enum(AllowedCategories, {
    message: `Category must be one of ${AllowedCategories.join(', ')}`,
  }),

  date: z.iso
    .date({ error: 'Date must be in YYYY-MM-DD format' })
    .nullable()
    .describe(
      'Expense date in YYYY-MM-DD format. Convert relative terms like "yesterday" or "today" using the current date provided in the system prompt; null if no date is mentioned.'
    ),

  merchant: z.string().trim().max(100).nullable(),

  notes: z.string().trim().max(500).nullable(),
});

export const searchExpensesQuerySchema = z.object({
  q: z.string().trim().min(1, 'Search query q is required').max(500),
  //z.coerce.number() automatically converts URL query string ?limit=5 into number 5!
  limit: z.coerce.number().int().min(1).max(10).default(10),
});

export const askExpenseSchema = z.object({
  question: z.string().trim().min(3, 'Question is required').max(500),
});

export type CreateExpenseInput = z.infer<typeof expenseSchema>;

export type ParseReceiptInput = z.infer<typeof parseReceiptSchema>;
export type AIExpenseExtractionInput = z.infer<
  typeof aiExpenseExtractionSchema
>;

export type SearchExpensesQueryInput = z.infer<
  typeof searchExpensesQuerySchema
>;

export type AskExpenseSchema = z.infer<typeof askExpenseSchema>;
