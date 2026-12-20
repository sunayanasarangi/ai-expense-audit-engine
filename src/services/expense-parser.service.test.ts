import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  parseExpenseFromText,
  type ModelExtractorFunction,
} from './expense-parser.service.js';

describe('parseExpenseFromText', () => {
  it('should parse expense from text using the default model extractor', async () => {
    const mockRunner: ModelExtractorFunction = async (_provider, rawText) => ({
      title: 'Coffee Meeting',
      amount: 14.5,
      category: 'Food',
      merchant: 'Starbucks',
      description: rawText,
      date: new Date().toISOString(),
    });

    const rawText = 'Coffee Meeting at Starbucks for $14.50';
    const result = await parseExpenseFromText(rawText, mockRunner);
    assert.strictEqual(result.data.title, 'Coffee Meeting');
    assert.strictEqual(result.data.amount, 14.5);
    assert.strictEqual(result.data.category, 'Food');
    assert.strictEqual(result.data.merchant, 'Starbucks');
    assert.strictEqual(result.provider, 'gemini-3.5-flash-lite');
    assert.strictEqual(result.fallbackTriggered, false);
  });
  it('should fallback to the secondary model extractor if the primary fails', async () => {
    let calls = 0;
    const failoverRunner: ModelExtractorFunction = async () => {
      calls += 1;
      if (calls === 1) {
        throw new Error('429 Rate limit exceeded');
      }
      // Simulate Groq succeeding on attempt #2
      return {
        title: 'Airport Uber',
        amount: 38.5,
        category: 'Transportation',
        date: '2026-12-03',
        merchant: 'Uber',
      };
    };
    const result = await parseExpenseFromText('Uber 38.50', failoverRunner);
    // 4. Verify runner was called twice and Groq took over
    assert.strictEqual(calls, 2);
    assert.strictEqual(result.provider, 'groq-openai/gpt-oss-120b');
    assert.strictEqual(result.fallbackTriggered, true);
  });
});
