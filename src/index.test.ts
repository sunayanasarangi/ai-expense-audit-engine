import { describe, it, before, after, mock } from 'node:test';
import { Server } from 'node:http';
import { type Express } from 'express';
import assert from 'node:assert/strict';
import { pool, db } from './db/index.js';
import { createApp } from './app.js';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq, sql } from 'drizzle-orm';
//named exports, hence imported within curly braces
import { validateSchema } from './middleware/validate.js';
import { expenseSchema } from './schemas/expense.schema.js';
import { pushSchema } from 'drizzle-kit/api';
import { usersTable, policiesTable, expensesTable } from './db/schema.js';
import * as schema from './db/schema.js';

import type { Request, Response, NextFunction } from 'express';

import type { ExpenseRecord } from './db/schema.js';
import type { CreateExpenseInput } from './schemas/expense.schema.js';
import type { ExpenseParserFn } from './routes/expenses.routes.js';
import type { EmbeddingRunner } from './services/embedding.service.js';
import type { ModelAuditRunner } from './services/policy-audit.service.js';
import type {
  ExpenseQaFn,
  ModelQaRunner,
} from './services/expense-qa.service.js';
import {
  askExpensesWithTools,
  createExpenseTools,
} from './services/expense-qa.service.js';

const schemaDb = drizzle(pool);

interface MockRequest {
  body: Record<string, unknown>;
}

interface ParseValidationResponse {
  error: string;
  details?: {
    fieldErrors?: Record<string, string[] | undefined>;
  };
}

interface ParsedExpenseResponse {
  message: string;
  data: CreateExpenseInput;
  provider: string;
}

interface FallbackParsedExpenseResponse {
  data: CreateExpenseInput;
  provider: string;
  fallbackTriggered: boolean;
}

interface SavedParsedExpenseResponse {
  message: string;
  data: ExpenseRecord;
  provider: string;
  fallbackTriggered: boolean;
}

const mockParser: ExpenseParserFn = async (rawText: string) => {
  if (rawText.includes('Team dinner')) {
    return {
      data: {
        title: 'Team dinner',
        amount: 45,
        category: 'Food',
        date: '2026-12-07',
      },
      provider: 'gemini-3.5-flash-lite',
      fallbackTriggered: false,
    };
  }
  if (rawText.includes('Hospitalization')) {
    return {
      data: {
        title: 'Family medical care reimbursement',
        amount: 45,
        category: 'Healthcare',
        date: '2026-11-07',
        merchant: 'Kims Multispeciality Care',
      },
      provider: 'gemini-3.5-flash-lite',
      fallbackTriggered: false,
    };
  }
  return {
    data: {
      title: 'Coffee Meeting',
      amount: 14.5,
      category: 'Food',
      merchant: 'Starbucks',
      description: rawText,
      date: new Date().toISOString(),
    },
    provider: 'gemini-3.5-flash-lite',
    fallbackTriggered: false,
  };
};

const travelVector: number[] = new Array<number>(768).fill(0);
travelVector[0] = 1;
const foodVector: number[] = new Array<number>(768).fill(0);
foodVector[1] = 1;

const mockEmbedRunner: EmbeddingRunner = async (
  text: string
): Promise<number[]> => {
  if (text.includes('OUTAGE')) {
    throw new Error('429/network failure from Gemini');
  }
  const normalizedText = text.toLowerCase();
  if (
    normalizedText.includes('uber') ||
    normalizedText.includes('airport') ||
    normalizedText.includes('cab')
  ) {
    return travelVector;
  }
  return foodVector;
};

const mockModelAuditRunner: ModelAuditRunner = async (_model, prompt) => {
  if (prompt.includes('AUDIT_OUTAGE')) {
    throw new Error('Provider unavailable');
  }
  if (prompt.toLowerCase().includes('cocktails')) {
    return {
      status: 'flagged',
      notes: 'Alcoholic beverages are non-reimbursable',
    };
  }
  return { status: 'approved', notes: null };
};

