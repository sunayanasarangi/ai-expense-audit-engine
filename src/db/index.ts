import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema.js';

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error('DATABASE_URL environment variable is required.');
}

export const pool = new Pool({
  connectionString,
  connectionTimeoutMillis: 30_000, // Wait up to 30s for Neon cold-start wake-up
  idleTimeoutMillis: 30_000,
});

export const db = drizzle(pool, { schema });
