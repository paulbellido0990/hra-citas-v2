import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { assertEligibilityBarrier } from '../../src/shared/notifications/eligibility-barrier.js';
import {
  createAppointmentsTestDatabase,
  publishedAppointmentFixture,
  queryOne,
  waitForBlockedTransactions,
} from './appointments-fixture.js';

// Caller -> outer entry -> mode. New eligibility writers must extend this inventory and its races.
// Referrals also calls revokeGrant: only an unconsumed delegation, no appointment event/source.
// Session/password/MFA changes do not alter notification account/contact/link eligibility.
const writers = [
  [
    'appointments/appointment-transaction.ts',
    'runAppointmentTransaction: booking/lifecycle/outcomes/referred',
    'SHARED',
  ],
  ['appointments/appointment-impact-sweep.ts', 'sweepAppointmentImpacts', 'SHARED'],
  [
    'catalogs/catalogs.routes.ts',
    'createCatalogsRouter.adminMutation: indirect registerAppointmentImpacts',
    'SHARED',
  ],
  [
    'medical-schedules/scheduling.routes.ts',
    'schedulingRouter.mutate: indirect registerAppointmentImpacts',
    'SHARED',
  ],
  [
    'patient-portal/notification-consent.service.ts',
    'NotificationConsentService.updateOwn',
    'EXCLUSIVE',
  ],
  [
    'auth/registration.service.ts',
    'ContactVerificationService.verify: contact activation',
    'EXCLUSIVE',
  ],
  [
    'access-control/admin-accounts.routes.ts',
    'createAdminAccountsRouter.handlers: status/roles/link before executeAtomic authorization',
    'EXCLUSIVE',
  ],
] as const;

for (const [file, entry, mode] of writers) {
  it(`inventories and coordinates ${entry} as ${mode} (T012/T013)`, () => {
    const source = readFileSync(new URL('../../src/modules/' + file, import.meta.url), 'utf8');
    expect(source).toMatch(new RegExp("acquireEligibilityBarrier\\(tx,\\s*'" + mode + "'\\)"));
    // Source must acquire at its outer entry, not in the late account/HRA mutation service.
    expect(source).toContain('shared/notifications/eligibility-barrier.js');
  });
}

it('rejects capture with a forged outer barrier', () => {
  const tx = {};
  expect(() => assertEligibilityBarrier(tx, { tx, mode: 'SHARED', xid: '1' })).toThrow(
    /outer transaction/,
  );
});

it('blocks a real booking at the eligibility gate before mutation, then completes once released', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const { patient, path } = await publishedAppointmentFixture(f);
    const offer = await patient.get(path).expect(200);
    const blocker = await f.connect(),
      observer = await f.connect();
    await blocker.query('BEGIN; SELECT pg_advisory_xact_lock(17007,0)');
    const { pid } = await queryOne<{ pid: number }>(blocker, 'SELECT pg_backend_pid() AS pid');
    const booking = patient
      .send(
        'post',
        '/appointments',
        { targetSlotId: offer.body.items[0].id, modality: 'SIS', confirmed: true },
        randomUUID(),
      )
      .then((reply) => reply);
    try {
      await waitForBlockedTransactions(observer, pid, 1);
      expect(await f.db.prisma.appointment.count()).toBe(0);
    } finally {
      await blocker.query('ROLLBACK');
    }
    expect((await booking).status).toBe(201);
  } finally {
    await f.dispose();
  }
}, 30_000);
