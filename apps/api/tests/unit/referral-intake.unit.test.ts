import { expect, it } from 'vitest';
import { normalizeReferralFolio } from '../../src/modules/referrals/referral-intake.service.js';

it('normalizes supported ASCII folios and rejects noncanonical characters and overflow', () => {
  expect(normalizeReferralFolio(' syn-test-01 ')).toBe('SYN-TEST-01');
  for (const disallowed of ['šyn-test', '-SYN-TEST', 'word sample', 'A'.repeat(41), '']) {
    expect(normalizeReferralFolio(disallowed)).toBeNull();
  }
});
