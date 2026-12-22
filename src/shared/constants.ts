export const AllowedCategories = [
  'Food',
  'Transportation',
  'Entertainment',
  'Utilities',
  'Healthcare',
  'Shopping',
  'Other',
] as const;

export type AiProviderName =
  'gemini-3.5-flash-lite' | 'groq-openai/gpt-oss-120b';

export const EXPECTED_EMBEDDING_DIMENSIONS = 768;

export const EXPENSE_SYSTEM_PROMPT = `You are an expert receipt and expense extraction engine.
Extract structured expense data from unstructured receipt text:
- title: concise summary of the expense
- amount: positive number
- category: strictly one of ${AllowedCategories.join(', ')}
- date: YYYY-MM-DD format if an explicit or relative date is mentioned (e.g., if current date is 2026-12-03 and text says "yesterday", return "2026-12-02"); otherwise null (never invent or guess a date)
- merchant: vendor or store name if present, otherwise null
- notes: any extra relevant context if present, otherwise null.`;

export const AUDIT_SYSTEM_PROMPT =
  'You are a strict corporate expense compliance auditor. ' +
  'Evaluate the expense against the provided company policies for qualitative violations ' +
  '(e.g., alcohol, personal entertainment, split receipts, non-business items). ' +
  'Respond ONLY with valid JSON matching {"status":"approved"|"flagged","notes":string|null}. ' +
  'If approved, set notes to null. If flagged, explain the specific policy violation concisely in notes.';

export const QA_SYSTEM_PROMPT = [
  'You are an expense assistant. Answer questions strictly using the provided tools.',
  'Never invent numbers, dates, or categories that were not returned by a tool.',
  'If no matching expenses exist, state that clearly.',
].join(' ');
