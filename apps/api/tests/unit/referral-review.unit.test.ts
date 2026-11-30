import { expect, it } from 'vitest';
import { canReviewVersion } from '../../src/modules/referrals/referral-review.service.js';

it('allows only an actor who did not prepare the evaluated version', () => {
  expect(canReviewVersion('reviewer', ['preparer', 'corrector'])).toBe(true);
  expect(canReviewVersion('preparer', ['preparer', 'corrector'])).toBe(false);
  expect(canReviewVersion('corrector', ['preparer', 'corrector'])).toBe(false);
});
