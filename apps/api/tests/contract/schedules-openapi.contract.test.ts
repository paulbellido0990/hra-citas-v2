import { it } from 'vitest';
import { verifySchedulingContract } from './scheduling-contract.js';

it(
  'compiles the 17 operations and their session, CSRF and idempotency declarations',
  verifySchedulingContract,
);