describe('Express V5 Server and Native Aysnc Error Handling', () => {
  let server: Server;
  let baseUrl: string;
  let app: Express;
  let aliceToken: string;
  let aliceId: string;

  // Start a server at port 0: (OS picks an available port automatically)
  before(async () => {
    //set JWT_SECRET so tests pass even in CI without a .env file
    process.env.JWT_SECRET =
      process.env.JWT_SECRET || 'test-jwt-secret-key-at-least-32-chars-long';
    app = createApp(db, mockParser);
    //running this before pushSchema ensures both local/production DB and ci-test Neon branch enable pgvector automatically!
    await schemaDb.execute(sql`CREATE EXTENSION IF NOT EXISTS vector;`);
    const pgPush = await pushSchema(schema, schemaDb);
    await pgPush.apply();
    // Reset tables so Neon PostgreSQL starts clean on every test run
    await db.execute(
      sql`TRUNCATE TABLE policies, expenses, users RESTART IDENTITY CASCADE;`
    );

    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const address = server.address();
        if (!address || typeof address === 'string')
          throw new Error('Failed to get server port');
        baseUrl = `http://localhost:${address.port}`;
        resolve();
      });
    });
  });

  // Cleanly close the server after tests finish
  after(async () => {
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  /* early test cases, removing to have a cleaner CI/CD GitHub Actions 
  it('loads variables from .env automatically', () => {
    assert.strictEqual(process.env.PORT, '3000');
    assert.strictEqual(process.env.ANTHROPIC_API_KEY, 'your_api_key_here');
  });*/

  it('Get /health returns 200 and status ok', async () => {
    const response = await fetch(`${baseUrl}/health`);
    assert.strictEqual(response.status, 200);
    const data = await response.json();
    assert.strictEqual(data.status, 'OK');
    assert.ok(data.timestamp, 'Expected ISO timestamp in response');
  });

  it('POST /auth/register creates a user and returns a JWT', async () => {
    const user = {
      username: 'Alice',
      email: 'alice@example.com',
      password: 'password123',
    };
    const response = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(user),
    });
    assert.strictEqual(response.status, 201);
    const body = await response.json();
    assert.ok(body.data.token);
    assert.ok(body.data.user.id);
    assert.strictEqual('passwordHash' in body.data.user, false);
    aliceToken = body.data.token;
    aliceId = body.data.user.id;
  });

  it('POST /auth/register rejects a duplicate email', async () => {
    const response = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'Alice',
        email: 'alice@example.com',
        password: 'password123',
      }),
    });
    assert.strictEqual(response.status, 409);
    assert.deepStrictEqual(await response.json(), {
      error: 'Email already registered',
    });
  });

  it('POST /auth/login returns a JWT for valid credentials', async () => {
    const response = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'alice@example.com',
        password: 'password123',
      }),
    });
    assert.strictEqual(response.status, 200);
    const body = await response.json();
    assert.ok(body.data.token);
    assert.strictEqual('passwordHash' in body.data.user, false);
  });

  it('POST /auth/login rejects an invalid password', async () => {
    const response = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'alice@example.com',
        password: 'incorrect-password',
      }),
    });
    assert.strictEqual(response.status, 401);
    assert.deepStrictEqual(await response.json(), {
      error: 'Invalid email or password',
    });
  });

  it('GET and POST /expenses require authentication', async () => {
    const getResponse = await fetch(`${baseUrl}/expenses`);
    const postResponse = await fetch(`${baseUrl}/expenses`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Lunch',
        amount: 12.5,
        category: 'Food',
      }),
    });

    assert.strictEqual(getResponse.status, 401);
    assert.strictEqual(postResponse.status, 401);
  });

  it('POST /expenses creates an expense for the authenticated user', async () => {
    const validExpense = {
      title: 'Lunch',
      amount: 12.5,
      category: 'Food',
    };
    const response = await fetch(`${baseUrl}/expenses`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aliceToken}`,
      },
      body: JSON.stringify(validExpense),
    });
    assert.strictEqual(response.status, 201);
    const body = await response.json();
    assert.strictEqual(body.message, 'Expense created successfully');
    assert.strictEqual(body.data.title, validExpense.title);
    assert.strictEqual(body.data.amount, validExpense.amount);
    assert.strictEqual(body.data.category, validExpense.category);
    assert.ok(body.data.id);
    assert.strictEqual(body.data.userId, aliceId);
    assert.ok(body.data.createdAt);
  });

  it("GET /expenses returns the authenticated user's expenses", async () => {
    const response = await fetch(`${baseUrl}/expenses`, {
      headers: { Authorization: `Bearer ${aliceToken}` },
    });
    assert.strictEqual(response.status, 200);
    const body = (await response.json()) as { data: ExpenseRecord[] };
    assert.ok(Array.isArray(body.data), 'Expected data to be an array');
    assert.ok(
      body.data.some((expense) => expense.title === 'Lunch'),
      'Expected the created expense in the response'
    );
  });

  it("GET /expenses does not return another user's expenses", async () => {
    const registerResponse = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'Bob',
        email: 'bob@example.com',
        password: 'password123',
      }),
    });
    assert.strictEqual(registerResponse.status, 201);
    const registerBody = await registerResponse.json();

    const response = await fetch(`${baseUrl}/expenses`, {
      headers: { Authorization: `Bearer ${registerBody.data.token}` },
    });
    assert.strictEqual(response.status, 200);
    const body = await response.json();
    assert.strictEqual(body.data.length, 0);
  });

  it('POST /expenses with invalid data returns 400 and validation error', async () => {
    const invalidExpense = {
      title: '',
      amount: -5,
      category: 'InvalidCategory',
    };
    const response = await fetch(`${baseUrl}/expenses`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aliceToken}`,
      },
      body: JSON.stringify(invalidExpense),
    });
    assert.strictEqual(response.status, 400);
    const data = await response.json();
    assert.strictEqual(data.error, 'Validation failed');
    assert.ok(
      data.details.fieldErrors.amount,
      'Expected validation error for amount'
    );
    assert.ok(
      data.details.fieldErrors.title,
      'Expected validation error for title'
    );
    assert.ok(
      data.details.fieldErrors.category,
      'Expected validation error for category'
    );
  });

  it('POST /expenses/parse requires authentication', async () => {
    const response = await fetch(`${baseUrl}/expenses/parse`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rawText: 'Starbucks coffee meeting 14.50' }),
    });

    assert.strictEqual(response.status, 401);
  });

  it('POST /expenses/parse rejects invalid input', async () => {
    const response = await fetch(`${baseUrl}/expenses/parse`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aliceToken}`,
      },
      body: JSON.stringify({ rawText: 'hi' }),
    });

    assert.strictEqual(response.status, 400);
    const body = (await response.json()) as ParseValidationResponse;
    assert.strictEqual(body.error, 'Validation failed');
    assert.ok(body.details?.fieldErrors?.rawText);
  });

  it('POST /expenses/parse returns a structured expense preview', async () => {
    const response = await fetch(`${baseUrl}/expenses/parse`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${aliceToken}`,
      },
      body: JSON.stringify({
        rawText: 'Starbucks coffee meeting 14.50',
      }),
    });

    assert.strictEqual(response.status, 200);
    const body = (await response.json()) as ParsedExpenseResponse;
    assert.strictEqual(body.data.category, 'Food');
    assert.strictEqual(body.data.amount, 14.5);
    assert.strictEqual(body.provider, 'gemini-3.5-flash-lite');
  });
});

