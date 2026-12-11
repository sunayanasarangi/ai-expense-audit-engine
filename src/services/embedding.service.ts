//convert any expense or policy into a 768-dimensional semantic vector

import { google } from '@ai-sdk/google';
import { embed } from 'ai';

import { EXPECTED_EMBEDDING_DIMENSIONS } from '../shared/constants.js';

export type EmbeddingRunner = (text: string) => Promise<Array<number>>;

const defaultEmbeddingRunner: EmbeddingRunner = async (text) => {
  const { embedding } = await embed({
    model: google.embedding('gemini-embedding-001'),
    value: text,
    providerOptions: {
      google: {
        outputDimensionality: 768,
      },
    },
  });
  return embedding;
};

export async function generateEmbedding(
  text: string,
  runner: EmbeddingRunner = defaultEmbeddingRunner
): Promise<Array<number>> {
  const embedding = await runner(text);
  if (embedding.length !== EXPECTED_EMBEDDING_DIMENSIONS)
    throw new Error(
      `Expected embedding vector of dimension ${EXPECTED_EMBEDDING_DIMENSIONS}, got ${embedding.length}`
    );
  return embedding;
}

//Create Clean Semantic Text Builders
//Raw JSON keys ({"amount": 450}) dilute semantic similarity;
// formatted natural-language descriptions produce much cleaner cosine similarity clusters:

export function buildExpenseEmbeddingText(expense: {
  title: string;
  category: string;
  merchant?: string | null;
  notes?: string | null;
}): string {
  const parts = [`Expense: ${expense.title}`, `Category: ${expense.category}`];
  if (expense.merchant?.trim()) {
    parts.push(`Merchant: ${expense.merchant.trim()}`);
  }
  if (expense.notes?.trim()) {
    parts.push(`Notes: ${expense.notes.trim()}`);
  }

  return parts.join(' | ');
}

export function buildPolicyEmbeddingText(policy: {
  category: string;
  maxAmount: number;
  requiresReceipt: boolean;
  description?: string | null;
}): string {
  const parts = [
    `Policy Category: ${policy.category}`,
    `Max Amount: ${policy.maxAmount}`,
    `Receipt Required: ${policy.requiresReceipt}`,
  ];
  if (policy.description?.trim())
    parts.push(`Rules: ${policy.description.trim()}`);

  return parts.join(' | ');
}

export async function tryGenerateExpenseEmbedding(
  expense: {
    title: string;
    category: string;
    merchant?: string | null | undefined;
    notes?: string | null | undefined;
  },
  runner: EmbeddingRunner = generateEmbedding
): Promise<Array<number> | null> {
  //Because expensesTable.embedding is nullable!
  // If Gemini's embedding endpoint temporarily rate-limits (429) or times out,
  // the employee's expense is still audited and saved cleanly (201 Created) instead of
  // failing their expense submission—and we can backfill missing embeddings later!
  try {
    const text = buildExpenseEmbeddingText(expense);
    return await generateEmbedding(text, runner);
  } catch (err) {
    console.warn('Expense embedding failed, saving without vector', err);
    return null;
  }
}

export async function tryGeneratingPolicyEmbedding(
  policy: {
    category: string;
    maxAmount: number;
    requiresReceipt: boolean;
    description?: string | null | undefined;
  },
  runner: EmbeddingRunner = generateEmbedding
): Promise<Array<number> | null> {
  try {
    const text = buildPolicyEmbeddingText(policy);
    return await generateEmbedding(text, runner);
  } catch (err) {
    console.warn('Policy embedding failed, saving without vector', err);
    return null;
  }
}
