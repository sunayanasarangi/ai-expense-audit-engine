import { describe, it, before, after, mock } from 'node:test';
import type { Server } from 'node:http';
import type { Express } from 'express';
import assert from 'node:assert/strict';
import { pool } from './db/index.js';
import { drizzle } from 'drizzle-orm/node-postgres';
import { eq } from 'drizzle-orm';
//named exports, hence imported within curly braces
import { validateSchema } from './middleware/validate.js';
import { expenseSchema } from './schemas/expense.schema.js';

import type { Request, Response, NextFunction } from 'express';
import { usersTable } from './db/schema.js';
import type { ExpenseRecord } from './db/schema.js';
import type { CreateExpenseInput } from './schemas/expense.schema.js';
import type { ExpenseParserFn } from './routes/expenses.routes.js';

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

    const [{ createApp }, { db }, schema, { pushSchema }, { sql }] =
      await Promise.all([
        import('./app.js'),
        import('./db/index.js'),
        import('./db/schema.js'),
        import('drizzle-kit/api'),
        import('drizzle-orm'),
      ]);
    const mockParser: ExpenseParserFn = async (rawText: string) => ({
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
    });
    app = createApp(db, mockParser);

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

    const [{ createApp }, { db }, schema, { pushSchema }, { sql }] =
      await Promise.all([
        import('./app.js'),
        import('./db/index.js'),
        import('./db/schema.js'),
        import('drizzle-kit/api'),
        import('drizzle-orm'),
      ]);

    const injectedParser: ExpenseParserFn = (rawText: string) =>
      parserImplementation(rawText);
    const app = createApp(db, injectedParser);

    const defaultPgPush = await pushSchema(schema, schemaDb);
    await defaultPgPush.apply();
    const pgPush = await pushSchema(schema, schemaDb);
    await pgPush.apply();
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
  const policyPayload = {
    category: 'Food',
    maxAmount: 25,
    requiresReceipt: true,
    description: 'Team meals capped at 25',
  };

  before(async () => {
    process.env.JWT_SECRET =
      process.env.JWT_SECRET || 'test-jwt-secret-key-at-least-32-chars-long';

    const [{ createApp }, { db }, schema, { pushSchema }, { sql }] =
      await Promise.all([
        import('./app.js'),
        import('./db/index.js'),
        import('./db/schema.js'),
        import('drizzle-kit/api'),
        import('drizzle-orm'),
      ]);
    const mockParser: ExpenseParserFn = async () => ({
      data: {
        title: 'Team dinner',
        amount: 45,
        category: 'Food',
        date: '2026-12-07',
      },
      provider: 'gemini-3.5-flash-lite',
      fallbackTriggered: false,
    });
    const app = createApp(db, mockParser);

    const pgPush = await pushSchema(schema, schemaDb);
    await pgPush.apply();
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
    const updateResponse = await fetch(`${baseUrl}/policies/1`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ maxAmount: 100, requiresReceipt: false }),
    });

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

after(() => pool.end());
