import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import {
  checkReferralViewports,
  signInReferralBrowser,
  withReferralBrowser,
} from './referral-browser-fixture';

test('SPEC-005 observes, corrects and resubmits a referral across two authorized employees', async ({
  page,
}) => {
  test.setTimeout(45_000);
  await withReferralBrowser(page, async (fixture) => {
    const preparer = await fixture.employee(['receive', 'read_work', 'correct', 'resubmit']);
    const reviewer = await fixture.employee(['read_work', 'start_review', 'observe', 'decide']);
    const intake = fixture.intake('SYN-UI-REVIEW');
    const { body } = await preparer
      .send('post', '/admin/referrals', intake, randomUUID())
      .expect(201);
    const path = '/admin/referencias/' + body.referralId;
    await signInReferralBrowser(page, reviewer.cookie);
    await page.goto(path);
    await page.getByRole('button', { name: 'Iniciar evaluación' }).press('Enter');
    await expect(page.getByText('En evaluación', { exact: true })).toBeVisible();
    await page
      .getByLabel('Motivo de observación')
      .selectOption('ADMINISTRATIVE_INFORMATION_INCOMPLETE');
    await page.getByRole('button', { name: 'Observar referencia' }).press('Enter');
    await expect(page.getByText('Observada', { exact: true })).toBeVisible();
    await signInReferralBrowser(page, preparer.cookie);
    await page.goto(path);
    await page
      .getByLabel('Especialidad solicitada corregida')
      .selectOption(intake.requestedSpecialtyId);
    await expect(page.getByLabel('Especialidad solicitada corregida')).toHaveValue(
      intake.requestedSpecialtyId,
    );
    await page.getByLabel('Fuente administrativa de corrección').selectOption('SYN-SOURCE-002');
    await page.getByRole('button', { name: 'Registrar corrección' }).press('Enter');
    await expect(page.getByText('Corrección registrada.')).toBeVisible();
    await page.getByRole('button', { name: 'Reenviar corrección' }).press('Enter');
    await expect(page.getByText('En evaluación', { exact: true })).toBeVisible();
    await signInReferralBrowser(page, reviewer.cookie);
    await page.goto(path);
    await page.getByRole('button', { name: 'Aceptar referencia' }).press('Enter');
    await expect(page.getByText('Aceptada', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Consultar historial' }).press('Enter');
    await expect(page.getByRole('list', { name: 'Historial administrativo' })).toContainText(
      'Corrección',
    );
    await expect(page.getByRole('list', { name: 'Historial administrativo' })).toContainText(
      'Observación',
    );
    await checkReferralViewports(page);
  });
});
