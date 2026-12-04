//import { int, real, text } from 'drizzle-orm/sqlite-core';
import { pgTable, serial, text, doublePrecision } from 'drizzle-orm/pg-core';

export const usersTable = pgTable('users', {
  id: serial('id').primaryKey(),
  username: text('username').notNull(),
  email: text('email').notNull().unique(),
  passwordHash: text('password_hash').notNull(),
  createdAt: text('created_at')
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const expensesTable = pgTable('expenses', {
  id: serial('id').primaryKey(),
  title: text('title').notNull(),
  amount: doublePrecision('amount').notNull(),
  category: text('category').notNull(),
  date: text('date').notNull(),
  merchant: text('merchant'),
  notes: text('notes'),
  createdAt: text('created_at')
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  userId: serial('user_id')
    .notNull()
    .references(() => usersTable.id, { onDelete: 'cascade' }),
});

export type UserRecord = typeof usersTable.$inferSelect;
export type NewUser = typeof usersTable.$inferInsert;

export type ExpenseRecord = typeof expensesTable.$inferSelect;
export type NewExpense = typeof expensesTable.$inferInsert;