describe('POST /expenses/parse - Failover & Outage Handling', () => {
  let server: Server;
  let baseUrl: string;
  let token: string;
  let parserImplementation: ExpenseParserFn = async () => {
    throw new Error('Parser implementation was not configured');
  };

  before(async () => {
    process.env.JWT_SECRET =
      process.env.JWT_SECRET || 'test-jwt-secret-key-at-least-32-chars-long';

    const injectedParser: ExpenseParserFn = (rawText: string) =>
      parserImplementation(rawText);
    const app = createApp(db, injectedParser);

    await db.execute(
      sql`TRUNCATE TABLE policies, expenses, users RESTART IDENTITY CASCADE;`
    );

    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const address = server.address();
        if (!address || typeof address === 'string')
          throw new Error('Failed to get server port');
        baseUrl = `http://localhost:${address.port}`;
        resolve();
      });
    });

    const registerResponse = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'Parser Test',
        email: 'parser-test@example.com',
        password: 'password123',
      }),
    });
    assert.strictEqual(registerResponse.status, 201);

    const loginResponse = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'parser-test@example.com',
        password: 'password123',
      }),
    });
    assert.strictEqual(loginResponse.status, 200);
    const loginBody = await loginResponse.json();
    token = loginBody.data.token;
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  });

  it('returns the fallback provider response with HTTP 200', async () => {
    const parserFn: ExpenseParserFn = async () => ({
      data: {
        title: 'Airport Uber',
        amount: 38.5,
        category: 'Transportation',
        date: '2026-12-03',
        merchant: 'Uber',
      },
      provider: 'groq-openai/gpt-oss-120b',
      fallbackTriggered: true,
    });
    parserImplementation = parserFn;

    const response = await fetch(`${baseUrl}/expenses/parse`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ rawText: 'Uber to airport 38.50' }),
    });

    assert.strictEqual(response.status, 200);
    const body = (await response.json()) as FallbackParsedExpenseResponse;
    assert.strictEqual(body.provider, 'groq-openai/gpt-oss-120b');
    assert.strictEqual(body.fallbackTriggered, true);
    assert.strictEqual(body.data.title, 'Airport Uber');
  });

  it('returns HTTP 503 when all AI providers are unavailable', async () => {
    const parserFn: ExpenseParserFn = async () => {
      throw Object.assign(
        new Error('All AI extraction providers are currently unavailable'),
        { status: 503 }
      );
    };
    parserImplementation = parserFn;

    const response = await fetch(`${baseUrl}/expenses/parse`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ rawText: 'Lunch 20' }),
    });

    assert.strictEqual(response.status, 503);
    const body = (await response.json()) as { error: string };
    assert.strictEqual(
      body.error,
      'All AI extraction providers are currently unavailable'
    );
  });

  it('persists the parsed expense when save is true', async () => {
    const parserFn: ExpenseParserFn = async () => ({
      data: {
        title: 'Dinner',
        amount: 45.0,
        category: 'Food',
        date: '2026-12-04',
        merchant: 'Italian Bistro',
      },
      provider: 'gemini-3.5-flash-lite',
      fallbackTriggered: false,
    });
    parserImplementation = parserFn;

    const response = await fetch(`${baseUrl}/expenses/parse`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        rawText: 'Dinner at Italian Bistro 45.00',
        save: true,
      }),
    });

    assert.strictEqual(response.status, 201);
    const body = (await response.json()) as FallbackParsedExpenseResponse;
    assert.strictEqual(body.provider, 'gemini-3.5-flash-lite');
    assert.strictEqual(body.fallbackTriggered, false);
    assert.strictEqual(body.data.title, 'Dinner');

    const expensesResponse = await fetch(`${baseUrl}/expenses`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.strictEqual(expensesResponse.status, 200);
    const expensesBody = await expensesResponse.json();
    assert.ok(
      expensesBody.data.some(
        (expense: CreateExpenseInput) => expense.title === 'Dinner'
      ),
      'Expected the saved expense to be present in the GET /expenses response'
    );
  });

  it('saves the parsed coffee expense and returns it in GET /expenses', async () => {
    const parserFn: ExpenseParserFn = async () => ({
      data: {
        title: 'Coffee and bagel',
        amount: 12.5,
        category: 'Food',
        date: '2026-12-02',
        merchant: 'Local Cafe',
      },
      provider: 'gemini-3.5-flash-lite',
      fallbackTriggered: false,
    });
    parserImplementation = parserFn;

    const response = await fetch(`${baseUrl}/expenses/parse`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        rawText: 'Coffee and bagel 12.50 yesterday',
        save: true,
      }),
    });

    assert.strictEqual(response.status, 201);
    const body = (await response.json()) as SavedParsedExpenseResponse;
    assert.strictEqual(body.message, 'Receipt parsed and saved successfully');
    assert.strictEqual(typeof body.data.id, 'number');
    assert.strictEqual(body.data.title, 'Coffee and bagel');
    assert.strictEqual(body.provider, 'gemini-3.5-flash-lite');
    assert.strictEqual(body.fallbackTriggered, false);

    const getResponse = await fetch(`${baseUrl}/expenses`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.strictEqual(getResponse.status, 200);
    const expensesBody = (await getResponse.json()) as {
      data: ExpenseRecord[];
    };
    assert.ok(
      expensesBody.data.some(
        (expense) =>
          expense.id === body.data.id && expense.title === 'Coffee and bagel'
      )
    );
  });
});

describe('Zod Schema Validation', () => {
  it('Validates a correct expense object successfully', () => {
    const req: MockRequest = {
      body: {
        title: 'Lunch',
        amount: 12.5,
        category: 'Food',
      },
    };

    const res = {} as Response;

    const next = mock.fn();

    validateSchema(expenseSchema)(
      req as unknown as Request,
      res,
      next as unknown as NextFunction
    );

    assert.strictEqual(
      next.mock.calls.length,
      1,
      'Next function should be called once'
    );
    assert.strictEqual(req.body.title, 'Lunch');
    assert.strictEqual(req.body.amount, 12.5);
    assert.strictEqual(req.body.category, 'Food');
    assert.match(String(req.body.date), /^\d{4}-\d{2}-\d{2}$/); // Default date is set
  });

  it('Fails validation for an incorrect expense object', () => {
    const req: MockRequest = {
      body: {
        title: '',
        amount: -5,
        category: 'InvalidCategory',
      },
    };
    let statusCode: number | null = null;
    interface ValidationErrorResponse {
      error?: string;
      details?: {
        fieldErrors?: Record<string, string[] | undefined>;
      };
    }
    let responseBody: ValidationErrorResponse = {};
    const res = {
      status(code: number) {
        statusCode = code;
        return this;
      },
      json(data: typeof responseBody) {
        responseBody = data;
      },
    };
    const next = mock.fn();

    validateSchema(expenseSchema)(
      req as unknown as Request,
      res as unknown as Response,
      next as unknown as NextFunction
    );

    assert.strictEqual(
      next.mock.calls.length,
      0,
      'Next function should not be called for invalid input'
    );
    assert.strictEqual(statusCode, 400, 'Response status should be 400');
    assert.strictEqual(responseBody?.error, 'Validation failed');
    assert.ok(responseBody?.details?.fieldErrors?.amount);
  });
});

