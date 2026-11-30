import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { signInReferralBrowser, withReferralBrowser } from './referral-browser-fixture';

test('SPEC-005 shows only the holder state and distinguishes acceptance without a booking', async ({
  page,
}) => {
  test.setTimeout(45_000);
  await withReferralBrowser(page, async (fixture) => {
    const clerk = await fixture.employee(['receive']);
    const reviewer = await fixture.employee(['start_review', 'decide']);
    const holder = await fixture.holder(clerk.account.id, 0);
    const other = await fixture.holder(clerk.account.id, 1);
    const { body } = await clerk
      .send('post', '/admin/referrals', fixture.intake('SYN-OWN-UI'), randomUUID())
      .expect(201);
    const root = '/admin/referrals/' + body.referralId;
    await reviewer
      .send('post', root + '/start-review', { expectedVersion: 1 }, randomUUID())
      .expect(200);
    await reviewer
      .send(
        'post',
        root + '/decide',
        { expectedVersion: 2, decision: 'ACCEPT', reasonCode: 'ADMINISTRATIVE_REQUIREMENTS_MET' },
        randomUUID(),
      )
      .expect(200);
    await signInReferralBrowser(page, holder.cookie);
    await page.goto('/mis-referencias');
    await expect(page.getByRole('heading', { name: 'Mis referencias' })).toBeVisible();
    await page.getByRole('link', { name: 'SYN-OWN-UI' }).click();
    await expect(page.getByText('Aceptada', { exact: true })).toBeVisible();
    await expect(page.getByText('Sin cita programada.', { exact: true })).toBeVisible();
    await expect(page.getByText('ADMINISTRATIVE_REQUIREMENTS_MET')).toHaveCount(0);
    await signInReferralBrowser(page, other.cookie);
    await page.goto('/mis-referencias');
    await expect(page.getByText('No tienes referencias para consultar.')).toBeVisible();
    await page.goto('/mis-referencias/' + body.referralId);
    await expect(page.getByRole('alert')).toContainText('Referencia no encontrada.');
    await expect(page.getByText('SYN-OWN-UI')).toHaveCount(0);
  });
});
