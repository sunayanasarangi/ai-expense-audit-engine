import express from 'express';
import authRouter from './routes/auth.routes.js';
import expensesRouter from './routes/expenses.routes.js';
import type { ErrorRequestHandler } from 'express';

/*Creates your Express application instance
 *(the central object where you attach middleware and routes).
 */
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

app.use('/expenses', expensesRouter);
app.use('/auth', authRouter);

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

  const message = err instanceof Error ? err.message : 'Internal Server Error';
  res.status(statusCode).json({ error: message });
};

app.use(errorHandler);

/*Makes app available to both src/index.js
 *(which opens port 3000 for real traffic) and
 *src/index.test.js (which starts temporary test servers on random ports).
 */
export default app;
