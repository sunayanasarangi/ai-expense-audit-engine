import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  generateEmbedding,
  buildExpenseEmbeddingText,
  buildPolicyEmbeddingText,
} from './embedding.service.js';

describe('build embedding expense and policy texts', () => {
  it('formats expense text without null or undefined placeholders', () => {
    const expenseText = buildExpenseEmbeddingText({
      title: 'Team Lunch',
      category: 'Food',
      merchant: null,
      notes: '   ',
    });
    assert.equal(expenseText, 'Expense: Team Lunch | Category: Food');
  });
  it('formats policy text with description when provided', () => {
    const policyText = buildPolicyEmbeddingText({
      category: 'Food',
      maxAmount: 1000,
      requiresReceipt: true,
      description: 'Meals during client travel only',
    });
    assert.equal(
      policyText,
      'Policy Category: Food | Max Amount: 1000 | Receipt Required: true | Rules: Meals during client travel only'
    );
  });
  it('formats policy text cleanly when description is null or empty', () => {
    const text = buildPolicyEmbeddingText({
      category: 'Transportation',
      maxAmount: 500,
      requiresReceipt: false,
      description: null,
    });

    assert.equal(
      text,
      'Policy Category: Transportation | Max Amount: 500 | Receipt Required: false'
    );
  });
  it('rejects embeddings that donot have 768 dimensions', async () => {
    await assert.rejects(
      () => generateEmbedding('test', async () => new Array(512).fill(0.1)),
      /768/
    );
  });
  it('returns the 768-dimensional vector when runner succeeds', async () => {
    const mockVector = new Array<number>(768).fill(0.05);
    const result = await generateEmbedding(
      'Expense: Flight to Delhi | Category: Transportation',
      async () => mockVector
    );
    assert.equal(result.length, 768);
    assert.deepEqual(result, mockVector);
  });
});