describe('RBAC, Policy Management & Automated Expense Audit', () => {
  let server: Server;
  let baseUrl: string;
  let employeeToken: string;
  let adminToken: string;
  let createdPolicyId: 0;
  const policyPayload = {
    category: 'Food',
    maxAmount: 25,
    requiresReceipt: true,
    description: 'Team meals capped at 25',
  };

  before(async () => {
    process.env.JWT_SECRET =
      process.env.JWT_SECRET || 'test-jwt-secret-key-at-least-32-chars-long';

    const app = createApp(
      db,
      mockParser,
      mockEmbedRunner,
      mockModelAuditRunner
    );

    await db.execute(
      sql`TRUNCATE TABLE policies, expenses, users RESTART IDENTITY CASCADE;`
    );

    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const address = server.address();
        if (!address || typeof address === 'string')
          throw new Error('Failed to get server port');
        baseUrl = `http://localhost:${address.port}`;
        resolve();
      });
    });

    const employeeResponse = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'Employee',
        email: 'employee@example.com',
        password: 'password123',
      }),
    });
    assert.strictEqual(employeeResponse.status, 201);
    const employeeBody = await employeeResponse.json();
    employeeToken = employeeBody.data.token;

    const adminResponse = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'Admin',
        email: 'admin@example.com',
        password: 'password123',
      }),
    });
    assert.strictEqual(adminResponse.status, 201);

    await db
      .update(usersTable)
      .set({ role: 'admin' })
      .where(eq(usersTable.email, 'admin@example.com'));

    const loginResponse = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'admin@example.com',
        password: 'password123',
      }),
    });
    assert.strictEqual(loginResponse.status, 200);
    const adminBody = await loginResponse.json();
    adminToken = adminBody.data.token;
  });

  it('POST /policies returns 403 Forbidden for a regular employee', async () => {
    const response = await fetch(`${baseUrl}/policies`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${employeeToken}`,
      },
      body: JSON.stringify(policyPayload),
    });

    assert.strictEqual(response.status, 403);
  });

  it('POST /policies creates a policy for an admin (201) and rejects duplicate categories (409)', async () => {
    const response = await fetch(`${baseUrl}/policies`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify(policyPayload),
    });

    assert.strictEqual(response.status, 201);
    const body = await response.json();
    createdPolicyId = body.data.id;
    assert.strictEqual(body.data.id, 1);

    const duplicateResponse = await fetch(`${baseUrl}/policies`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify(policyPayload),
    });

    assert.strictEqual(duplicateResponse.status, 409);
  });

  it('GET /policies allows employees to view active policies (200)', async () => {
    const response = await fetch(`${baseUrl}/policies`, {
      headers: { Authorization: `Bearer ${employeeToken}` },
    });

    assert.strictEqual(response.status, 200);
    const body = await response.json();
    assert.ok(
      body.data.some(
        (policy: { category: string }) => policy.category === 'Food'
      )
    );
  });

  it('POST /expenses auto-approves compliant expenses', async () => {
    const response = await fetch(`${baseUrl}/expenses`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${employeeToken}`,
      },
      body: JSON.stringify({
        title: 'Coffee',
        amount: 15,
        category: 'Food',
        merchant: 'Starbucks',
      }),
    });

    assert.strictEqual(response.status, 201);
    const body = await response.json();
    assert.strictEqual(body.data.auditStatus, 'approved');
    assert.strictEqual(body.data.auditNotes, null);
  });

  it('POST /expenses flags expenses violating maxAmount and requiresReceipt', async () => {
    const response = await fetch(`${baseUrl}/expenses`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${employeeToken}`,
      },
      body: JSON.stringify({
        title: 'Steak Dinner',
        amount: 85,
        category: 'Food',
      }),
    });

    assert.strictEqual(response.status, 201);
    const body = await response.json();
    assert.strictEqual(body.data.auditStatus, 'flagged');
    assert.match(body.data.auditNotes, /exceeds Food policy limit/);
    assert.match(body.data.auditNotes, /requires a verified merchant\/receipt/);
  });

  it('PATCH /policies/:id updates a policy and POST /expenses/parse audits against the updated rule', async () => {
    const updateResponse = await fetch(
      `${baseUrl}/policies/${createdPolicyId}`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ maxAmount: 100, requiresReceipt: false }),
      }
    );

    assert.strictEqual(updateResponse.status, 200);

    const parseResponse = await fetch(`${baseUrl}/expenses/parse`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${employeeToken}`,
      },
      body: JSON.stringify({ rawText: 'Team dinner 45', save: true }),
    });

    assert.strictEqual(parseResponse.status, 201);
    const body = await parseResponse.json();
    assert.strictEqual(body.data.auditStatus, 'approved');
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  });
});

