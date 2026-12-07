/*This service evaluates an incoming expense against active company policies in PostgreSQL and
 * returns { auditStatus, auditNotes }
 */

import { AllowedCategories } from '../shared/constants.js';
import { db as defaultDB } from '../db/index.js';
import { and, eq } from 'drizzle-orm';
import { policiesTable } from '../db/schema.js';

export type ExpenseAuditInput = {
  amount: number;
  category: (typeof AllowedCategories)[number];
  merchant?: string | null | undefined;
};
export type ExpenseAuditResult = {
  auditStatus: 'approved' | 'flagged';
  auditNotes: string | null;
};

export async function evaluateExpenseAgainstPolicy(
  expense: ExpenseAuditInput,
  db = defaultDB
): Promise<ExpenseAuditResult> {
  // Implementation for evaluating expense against policies
  const [policy] = await db
    .select()
    .from(policiesTable)
    .where(
      and(
        eq(policiesTable.category, expense.category),
        eq(policiesTable.isActive, true)
      )
    );

  if (!policy) {
    return {
      auditStatus: 'approved',
      auditNotes: null,
    };
  }

  const violations: string[] = [];

  if (expense.amount > policy.maxAmount) {
    violations.push(
      `Amount $${expense.amount.toFixed(2)} exceeds ${expense.category} policy limit of $${policy.maxAmount.toFixed(2)} (${policy.description})`
    );
  }

  if (policy.requiresReceipt && !expense.merchant?.trim()) {
    violations.push(
      `Policy for ${expense.category} requires a verified merchant/receipt (${policy.description})`
    );
  }

  if (violations.length > 0) {
    return {
      auditStatus: 'flagged',
      auditNotes: violations.join('; '),
    };
  }

  return {
    auditStatus: 'approved',
    auditNotes: null,
  };
}
