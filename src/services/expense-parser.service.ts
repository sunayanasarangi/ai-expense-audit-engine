import { generateText, Output } from 'ai';
import { google } from '@ai-sdk/google';
import { groq } from '@ai-sdk/groq';

import {
  aiExpenseExtractionSchema,
  expenseSchema,
  type CreateExpenseInput,
} from '../schemas/expense.schema.js';

import { EXPENSE_SYSTEM_PROMPT } from '../shared/constants.js';

export type AiProviderName =
  'gemini-3.5-flash-lite' | 'groq-openai/gpt-oss-120b';

export interface ParsedExpenseResult {
  data: CreateExpenseInput;
  provider: AiProviderName;
  fallbackTriggered: boolean;
}

export async function extractWithModel(
  provider: AiProviderName,
  //model: LanguageModel,
  rawText: string
): Promise<CreateExpenseInput> {
  const model =
    provider === 'gemini-3.5-flash-lite'
      ? google('gemini-3.5-flash-lite')
      : groq('openai/gpt-oss-120b');

  const today = new Date().toISOString().slice(0, 10);
  const { output } = await generateText({
    model,
    output: Output.object({ schema: aiExpenseExtractionSchema }),
    system: `${EXPENSE_SYSTEM_PROMPT}\nCurrent date: ${today}.`,
    prompt: rawText,
  });

  return expenseSchema.parse({
    ...output,
    date: output.date ?? undefined,
    merchant: output.merchant ?? undefined,
    notes: output.notes ?? undefined,
  });
}

export type ModelExtractorFunction = (
  provider: AiProviderName,
  //model: LanguageModel,
  rawText: string
) => Promise<CreateExpenseInput>;

export async function parseExpenseFromText(
  rawText: string,
  runner: ModelExtractorFunction = extractWithModel
): Promise<ParsedExpenseResult> {
  try {
    //const data = await runner(google('gemini-3.5-flash-lite'), rawText);
    const data = await runner('gemini-3.5-flash-lite', rawText);
    return {
      data,
      provider: 'gemini-3.5-flash-lite',
      fallbackTriggered: false,
    };
  } catch (primaryError) {
    console.warn(
      'Expense Parser Gemini failed, falling back to Groq:',
      primaryError
    );
  }
  try {
    const data = await runner('groq-openai/gpt-oss-120b', rawText);
    return {
      data,
      provider: 'groq-openai/gpt-oss-120b',
      fallbackTriggered: true,
    };
  } catch (secondaryError) {
    console.error('Expense Parser Groq failed:', secondaryError);
    throw Object.assign(
      new Error('All AI extraction providers are currently unavailable'),
      { status: 503 }
    );
  }
}