describe('Vector Embeddings and pgvector Storage', () => {
  let server: Server;
  let baseUrl: string;
  let adminToken: string;

  const policyPayload = {
    category: 'Healthcare',
    maxAmount: 1000,
    description: 'Hospital charges capped at 1000',
  };

  before(async () => {
    process.env.JWT_SECRET =
      process.env.JWT_SECRET || 'test-jwt-secret-key-at-least-32-chars-long';
    const mockEmbedRunner: EmbeddingRunner = async (text) =>
      new Array(768).fill(text.includes('2500') ? 0.09 : 0.02);
    const app = createApp(db, mockParser, mockEmbedRunner);

    await db.execute(
      sql`TRUNCATE TABLE policies, expenses, users RESTART IDENTITY CASCADE;`
    );
    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const address = server.address();
        if (!address || typeof address === 'string')
          throw new Error('Failed to get server port');
        baseUrl = `http://localhost:${address.port}`;
        resolve();
      });
    });
    const adminResponse = await fetch(`${baseUrl}/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username: 'Admin1',
        email: 'admin1@example.com',
        password: 'password123',
      }),
    });
    assert.strictEqual(adminResponse.status, 201);

    await db
      .update(usersTable)
      .set({ role: 'admin' })
      .where(eq(usersTable.email, 'admin1@example.com'));

    const loginResponse = await fetch(`${baseUrl}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: 'admin1@example.com',
        password: 'password123',
      }),
    });
    assert.strictEqual(loginResponse.status, 200);
    const adminBody = await loginResponse.json();
    adminToken = adminBody.data.token;
  });
  it('POST /policies & PATCH /policies/:id store and update vector(768) without leaking embedding in HTTP JSON', async () => {
    const response = await fetch(`${baseUrl}/policies`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify(policyPayload),
    });

    const body = await response.json();
    assert.strictEqual(response.status, 201);
    assert.equal('embedding' in body.data, false);

    //verifies that PostgreSQL actually saved your 768-dimensional vector into the pgvector column

    const [storedPolicy] = await db
      .select()
      .from(policiesTable)
      .where(eq(policiesTable.category, 'Healthcare'));

    assert.ok(
      storedPolicy?.embedding,
      'Expected embedding to be stored in pgvector'
    );
    assert.strictEqual(storedPolicy.embedding.length, 768);
    assert.ok(Math.abs(storedPolicy.embedding[0]! - 0.02) < 1e-5);

    const patchResponse = await fetch(
      `${baseUrl}/policies/${storedPolicy.id}`,
      {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({ maxAmount: 2500 }),
      }
    );
    assert.strictEqual(patchResponse.status, 200);
    const patchBody = (await patchResponse.json()) as {
      data: Record<string, unknown>;
    };
    assert.strictEqual('embedding' in patchBody.data, false);
    const [updatedPolicy] = await db
      .select()
      .from(policiesTable)
      .where(eq(policiesTable.id, storedPolicy.id));

    assert.ok(
      updatedPolicy?.embedding,
      'Expected updated embedding in pgvector'
    );
    assert.strictEqual(updatedPolicy.embedding.length, 768);
    assert.ok(Math.abs(updatedPolicy.embedding[0]! - 0.09) < 1e-5);
  });

  it('POST /expenses & POST /expenses/parse with save: true store vector(768) in expensesTable', async () => {
    const expenseResponse = await fetch(`${baseUrl}/expenses`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        title: 'Coffee and Cake',
        amount: 70,
        category: 'Food',
        merchant: 'Tante Emma Laden',
      }),
    });
    const body = (await expenseResponse.json()) as { data: { id: number } };
    assert.strictEqual(expenseResponse.status, 201);
    assert.equal('embedding' in body.data, false);

    const [newExpense] = await db
      .select()
      .from(expensesTable)
      .where(eq(expensesTable.id, body.data.id));

    assert.ok(newExpense?.embedding, 'Expected embedding in pgvector');
    assert.strictEqual(newExpense.embedding.length, 768);

    const aiParsedExpenseRes = await fetch(`${baseUrl}/expenses/parse`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({
        rawText: 'Hospitalization at KIMS multispeciality hospital',
        save: true,
      }),
    });
    const parsedRespBody = (await aiParsedExpenseRes.json()) as {
      data: { id: number };
    };
    assert.strictEqual(aiParsedExpenseRes.status, 201);
    assert.equal('embedding' in parsedRespBody.data, false);

    const [newParsedExpense] = await db
      .select()
      .from(expensesTable)
      .where(eq(expensesTable.id, parsedRespBody.data.id));

    assert.ok(newParsedExpense?.embedding, 'Expected embedding in pgvector');
    assert.strictEqual(newParsedExpense.embedding.length, 768);
  });

  it('saves expense with null embedding when embedding provider fails', async () => {
    const failingEmbeddingRunner: EmbeddingRunner = async () => {
      throw new Error('429 Embedding quota exceeded');
    };
    const failingApp = createApp(db, undefined, failingEmbeddingRunner);

    let tempServer: Server | undefined;
    try {
      const tempUrl = await new Promise<string>((resolve) => {
        tempServer = failingApp.listen(0, () => {
          const address = tempServer?.address();
          if (!address || typeof address === 'string')
            throw new Error('Failed to get temporary server port');
          resolve(`http://localhost:${address.port}`);
        });
      });
      const res = await fetch(`${tempUrl}/expenses`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${adminToken}`,
        },
        body: JSON.stringify({
          title: 'Airport Taxi',
          amount: 35,
          category: 'Transportation',
        }),
      });
      assert.strictEqual(res.status, 201);
      const resBody = (await res.json()) as { data: { id: number } };

      const [saved] = await db
        .select()
        .from(expensesTable)
        .where(eq(expensesTable.id, resBody.data.id));
      assert.ok(saved, 'Expected expense row to be saved');
      assert.equal(saved.embedding, null);
    } finally {
      if (tempServer) {
        await new Promise<void>((resolve, reject) => {
          tempServer?.close((err) => (err ? reject(err) : resolve()));
        });
      }
    }
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  });
});

describe('Semantic Search Tenant Isolation and Admin Embedding Backfill', () => {
  let server: Server;
  let baseUrl: string;
  let userAToken: string;
  let userBToken: string;
  let adminToken: string;
  let userAId: number;

  before(async () => {
    process.env.JWT_SECRET =
      process.env.JWT_SECRET || 'test-jwt-secret-key-at-least-32-chars-long';

    const app = createApp(db, mockParser, mockEmbedRunner);

    await db.execute(
      sql`TRUNCATE TABLE policies, expenses, users RESTART IDENTITY CASCADE;`
    );

    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const address = server.address();
        if (!address || typeof address === 'string')
          throw new Error('Failed to get server port');
        baseUrl = `http://localhost:${address.port}`;
        resolve();
      });
    });

    interface AuthResponse {
      data: {
        token: string;
        user: { id: number };
      };
    }

    const users = [
      {
        username: 'UserA',
        email: 'usera@example.com',
        password: 'password123',
      },
      {
        username: 'UserB',
        email: 'userb@example.com',
        password: 'password123',
      },
      {
        username: 'AdminUser',
        email: 'admin@example.com',
        password: 'password123',
      },
    ];
    const registeredUsers: Record<string, AuthResponse> = {};

    for (const user of users) {
      const response = await fetch(`${baseUrl}/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(user),
      });
      assert.strictEqual(response.status, 201);
      registeredUsers[user.username] = (await response.json()) as AuthResponse;
    }

    await db
      .update(usersTable)
      .set({ role: 'admin' })
      .where(eq(usersTable.email, 'admin@example.com'));

    userAId = registeredUsers.UserA!.data.user.id;

    interface LoginResponse {
      data: {
        token: string;
      };
    }

    const logins: Record<string, string> = {};
    for (const user of users) {
      const response = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: user.email, password: user.password }),
      });
      assert.strictEqual(response.status, 200);
      const body = (await response.json()) as LoginResponse;
      logins[user.username] = body.data.token;
    }

    userAToken = logins.UserA!;
    userBToken = logins.UserB!;
    adminToken = logins.AdminUser!;
  });

  it('performs semantic ranking with tenant isolation', async () => {
    const userAExpenses = [
      {
        title: 'Uber ride to airport',
        amount: 35,
        category: 'Transportation',
      },
      {
        title: "Team lunch at Domino's",
        amount: 42,
        category: 'Food',
      },
    ];

    for (const expense of userAExpenses) {
      const response = await fetch(`${baseUrl}/expenses`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${userAToken}`,
        },
        body: JSON.stringify(expense),
      });
      assert.strictEqual(response.status, 201);
      await response.json();
    }

    const userBResponse = await fetch(`${baseUrl}/expenses`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userBToken}`,
      },
      body: JSON.stringify({
        title: 'Airport cab to terminal',
        amount: 28,
        category: 'Transportation',
      }),
    });
    assert.strictEqual(userBResponse.status, 201);

    interface SearchResponse {
      data: Array<{ title: string; similarity: number }>;
    }

    const response = await fetch(`${baseUrl}/expenses/search?q=airport%20cab`, {
      headers: { Authorization: `Bearer ${userAToken}` },
    });
    const body = (await response.json()) as SearchResponse;

    assert.strictEqual(response.status, 200);
    assert.strictEqual(body.data.length, 2);
    assert.strictEqual(body.data[0]?.title, 'Uber ride to airport');
    assert.strictEqual(body.data[0]?.similarity, 1);
    assert.strictEqual(body.data[1]?.title, "Team lunch at Domino's");
    assert.strictEqual(body.data[1]?.similarity, 0);
  });

  it('returns 503 when the embedding provider is unavailable', async () => {
    interface ErrorResponse {
      error: string;
    }

    const response = await fetch(`${baseUrl}/expenses/search?q=OUTAGE`, {
      headers: { Authorization: `Bearer ${userAToken}` },
    });
    const body = (await response.json()) as ErrorResponse;

    assert.strictEqual(response.status, 503);
    assert.strictEqual(
      body.error,
      'Semantic search is temporarily unavailable'
    );
  });

  it('rejects non-admin users from embedding backfill', async () => {
    const response = await fetch(`${baseUrl}/admin/embeddings/backfill`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${userAToken}` },
    });

    assert.strictEqual(response.status, 403);
  });

  it('performs idempotent admin embedding backfill', async () => {
    await db.insert(expensesTable).values({
      title: 'Backfill-only expense',
      amount: 25,
      category: 'Food',
      date: '2026-12-11',
      userId: userAId,
      embedding: null,
    });

    interface BackfillResponse {
      data: {
        expenses: {
          updated: number;
        };
      };
    }

    const firstResponse = await fetch(`${baseUrl}/admin/embeddings/backfill`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const firstBody = (await firstResponse.json()) as BackfillResponse;

    assert.strictEqual(firstResponse.status, 200);
    assert.ok(firstBody.data.expenses.updated >= 1);

    const secondResponse = await fetch(`${baseUrl}/admin/embeddings/backfill`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const secondBody = (await secondResponse.json()) as BackfillResponse;

    assert.strictEqual(secondResponse.status, 200);
    assert.strictEqual(secondBody.data.expenses.updated, 0);
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  });
});

