import { AllowedCategories } from '../shared/constants.js';
import {
  pgTable,
  pgEnum,
  integer,
  serial,
  text,
  doublePrecision,
  boolean,
} from 'drizzle-orm/pg-core';

export const roleEnum = pgEnum('role', ['employee', 'admin']);
export const categoryEnum = pgEnum('category', AllowedCategories);
export const auditStatusEnum = pgEnum('audit_status', ['approved', 'flagged']);

export const usersTable = pgTable('users', {
  id: serial('id').primaryKey(),
  username: text('username').notNull(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  role: roleEnum('role').default('employee').notNull(),
  createdAt: text('created_at')
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const expensesTable = pgTable('expenses', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  amount: doublePrecision('amount').notNull(),
  category: categoryEnum('category').notNull(),
  date: text('date').notNull(),
  merchant: text('merchant'),
  notes: text('notes'),
  createdAt: text('created_at')
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  userId: integer('user_id')
    .notNull()
    .references(() => usersTable.id, { onDelete: 'cascade' }),
  auditStatus: auditStatusEnum('audit_status').default('approved').notNull(),
  auditNotes: text('audit_notes'),
});

export const policiesTable = pgTable('policies', {
  id: serial('id').primaryKey(),
  category: categoryEnum('category').notNull().unique(),
  maxAmount: doublePrecision('max_amount').notNull(),
  requiresReceipt: boolean('requires_receipt').default(false).notNull(),
  description: text('description').notNull(),
  isActive: boolean('is_active').default(true).notNull(),
  createdAt: text('created_at')
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export type UserRecord = typeof usersTable.$inferSelect;
export type NewUser = typeof usersTable.$inferInsert;

export type ExpenseRecord = typeof expensesTable.$inferSelect;
export type NewExpense = typeof expensesTable.$inferInsert;

export type PolicyRecord = typeof policiesTable.$inferSelect;
export type NewPolicy = typeof policiesTable.$inferInsert;
