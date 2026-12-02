import * as z from 'zod';

//Add `as const` at the end of this array so Zod infers literal union types

export const AllowedCategories = [
  'Food',
  'Transportation',
  'Entertainment',
  'Utilities',
  'Healthcare',
  'Shopping',
  'Other',
] as const;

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

  date: z.iso.date({ error: 'Date must be in YYYY-MM-DD format' }).nullable(),

  merchant: z.string().trim().max(100).nullable(),

  notes: z.string().trim().max(500).nullable(),
});

export type CreateExpenseInput = z.infer<typeof expenseSchema>;

export type ParseReceiptInput = z.infer<typeof parseReceiptSchema>;
export type AIExpenseExtractionInput = z.infer<
  typeof aiExpenseExtractionSchema
>;