describe('Semantic Policy Matching and On-Demand Expense Audit', () => {
  let server: Server;
  let baseUrl: string;
  let userAToken: string;
  let userBToken: string;
  let userAExpenseId: number;

  before(async () => {
    process.env.JWT_SECRET =
      process.env.JWT_SECRET || 'test-jwt-secret-key-at-least-32-chars-long';

    const app = createApp(
      db,
      mockParser,
      mockEmbedRunner,
      mockModelAuditRunner
    );

    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const address = server.address();
        if (!address || typeof address === 'string')
          throw new Error('Failed to get server port');
        baseUrl = `http://localhost:${address.port}`;
        resolve();
      });
    });

    const testUsers = [
      {
        username: 'UserA',
        email: `semantic-audit-usera-${Date.now()}@example.com`,
        password: 'password123',
      },
      {
        username: 'UserB',
        email: `semantic-audit-userb-${Date.now()}@example.com`,
        password: 'password123',
      },
    ];

    interface LoginResponse {
      data: {
        token: string;
      };
    }

    const tokens: string[] = [];
    for (const user of testUsers) {
      const registerResponse = await fetch(`${baseUrl}/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(user),
      });
      assert.strictEqual(registerResponse.status, 201);

      const loginResponse = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: user.email,
          password: user.password,
        }),
      });
      assert.strictEqual(loginResponse.status, 200);
      const loginBody = (await loginResponse.json()) as LoginResponse;
      tokens.push(loginBody.data.token);
    }

    userAToken = tokens[0]!;
    userBToken = tokens[1]!;

    const activePolicies = [
      {
        category: 'Transportation' as const,
        maxAmount: 150,
        requiresReceipt: false,
        description: 'Airport rides and cabs up to $150',
        isActive: true,
        embedding: travelVector,
      },
      {
        category: 'Food' as const,
        maxAmount: 50,
        requiresReceipt: false,
        description: 'Team meals and client lunches up to $50',
        isActive: true,
        embedding: foodVector,
      },
    ];

    for (const policy of activePolicies) {
      await db
        .insert(policiesTable)
        .values(policy)
        .onConflictDoUpdate({
          target: policiesTable.category,
          set: {
            maxAmount: policy.maxAmount,
            requiresReceipt: policy.requiresReceipt,
            description: policy.description,
            isActive: policy.isActive,
            embedding: policy.embedding,
          },
        });
    }
  });

  it('matches semantic transportation policy without cross-category false positives', async () => {
    interface CreateExpenseResponse {
      data: {
        id: number;
        auditStatus: string;
      };
    }

    const response = await fetch(`${baseUrl}/expenses`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userAToken}`,
      },
      body: JSON.stringify({
        title: 'Uber ride to airport',
        category: 'Other',
        amount: 120,
        date: '2026-12-14',
        merchant: 'Uber',
      }),
    });
    const body = (await response.json()) as CreateExpenseResponse;

    assert.strictEqual(response.status, 201);
    assert.strictEqual(body.data.auditStatus, 'approved');
    userAExpenseId = body.data.id;
  });

  it('flags qualitative AI policy violations', async () => {
    interface CreateExpenseResponse {
      data: {
        auditStatus: string;
        auditNotes: string | null;
      };
    }

    const response = await fetch(`${baseUrl}/expenses`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userAToken}`,
      },
      body: JSON.stringify({
        title: 'Client dinner with cocktails',
        category: 'Food',
        amount: 40,
        date: '2026-12-14',
        merchant: 'Bistro',
        notes: 'Ordered two cocktails',
      }),
    });
    const body = (await response.json()) as CreateExpenseResponse;

    assert.strictEqual(response.status, 201);
    assert.strictEqual(body.data.auditStatus, 'flagged');
    assert.ok(body.data.auditNotes?.includes('Alcoholic beverages'));
  });

  it('retains deterministic policy violations during double AI outage', async () => {
    interface CreateExpenseResponse {
      data: {
        auditStatus: string;
        auditNotes: string | null;
      };
    }

    const response = await fetch(`${baseUrl}/expenses`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userAToken}`,
      },
      body: JSON.stringify({
        title: 'Over-limit lunch AUDIT_OUTAGE',
        category: 'Food',
        amount: 90,
        date: '2026-12-14',
        merchant: 'Cafe',
      }),
    });
    const body = (await response.json()) as CreateExpenseResponse;

    assert.strictEqual(response.status, 201);
    assert.strictEqual(body.data.auditStatus, 'flagged');
    assert.ok(body.data.auditNotes?.includes('$50'));
  });

  it('re-audits on demand while enforcing tenant isolation', async () => {
    interface AuditResponse {
      data: {
        id: number;
      };
      matchedPolicies: unknown[];
    }

    const userBResponse = await fetch(
      `${baseUrl}/expenses/${userAExpenseId}/audit`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${userBToken}` },
      }
    );
    assert.strictEqual(userBResponse.status, 404);

    const userAResponse = await fetch(
      `${baseUrl}/expenses/${userAExpenseId}/audit`,
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${userAToken}` },
      }
    );
    const body = (await userAResponse.json()) as AuditResponse;

    assert.strictEqual(userAResponse.status, 200);
    assert.strictEqual(body.data.id, userAExpenseId);
    assert.ok(Array.isArray(body.matchedPolicies));
    assert.ok(body.matchedPolicies.length >= 1);
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  });
});

