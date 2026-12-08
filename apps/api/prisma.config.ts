import path from 'node:path';
import dotenv from 'dotenv';
import { defineConfig } from 'prisma/config';

if (process.env.NODE_ENV !== 'test' && process.env.SPEC009_RUN_ID === undefined) {
  dotenv.config({ path: path.resolve(import.meta.dirname, '../../.env') });
}

if (
  (process.env.NODE_ENV === 'test' || process.env.SPEC009_RUN_ID !== undefined) &&
  !process.env.DATABASE_URL
) {
  throw new Error('TEST migration commands require an explicit DATABASE_URL.');
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
  },
  datasource: {
    url: process.env.DATABASE_URL ?? 'postgresql://hra_dev:placeholder@127.0.0.1:5432/hra_citas_v2',
  },
});
