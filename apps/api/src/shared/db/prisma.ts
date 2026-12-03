import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import { getEnv } from '../../config/env.js';
import { PrismaClient } from '../../generated/prisma/client.js';
import { createLogger } from '../observability/logger.js';

const poolLogger = createLogger();

export interface DatabaseContext {
  pool: Pool;
  prisma: PrismaClient;
  disconnect: () => Promise<void>;
}

export function createDatabaseContext(connectionString: string): DatabaseContext {
  const pool = new Pool({ connectionString, connectionTimeoutMillis: 1_000 });
  // Readiness can release a client into the pool before Prisma connects.
  pool.on('error', () => {
    poolLogger.warn({ event: 'pg_idle_client_error' }, 'Se perdió un cliente ocioso del pool.');
  });
  const adapter = new PrismaPg(pool);
  const prisma = new PrismaClient({ adapter });

  return {
    pool,
    prisma,
    disconnect: async () => {
      await prisma.$disconnect();
      await pool.end();
    },
  };
}

let sharedContext: DatabaseContext | null = null;

export function getDatabaseContext(): DatabaseContext {
  if (!sharedContext) {
    const env = getEnv();
    sharedContext = createDatabaseContext(env.DATABASE_URL);
  }
  return sharedContext;
}

export function getPrisma(): PrismaClient {
  return getDatabaseContext().prisma;
}

export function getPgPool(): Pool {
  return getDatabaseContext().pool;
}

export async function disconnectDatabase(): Promise<void> {
  if (sharedContext) {
    const current = sharedContext;
    sharedContext = null;
    await current.disconnect();
  }
}
