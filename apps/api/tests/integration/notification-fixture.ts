import { execFileSync, fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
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
  const port =
    url.port === '5433' ||
    (process.env.CI === 'true' &&
      process.env.NODE_ENV === 'test' &&
      url.username === 'hra_ci' &&
      (url.port === '5432' || url.port === '15432'));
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

export async function installNotificationResourceClock(
  f: { url: string; connect: () => Promise<import('pg').Client> },
  initial: Date,
) {
  assertNotificationTestUrl(f.url);
  if (process.env.NODE_ENV !== 'test' && process.env.TEST_WORKER_INDEX === undefined)
    throw new Error('Resource clock is exclusively TEST.');
  const c = await f.connect();
  await c.query('CREATE TABLE spec007_test_clock(at timestamptz(6) NOT NULL)');
  await c.query('INSERT INTO spec007_test_clock(at) VALUES($1)', [initial]);
  await c.query(
    `CREATE FUNCTION spec007_test_now() RETURNS timestamptz LANGUAGE sql VOLATILE AS 'SELECT at FROM spec007_test_clock'`,
  );
  return {
    set: async (at: Date) => {
      await c.query('UPDATE spec007_test_clock SET at=$1', [at]);
    },
  };
}

/** Partial feature activation is exclusively an isolated TEST fixture, never operational readiness. */
export async function activateNotificationFixture(
  f: { url: string; db: Awaited<ReturnType<typeof createPatientPortalHttpFixture>>['db'] },
  watermark = new Date('2026-12-01T00:00:00Z'),
) {
  const url = assertNotificationTestUrl(f.url);
  if (process.env.NODE_ENV !== 'test' && process.env.TEST_WORKER_INDEX === undefined)
    throw new Error('Only TEST may activate a fixture.');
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

/** Real Prisma deployment of an exact historical cut, without one CLI process per migration. */
function removeOwnedMigrationCut(cut: string, temporaryRoot: string) {
  const resolved = realpathSync(cut);
  if (
    path.dirname(resolved) !== temporaryRoot ||
    !path.basename(resolved).startsWith('hra-spec007-cut-')
  )
    throw new Error('Unsafe temporary fixture cleanup target.');
  rmSync(resolved, { recursive: true, force: true });
}

export function deployNotificationLegacyCut(f: { url: string }, migrations: readonly string[]) {
  assertNotificationTestUrl(f.url);
  const root = fileURLToPath(new URL('../../../../', import.meta.url));
  const temporaryRoot = realpathSync(tmpdir());
  const cut = mkdtempSync(path.join(temporaryRoot, 'hra-spec007-cut-'));
  try {
    const migrationRoot = path.join(cut, 'migrations');
    mkdirSync(migrationRoot);
    for (const name of migrations) {
      if (!/^00(?:0\d|1[0-7])_[a-z_]+$/.test(name))
        throw new Error('Invalid historical migration cut.');
      const target = path.join(migrationRoot, name);
      mkdirSync(target);
      copyFileSync(
        path.join(root, 'apps/api/prisma/migrations', name, 'migration.sql'),
        path.join(target, 'migration.sql'),
      );
    }
    writeFileSync(path.join(migrationRoot, 'migration_lock.toml'), 'provider = "postgresql"\n');
    const config = path.join(cut, 'prisma.config.ts');
    const configModule = path.join(root, 'node_modules/prisma/config.js').replaceAll('\\', '/');
    writeFileSync(
      config,
      `import {defineConfig} from ${JSON.stringify(configModule)};\nexport default defineConfig({schema:${JSON.stringify(path.join(root, 'apps/api/prisma/schema.prisma'))},migrations:{path:${JSON.stringify(migrationRoot)}},datasource:{url:process.env.DATABASE_URL!}});\n`,
    );
    execFileSync(
      process.execPath,
      [
        path.join(root, 'node_modules/prisma/build/index.js'),
        'migrate',
        'deploy',
        '--config',
        config,
      ],
      {
        cwd: path.join(root, 'apps/api'),
        env: { ...process.env, DATABASE_URL: f.url },
        stdio: 'pipe',
      },
    );
  } finally {
    removeOwnedMigrationCut(cut, temporaryRoot);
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
