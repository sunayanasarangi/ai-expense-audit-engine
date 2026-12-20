/*This service evaluates an incoming expense against active company policies in PostgreSQL and
 * returns { auditStatus, auditNotes }. Updated so it combines semantic vector retrieval with structured
 * LLM compliance reasoning. Falls back to category maching
 */

import * as z from 'zod';
import { AllowedCategories, AUDIT_SYSTEM_PROMPT } from '../shared/constants.js';
import { db as defaultDB } from '../db/index.js';
import { and, cosineDistance, eq, isNotNull, asc } from 'drizzle-orm';
import { policiesTable } from '../db/schema.js';
import { generateText, Output } from 'ai';
import { google } from '@ai-sdk/google';
import { groq } from '@ai-sdk/groq';

const aiAuditResponseSchema = z.object({
  status: z.enum(['approved', 'flagged']),
  notes: z.string().nullable(),
});

export type AiProviderName =
  'gemini-3.5-flash-lite' | 'groq-openai/gpt-oss-120b';

export type AiAuditVerdict = z.infer<typeof aiAuditResponseSchema>;

export type ModelAuditRunner = (
  provider: AiProviderName,
  prompt: string
) => Promise<AiAuditVerdict>;

export async function auditWithModel(
  provider: AiProviderName,
  prompt: string
): Promise<AiAuditVerdict> {
  const model =
    provider === 'gemini-3.5-flash-lite'
      ? google('gemini-3.5-flash-lite')
      : groq('openai/gpt-oss-120b');
  const { output } = await generateText({
    model,
    output: Output.object({ schema: aiAuditResponseSchema }),
    system: AUDIT_SYSTEM_PROMPT,
    prompt,
  });

  return aiAuditResponseSchema.parse(output);
}

export async function defaultAuditRunner(
  prompt: string,
  runner: ModelAuditRunner = auditWithModel
): Promise<AiAuditVerdict> {
  try {
    return await runner('gemini-3.5-flash-lite', prompt);
  } catch (primaryError) {
    console.warn(
      'Policy audit Gemini failed, falling back to Groq',
      primaryError
    );
    return await runner('groq-openai/gpt-oss-120b', prompt);
  }
}

export type ExpenseAuditInput = {
  amount: number;
  category: (typeof AllowedCategories)[number];
  merchant?: string | null | undefined;
  //with below fields the vector query and LLM compliance check have full context
  title?: string;
  notes?: string | null;
  embedding?: Array<number> | null;
};
export type ExpenseAuditResult = {
  auditStatus: 'approved' | 'flagged';
  auditNotes: string | null;
  //with below field POST /expenses/:id/audit (and audit logs) can surface which policy rules were evaluated
  matchedPolicies?: MatchedPolicies;
};

export type MatchedPolicies = Array<{
  id: number;
  category: string;
  maxAmount: number;
  requiresReceipt: boolean;
  description: string;
  similarity: number | null;
}>;

async function findRelevantPolicies(
  expense: ExpenseAuditInput,
  db = defaultDB
): Promise<MatchedPolicies> {
  //expense.embedding rules out null and undefines, expense.embedding.length rules out empty array
  if (expense.embedding && expense.embedding.length > 0) {
    const distance = cosineDistance(policiesTable.embedding, expense.embedding);
    const semanticRows = await db
      .select({
        id: policiesTable.id,
        category: policiesTable.category,
        maxAmount: policiesTable.maxAmount,
        requiresReceipt: policiesTable.requiresReceipt,
        description: policiesTable.description,
        distance,
      })
      .from(policiesTable)
      .where(
        and(
          eq(policiesTable.isActive, true),
          isNotNull(policiesTable.embedding)
        )
      )
      .orderBy(asc(distance))
      .limit(3);

    if (semanticRows.length > 0)
      return semanticRows.map((row) => ({
        id: row.id,
        category: row.category,
        maxAmount: row.maxAmount,
        requiresReceipt: row.requiresReceipt,
        description: row.description,
        similarity: Number((1 - Number(row.distance)).toFixed(4)),
      }));
  }
  const fallbackRows = await db
    .select()
    .from(policiesTable)
    .where(
      and(
        eq(policiesTable.category, expense.category),
        eq(policiesTable.isActive, true)
      )
    );
  return fallbackRows.map((row) => ({
    id: row.id,
    category: row.category,
    maxAmount: row.maxAmount,
    requiresReceipt: row.requiresReceipt,
    description: row.description,
    similarity: null,
  }));
}

export async function evaluateExpenseAgainstPolicy(
  expense: ExpenseAuditInput,
  db = defaultDB,
  modelAuditRunner: ModelAuditRunner = auditWithModel
): Promise<ExpenseAuditResult> {
  // Implementation for evaluating expense against policies

  const matchedPolicies: MatchedPolicies = await findRelevantPolicies(
    expense,
    db
  );

  if (matchedPolicies.length === 0) {
    return {
      auditStatus: 'approved',
      auditNotes: null,
      matchedPolicies: [],
    };
  }
  const violations: string[] = [];
  // Apply numeric limits only to the top-1 closest policy and any policy matching the expense category,
  // avoiding false positives from unrelated secondary semantic neighbors.
  const primaryPolicy = matchedPolicies[0];
  //idx===0 filters and returns the first element
  const deterministicPolicies = matchedPolicies.filter(
    (p, idx) => idx === 0 || p.category === expense.category
  );

  for (const policy of deterministicPolicies) {
    if (expense.amount > policy.maxAmount) {
      violations.push(
        `Amount $${expense.amount.toFixed(2)} exceeds ${policy.category} policy limit of $${policy.maxAmount.toFixed(2)} (${policy.description})`
      );
    }

    if (policy.requiresReceipt && !expense.merchant?.trim()) {
      violations.push(
        `Policy for ${policy.category} requires a verified merchant/receipt (${policy.description})`
      );
    }
  }

  // Pass all top-matched policies to the LLM for qualitative compliance reasoning
  const policyContext = matchedPolicies
    .map(
      (p, i) =>
        `${i + 1}. [${p.category}] Max: $${p.maxAmount}, Receipt Required: ${p.requiresReceipt} — ${p.description}`
    )
    .join('\n');

  const prompt = [
    `Expense Title: ${expense.title ?? 'N/A'}`,
    `Category: ${expense.category}`,
    `Amount: $${expense.amount.toFixed(2)}`,
    `Merchant: ${expense.merchant?.trim() || 'None'} `,
    `Notes: ${expense.notes?.trim() || 'None'} `,
    `Top Policy (${primaryPolicy?.category ?? expense.category}) + Related Policies: `,
    policyContext,
  ].join('\n');

  try {
    const aiVerdict = await defaultAuditRunner(prompt, modelAuditRunner);
    if (aiVerdict.status === 'flagged' && aiVerdict.notes?.trim())
      violations.push(aiVerdict.notes.trim());
  } catch (auditError) {
    console.warn(
      'Policy Audit AI providers failed, keeping deterministic violations: ',
      auditError
    );
  }

  if (violations.length > 0) {
    return {
      auditStatus: 'flagged',
      auditNotes: violations.join('; '),
      matchedPolicies,
    };
  }

  return {
    auditStatus: 'approved',
    auditNotes: null,
    matchedPolicies,
  };
}
