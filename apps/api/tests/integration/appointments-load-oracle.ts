import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  createAppointmentsTestDatabase,
  publishedAppointmentFixture,
  queryOne,
} from './appointments-fixture.js';
import { provisionNormalOffer } from './appointments-normal-fixture.js';
import { schedulingActor, schedulingOrigin } from './scheduling-http-fixture.js';

const normal = process.argv.includes('--normal');
const k6 = process.env.HRA_K6_BINARY;
if (!k6) throw new Error('HRA_K6_BINARY must identify the approved local k6 executable.');
const fixture = await createAppointmentsTestDatabase();
let closing: (() => Promise<unknown>) | undefined;
let scratch: string | undefined;
try {
  const setup = await publishedAppointmentFixture(fixture);
  const { app, admission, patient, path: offerPath } = setup;
  const slots = normal ? await provisionNormalOffer(setup) : [];
  const offer = (await patient.get(offerPath).expect(200)).body;
  const slot = String(offer.items[0].id);
  const sql = await fixture.connect();

  const actors = [];
  for (let i = 0; i < 100; i++) {
    const actor = await schedulingActor(app, 'PACIENTE');
    const patientId = randomUUID();
    await sql.query(
      `INSERT INTO hospital_records (id,synthetic_dni,hra_history_code,full_name)
      VALUES($1,$2,$3,'Paciente sintetico')`,
      [patientId, '98' + String(i).padStart(6, '0'), 'HRA-SYN-K6-' + i],
    );
    await fixture.db.prisma.accountHospitalLink.create({
      data: {
        accountId: actor.account.id,
        hospitalRecordId: patientId,
        linkedByAccountId: admission.account.id,
        reason: 'Carga TEST sintetica',
      },
    });
    await sql.query(
      `INSERT INTO appointment_demo_eligibility(id,patient_id,modality,decision,valid_from,fixture_ref)
      VALUES($1,$2,'SIS','ELIGIBLE','2026-11-30','K6_TEST')`,
      [randomUUID(), patientId],
    );
    actors.push({ ...actor.syntheticHttpCredentials(), key: randomUUID() });
  }
  scratch = await mkdtemp(path.join(tmpdir(), 'hra-k6-'));
  const file = path.join(scratch, 'participants.json');
  const listener = app.app.listen(0, '127.0.0.1');
  closing = () =>
    new Promise<void>((resolve, reject) =>
      listener.close((err) => (err ? reject(err) : resolve())),
    );
  await new Promise<void>((resolve, reject) =>
    listener.once('listening', resolve).once('error', reject),
  );
  const address = listener.address();
  if (!address || typeof address === 'string') throw new Error('Expected TEST loopback listener.');
  await writeFile(
    file,
    JSON.stringify({
      base: 'http://127.0.0.1:' + address.port,
      slot,
      slots,
      run: randomUUID(),
      actors,
      origin: schedulingOrigin,
    }),
    { mode: 0o600 },
  );
  if (normal) {
    const child = spawn(
      k6,
      ['run', '--quiet', path.join(import.meta.dirname, '../load/appointment-normal.k6.js')],
      {
        env: { ...process.env, HRA_BOOKING_FIXTURE: file, K6_NO_USAGE_REPORT: 'true' },
        stdio: ['ignore', 'pipe', 'inherit'],
      },
    );
    let summary = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      summary += chunk;
    });
    const code = await new Promise<number | null>((resolve, reject) =>
      child.once('close', resolve).once('error', reject),
    );
    process.stdout.write(summary);
    const report = JSON.parse(summary.trim().split('\n').at(-1)!) as {
      normal: {
        success: number;
        conflicts: number;
        unexpected: { passes: number };
        latencyMs: { 'p(95)': number };
      };
      httpRequests: number;
    };
    const results = await queryOne<{
      booked: number;
      assignments: number;
      tickets: number;
      receipts: number;
      audits: number;
    }>(
      sql,
      `
      SELECT (SELECT count(*) FROM appointment_occupancies)::int AS booked,
      (SELECT count(*) FROM appointment_assignments)::int AS assignments,
      (SELECT count(*) FROM appointment_tickets)::int AS tickets,
      (SELECT count(*) FROM appointment_receipts WHERE operation='confirmOwnAppointment')::int AS receipts,
      (SELECT count(*) FROM security_audit_logs WHERE action='APPOINTMENT_CONFIRMED' AND outcome='SUCCESS')::int AS audits
    `,
    );
    const normalRequests =
      report.normal.success + report.normal.conflicts + report.normal.unexpected.passes;
    const warmup = report.httpRequests - normalRequests;
    console.log(
      JSON.stringify({
        availableSlots: slots.length,
        warmup,
        normalRequests,
        ...results,
        k6Exit: code,
      }),
    );
    if (
      code !== 0 ||
      normalRequests < 900 ||
      warmup < 1 ||
      Object.values(results).some((count) => count !== report.normal.success + warmup)
    )
      process.exitCode = 1;
  } else {
    const arrivals = new Set<string>();
    const expectedKeys = new Set<string>(actors.map((actor) => actor.key));
    listener.prependListener('request', (req) => {
      const key = req.headers['idempotency-key'];
      if (
        req.method === 'POST' &&
        req.url === '/api/v1/appointments' &&
        typeof key === 'string' &&
        expectedKeys.has(key)
      )
        arrivals.add(key);
    });
    const observer = await fixture.connect();
    const holder = await fixture.connect();
    const { pid } = await queryOne<{ pid: number }>(holder, 'SELECT pg_backend_pid() AS pid');
    await holder.query('BEGIN');
    await holder.query('SELECT id FROM hra_establishment WHERE singleton_key=1 FOR UPDATE');
    const child = spawn(
      k6,
      ['run', '--quiet', path.join(import.meta.dirname, '../load/appointment-single-slot.k6.js')],
      {
        env: { ...process.env, HRA_BOOKING_FIXTURE: file, K6_NO_USAGE_REPORT: 'true' },
        stdio: ['ignore', 'inherit', 'inherit'],
      },
    );
    const completed = new Promise<number | null>((resolve, reject) =>
      child.once('close', resolve).once('error', reject),
    );
    void completed.catch(() => undefined);
    const start = performance.now();
    let waiting = 0;
    let ingressAtRelease = 0;
    try {
      do {
        const result = await queryOne<{ waiting: number }>(
          observer,
          `
        WITH RECURSIVE waiting_chain(pid) AS (
          SELECT $1::int UNION
          SELECT activity.pid FROM pg_stat_activity activity, waiting_chain chain
          WHERE activity.datname=current_database() AND chain.pid=ANY(pg_blocking_pids(activity.pid))
        )
        SELECT (count(*)-1)::int AS waiting FROM waiting_chain
      `,
          [pid],
        );
        waiting = result.waiting;
        if (waiting >= 2 && arrivals.size === 100) break;
        await delay(20);
      } while (performance.now() - start < 5_000);
    } finally {
      ingressAtRelease = arrivals.size;
      await holder.query('ROLLBACK');
    }
    const contention = Math.round(performance.now() - start);
    const result = await completed;
    const values = await queryOne<{
      occupancies: number;
      assignments: number;
      tickets: number;
      receipts: number;
      successes: number;
    }>(
      sql,
      `
    SELECT (SELECT count(*) FROM appointment_occupancies WHERE slot_id=$1)::int AS occupancies,
      (SELECT count(*) FROM appointment_assignments WHERE slot_id=$1)::int AS assignments,
      (SELECT count(*) FROM appointment_tickets t JOIN appointment_assignments a ON a.id=t.assignment_id WHERE a.slot_id=$1)::int AS tickets,
      (SELECT count(*) FROM appointment_receipts WHERE operation='confirmOwnAppointment')::int AS receipts,
      (SELECT count(*) FROM security_audit_logs WHERE action='APPOINTMENT_CONFIRMED' AND outcome='SUCCESS')::int AS successes
  `,
      [slot],
    );
    const after = (await patient.get(offerPath).expect(200)).body;
    const winnerHidden =
      after.total === offer.total - 1 &&
      after.items.every((item: { id: string }) => item.id !== slot);
    process.stdout.write(
      JSON.stringify({
        ingressAtRelease,
        waiting,
        contentionMs: contention,
        winnerHidden,
        ...values,
      }) + '\n',
    );
    if (
      result !== 0 ||
      ingressAtRelease !== 100 ||
      waiting < 2 ||
      !winnerHidden ||
      Object.values(values).some((count) => count !== 1)
    ) {
      throw new Error('Campaign failed HTTP, contention or PostgreSQL assertions.');
    }
  }
} finally {
  try {
    await closing?.();
  } finally {
    try {
      await fixture.dispose();
    } finally {
      if (scratch) {
        await rm(path.join(scratch, 'participants.json'), { force: true });
        await rmdir(scratch);
      }
    }
  }
}