describe('Expense Q&A with Provider Failover', () => {
  let server: Server;
  let baseUrl: string;
  let userAToken: string;
  let userBToken: string;
  let userAId: number;

  const mockQaRunner: ModelQaRunner = async (
    provider,
    system,
    question,
    _tools
  ) => {
    assert.match(system, /Current date: \d{4}-\d{2}-\d{2}\./);
    if (question.includes('QA_OUTAGE')) {
      throw new Error('AI Q&A provider unavailable');
    }
    if (question.includes('FAILOVER_TEST')) {
      if (provider === 'gemini-3.5-flash-lite') {
        throw new Error('429 Rate limit exceeded');
      }
      return {
        text: 'Fallback Groq response',
        toolsUsed: ['searchTransactions'],
      };
    }
    return {
      text: 'Total Food spend is $50.00',
      toolsUsed: ['getMonthlySpendByCategory'],
    };
  };

  const qaFn: ExpenseQaFn = (userId, question) =>
    askExpensesWithTools(db, userId, question, mockQaRunner);

  before(async () => {
    process.env.JWT_SECRET =
      process.env.JWT_SECRET || 'test-jwt-secret-key-at-least-32-chars-long';

    const app = createApp(
      db,
      mockParser,
      mockEmbedRunner,
      mockModelAuditRunner,
      qaFn
    );

    await new Promise<void>((resolve) => {
      server = app.listen(0, () => {
        const address = server.address();
        if (!address || typeof address === 'string')
          throw new Error('Failed to get server port');
        baseUrl = `http://localhost:${address.port}`;
        resolve();
      });
    });

    const testUsers = [
      {
        username: 'UserA',
        email: `qa-usera-${Date.now()}@example.com`,
        password: 'password123',
      },
      {
        username: 'UserB',
        email: `qa-userb-${Date.now()}@example.com`,
        password: 'password123',
      },
    ];

    interface LoginResponse {
      data: {
        token: string;
        user: { id: number };
      };
    }

    const tokens: string[] = [];
    const userIds: number[] = [];

    for (const user of testUsers) {
      const registerResponse = await fetch(`${baseUrl}/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(user),
      });
      assert.strictEqual(registerResponse.status, 201);

      const loginResponse = await fetch(`${baseUrl}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          email: user.email,
          password: user.password,
        }),
      });
      assert.strictEqual(loginResponse.status, 200);
      const loginBody = (await loginResponse.json()) as LoginResponse;
      tokens.push(loginBody.data.token);
      userIds.push(loginBody.data.user.id);
    }

    userAToken = tokens[0]!;
    userBToken = tokens[1]!;
    userAId = userIds[0]!;

    const userAExpense = await fetch(`${baseUrl}/expenses`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userAToken}`,
      },
      body: JSON.stringify({
        title: 'Restaurant expenses',
        category: 'Food',
        amount: 50,
        date: '2026-12-10',
        merchant: 'MacDonalds',
      }),
    });
    assert.strictEqual(userAExpense.status, 201);

    const userBExpense = await fetch(`${baseUrl}/expenses`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userBToken}`,
      },
      body: JSON.stringify({
        title: 'Team Lunch',
        category: 'Food',
        amount: 900,
        date: '2026-12-11',
        merchant: 'The Magestic Menu',
      }),
    });
    assert.strictEqual(userBExpense.status, 201);
  });

  it('guards authentication and validates Q&A questions', async () => {
    const unauthenticatedResponse = await fetch(`${baseUrl}/expenses/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'How much did I spend?' }),
    });
    assert.strictEqual(unauthenticatedResponse.status, 401);

    const invalidResponse = await fetch(`${baseUrl}/expenses/ask`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userAToken}`,
      },
      body: JSON.stringify({ question: ' ' }),
    });
    assert.strictEqual(invalidResponse.status, 400);
  });

  it('returns a grounded primary-provider Q&A response', async () => {
    interface QaResponse {
      data: {
        answer: string;
        toolsUsed: Array<string>;
        provider: string;
        fallbackTriggered: boolean;
      };
    }

    const response = await fetch(`${baseUrl}/expenses/ask`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userAToken}`,
      },
      body: JSON.stringify({
        question: 'How much did I spend on Food in December 2026?',
      }),
    });
    const body = (await response.json()) as QaResponse;

    assert.strictEqual(response.status, 200);
    assert.ok(body.data.answer.includes('50'));
    assert.ok(!body.data.answer.includes('900'));
    assert.deepStrictEqual(body.data.toolsUsed, ['getMonthlySpendByCategory']);
    assert.strictEqual(body.data.provider, 'gemini-3.5-flash-lite');
    assert.strictEqual(body.data.fallbackTriggered, false);
  });

  it('fails over from the primary to the secondary Q&A provider', async () => {
    interface QaResponse {
      data: {
        provider: string;
        fallbackTriggered: boolean;
        toolsUsed: Array<string>;
      };
    }

    const response = await fetch(`${baseUrl}/expenses/ask`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userAToken}`,
      },
      body: JSON.stringify({
        question: 'Find coffee transactions FAILOVER_TEST',
      }),
    });
    const body = (await response.json()) as QaResponse;

    assert.strictEqual(response.status, 200);
    assert.strictEqual(body.data.fallbackTriggered, true);
    assert.strictEqual(body.data.provider, 'groq-openai/gpt-oss-120b');
    assert.deepStrictEqual(body.data.toolsUsed, ['searchTransactions']);
  });

  it('returns 503 when both Q&A providers are unavailable', async () => {
    interface ErrorResponse {
      error: string;
    }

    const response = await fetch(`${baseUrl}/expenses/ask`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userAToken}`,
      },
      body: JSON.stringify({
        question: 'Analyze my spending QA_OUTAGE',
      }),
    });
    const body = (await response.json()) as ErrorResponse;

    assert.strictEqual(response.status, 503);
    assert.strictEqual(
      body.error,
      'All AI Q&A providers are currently unavailable'
    );
  });

  it('executes Drizzle tools scoped strictly to userId and runtime rules', async () => {
    const octExpense = await fetch(`${baseUrl}/expenses`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${userAToken}`,
      },
      body: JSON.stringify({
        title: 'Train ticket',
        category: 'Transportation',
        amount: 20,
        date: '2026-10-15',
        merchant: 'Metro Rail',
      }),
    });
    assert.strictEqual(octExpense.status, 201);

    const tools = createExpenseTools(db, userAId);

    const callTool = <TInput, TOutput>(
      t: {
        execute?: (
          input: TInput,
          options: never
        ) => PromiseLike<TOutput> | TOutput;
      },
      input: TInput
    ) => t.execute!(input, {} as never);

    // 1. getMonthlySpendByCategory: sums UserA's Food ($50) and excludes UserB ($900)
    const monthlyRows = await callTool(tools.getMonthlySpendByCategory, {
      year: 2026,
      month: 12,
    });
    assert.deepStrictEqual(monthlyRows, [{ category: 'Food', total: 50 }]);
    // 2. searchTransactions: matches UserA's merchant, honors category & limit, blocks UserB
    const foodMatches = await callTool(tools.searchTransactions, {
      query: 'mac',
      category: 'Food',
      limit: 5,
    });
    assert.ok(Array.isArray(foodMatches));
    assert.strictEqual(foodMatches.length, 1);
    assert.strictEqual(foodMatches[0]?.amount, 50);

    const otherUserMatches = await callTool(tools.searchTransactions, {
      query: 'Magestic',
      limit: 10,
    });
    assert.deepStrictEqual(otherUserMatches, []);
    // 3. compareMonths: point-to-point (skips 2026-11), signed delta, empty month -> 0
    const octVsDec = await callTool(tools.compareMonths, {
      monthA: '2026-10',
      monthB: '2026-12',
    });
    assert.deepStrictEqual(octVsDec, {
      monthA: { month: '2026-10', total: 20, count: 1 },
      monthB: { month: '2026-12', total: 50, count: 1 },
      difference: 30,
    });

    const decVsEmptyNov = await callTool(tools.compareMonths, {
      monthA: '2026-12',
      monthB: '2026-11',
    });
    assert.deepStrictEqual(decVsEmptyNov, {
      monthA: { month: '2026-12', total: 50, count: 1 },
      monthB: { month: '2026-11', total: 0, count: 0 },
      difference: -50,
    });
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    });
  });
});

after(() => pool.end());
