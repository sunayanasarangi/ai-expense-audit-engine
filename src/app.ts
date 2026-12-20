import express, { type Express } from 'express';
import authRouter from './routes/auth.routes.js';
import { createAdminRouter } from './routes/admin.routes.js';
import {
  createExpensesRouter,
  type ExpenseParserFn,
} from './routes/expenses.routes.js';
import { createPoliciesRouter } from './routes/policies.routes.js';
import type { ErrorRequestHandler } from 'express';
import { db as defaultDb } from './db/index.js';
import { parseExpenseFromText } from './services/expense-parser.service.js';
import {
  generateEmbedding,
  type EmbeddingRunner,
} from './services/embedding.service.js';
import {
  auditWithModel,
  type ModelAuditRunner,
} from './services/policy-audit.service.js';
import type { ExpenseQaFn } from './services/expense-qa.service.js';

/*Creates your Express application instance
 *(the central object where you attach middleware and routes).
 */
/*Dependency injection: Accepts a database instance and a parser function as parameters, 
allowing for flexibility in testing and configuration.
*/
export function createApp(
  db: typeof defaultDb = defaultDb,
  parserFn: ExpenseParserFn = parseExpenseFromText,
  embedRunner: EmbeddingRunner = generateEmbedding,
  modelAuditRunner: ModelAuditRunner = auditWithModel,
  qaFn?: ExpenseQaFn
): Express {
  const app = express();

  /*Registers global middleware that runs on every incoming request.
   *Whenever a client sends JSON data (like { "amount": 250, "category": "Food" }),
   *Express automatically parses it and attaches it to req.body.
   */
  app.use(express.json());

  //The Health Check Route (GET /health)

  app.get('/health', (req, res) => {
    res.status(200).json({
      status: 'OK',
      timestamp: new Date().toISOString(),
    });
  });

  app.use(
    '/expenses',
    createExpensesRouter(db, parserFn, embedRunner, modelAuditRunner, qaFn)
  );
  app.use('/policies', createPoliciesRouter(db, embedRunner));
  app.use('/auth', authRouter);
  app.use('/admin', createAdminRouter(db, embedRunner));

  //Global Error Handling Middleware
  //Must always stay at the very bottom so it catches errors from all routes above it).

  const errorHandler: ErrorRequestHandler = (err, _req, res, _next) => {
    const statusCode =
      typeof err === 'object' &&
      err != null &&
      'status' in err &&
      typeof err.status === 'number'
        ? err.status
        : 500;

    const message =
      err instanceof Error ? err.message : 'Internal Server Error';
    res.status(statusCode).json({ error: message });
  };

  app.use(errorHandler);

  return app;
}
