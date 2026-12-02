import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createPatientPortalHttpFixture } from './patient-portal-fixture.js';
import { acquireEligibilityBarrier } from '../../src/shared/notifications/eligibility-barrier.js';
import {
  createAppointmentsTestDatabase,
  publishedAppointmentFixture,
} from './appointments-fixture.js';

export { queryOne, waitForBlock, waitForBlockedTransactions } from './appointments-fixture.js';

export function assertNotificationTestUrl(value: string) {
  const url = new URL(value);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const port = url.port === '5433' || (process.env.CI === 'true' && url.port === '5432');
  if (
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !local ||
    !port ||
    url.search !== '' ||
    !/^\/hra_test_appointments_[a-f0-9]{32}$/.test(url.pathname)
  ) {
    throw new Error('Notification fixtures require an isolated, locally owned TEST database.');
  }
  return url;
}

export function signal() {
  let resolve!: () => void;
  const reached = new Promise<void>((done) => {
    resolve = done;
  });
  return { reached, release: () => resolve() };
}

/** Partial feature activation is exclusively an isolated TEST fixture, never operational readiness. */
export async function activateNotificationFixture(
  f: { url: string; db: Awaited<ReturnType<typeof createPatientPortalHttpFixture>>['db'] },
  watermark = new Date('2026-12-01T00:00:00Z'),
) {
  const url = assertNotificationTestUrl(f.url);
  if (process.env.NODE_ENV !== 'test') throw new Error('Only TEST may activate a fixture.');
  await f.db.prisma.$transaction(async (tx) => {
    const [row] = await tx.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
    if (row?.name !== url.pathname.slice(1)) throw new Error('Unexpected fixture destination.');
    await acquireEligibilityBarrier(tx, 'EXCLUSIVE');
    await tx.notificationMechanismState.update({
      where: { id: 1 },
      data: { enabled: true, activatedFrom: watermark },
    });
  });
}

export async function createNotificationSourceFixture() {
  const f = await createAppointmentsTestDatabase();
  try {
    const setup = await publishedAppointmentFixture(f);
    await activateNotificationFixture(f);
    await setup.patient
      .send(
        'put',
        '/patient-portal/notification-consent',
        {
          granted: true,
          expectedVersion: 0,
          consentVersion: 'optin-v1',
        },
        randomUUID(),
      )
      .expect(200);
    const offer = await setup.patient.get(setup.path).expect(200);
    const booked = await setup.patient
      .send(
        'post',
        '/appointments',
        {
          targetSlotId: offer.body.items[0].id,
          modality: 'SIS',
          confirmed: true,
        },
        randomUUID(),
      )
      .expect(201);
    const source = await f.db.prisma.notificationSourceSnapshot.findFirstOrThrow({
      where: { appointmentId: booked.body.appointmentId },
    });
    return { ...f, setup, source };
  } catch (error) {
    await f.dispose();
    throw error;
  }
}

export async function createNotificationFixture() {
  const f = await createPatientPortalHttpFixture();
  try {
    const url = assertNotificationTestUrl(f.url);
    const client = await f.connect();
    const result = await client.query<{ name: string; version: number }>(
      "SELECT current_database() AS name, current_setting('server_version_num')::int AS version",
    );
    if (
      result.rows[0]?.name !== url.pathname.slice(1) ||
      result.rows[0].version < 160000 ||
      result.rows[0].version >= 170000
    ) {
      throw new Error('Notification validation requires the owned PostgreSQL 16 TEST database.');
    }
    return {
      ...f,
      async terminateBackend(pid: number) {
        const result = await client.query<{ terminated: boolean }>(
          `SELECT pg_terminate_backend(pid) AS terminated FROM pg_stat_activity
           WHERE pid=$1 AND datname=current_database() AND pid<>pg_backend_pid()`,
          [pid],
        );
        if (result.rowCount !== 1) throw new Error('Backend is not owned by this TEST database.');
        return result.rows[0]!.terminated;
      },
      worker() {
        assertNotificationTestUrl(f.url);
        return fork(
          fileURLToPath(new URL('./notification-worker-process.ts', import.meta.url)),
          [],
          {
            execArgv: ['--import', 'tsx'],
            env: {
              ...process.env,
              DATABASE_URL: f.url,
              NODE_ENV: 'test',
              SPEC007_TEST_RUN: randomUUID(),
            },
            stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
          },
        );
      },
    };
  } catch (error) {
    await f.dispose();
    throw error;
  }
}
