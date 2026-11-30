import { it } from 'vitest';
import { verifyReferralsContract } from './referrals-openapi-contract.js';

it('validates 22 referral operations, 31 schemas and their security headers', () => {
  verifyReferralsContract();
});
