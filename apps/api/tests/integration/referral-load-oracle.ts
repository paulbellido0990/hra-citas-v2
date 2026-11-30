import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, rm, rmdir, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createReferredBookingFixture } from './referrals-scheduling-fixture.js';
import { provisionNormalOffer } from './appointments-normal-fixture.js';
import { schedulingActor, schedulingOrigin } from './scheduling-http-fixture.js';
import { queryOne } from './appointments-fixture.js';
import { parseEnv } from '../../src/config/env.js';

const k6 = process.env.HRA_K6_BINARY;
if (!k6) throw new Error('HRA_K6_BINARY must identify the verified local k6 executable.');
const normal = process.argv.includes('--normal');
const f = await createReferredBookingFixture();
let scratch: string | undefined;
let close: (() => Promise<void>) | undefined;

try {
  const distinct = normal ? await provisionNormalOffer(f) : [];
  const targets = normal ? distinct : Array<string>(100).fill(f.slot.id);
  const origin = await f.db.prisma.referralOrigin.findFirstOrThrow();
  const client = await f.connect();
  const now = f.clock.now();
  const limit = parseEnv({ ...process.env, DATABASE_URL: f.url }).ABUSE_REGISTER_THRESHOLD;
  const perEmployee = normal ? Math.min(4, limit - 1) : 1;
  const employees: Awaited<ReturnType<typeof schedulingActor>>[] = [];
  const count = Math.ceil(targets.length / perEmployee);
  for (let i = 0; i < count; i += 8) {
    employees.push(
      ...(await Promise.all(
        Array.from({ length: Math.min(8, count - i) }, async () => {
          const actor = await schedulingActor(f.app, 'ADMISION_HRA');
          await f.grantReferralScope(actor.account.id, ['schedule']);
          return actor;
        }),
      )),
    );
  }
  // Controlled fixtures mimic already accepted referrals and issued grants. The
  // measured operation begins with the actual HTTP booking endpoint.
  const participants = targets.map((slot, index) => {
    const employee = employees[Math.floor(index / perEmployee)]!;
    return {
      index,
      slot,
      employee: employee.account.id,
      referral: randomUUID(),
      holder: randomUUID(),
      patient: randomUUID(),
      revision: randomUUID(),
      grant: randomUUID(),
    };
  });
  const payload = JSON.stringify(participants);
  await client.query('BEGIN');
  try {
    await client.query(
      `CREATE TEMP TABLE load_inputs ON COMMIT DROP AS
      SELECT * FROM jsonb_to_recordset($1::jsonb) AS row("index" integer,slot uuid,employee uuid,
        referral uuid,holder uuid,patient uuid,revision uuid,"grant" uuid)`,
      [payload],
    );
    await client.query(
      `
      INSERT INTO digital_accounts(id,email,password_hash,status,contact_verified_at,updated_at)
      SELECT holder,'ref-load-'||"index"||'@synthetic.hra.local','fixture-no-login','ACTIVE',$1,$1 FROM load_inputs
    `,
      [now],
    );
    await client.query(`
      INSERT INTO hospital_records(id,synthetic_dni,hra_history_code,full_name)
      SELECT patient,'98'||lpad("index"::text,6,'0'),'HRA-SYN-REFLOAD-'||"index",'Paciente sintético' FROM load_inputs
    `);
    await client.query(`
      INSERT INTO account_roles(account_id,role_id,assigned_by_account_id)
      SELECT load.holder,role.id,load.employee FROM load_inputs load CROSS JOIN roles role
      WHERE role.code='PACIENTE'
    `);
    await client.query(`
      INSERT INTO account_hospital_links(id,account_id,hospital_record_id,linked_by_account_id,reason)
      SELECT gen_random_uuid(),holder,patient,employee,'Carga sintética de referencia' FROM load_inputs
    `);
    await client.query(
      `
      INSERT INTO referrals(id,origin_id,folio,establishment_id,patient_id,origin_label_at_receipt,received_at,current_revision_id)
      SELECT referral,$1,'SYN-LOAD-'||"index",hra.id,patient,'Origen sintético', $2,revision
      FROM load_inputs CROSS JOIN hra_establishment hra
    `,
      [origin.id, now],
    );
    await client.query(
      `
      INSERT INTO referral_revisions(id,referral_id,ordinal,recorded_by,recorded_at,issue_date,requested_specialty_id,source_ref,source_received_at)
      SELECT revision,referral,1,employee,$1,'2026-12-01',slot.specialty_id,'SYN-SOURCE-001',$1
      FROM load_inputs JOIN availability_slots slot ON slot.id=load_inputs.slot
    `,
      [now],
    );
    await client.query(
      `
      INSERT INTO referral_events(id,referral_id,sequence,revision_id,actor_account_id,to_state,action,occurred_at,correlation_id)
      SELECT gen_random_uuid(),referral,1,revision,employee,'RECEIVED','RECEIVE',$1,gen_random_uuid() FROM load_inputs
    `,
      [now],
    );
    for (const [version, state, previous, action, reason] of [
      [2, 'IN_REVIEW', 'RECEIVED', 'START_REVIEW', null],
      [3, 'ACCEPTED', 'IN_REVIEW', 'ACCEPT', 'ADMINISTRATIVE_REQUIREMENTS_MET'],
    ]) {
      await client.query(
        `UPDATE referrals SET state=$1::"ReferralState",version=$2 WHERE id IN (SELECT referral FROM load_inputs)`,
        [state, version],
      );
      await client.query(
        `
        INSERT INTO referral_events(id,referral_id,sequence,revision_id,actor_account_id,from_state,to_state,action,occurred_at,correlation_id,reason_code)
        SELECT gen_random_uuid(),referral,$1,revision,$2,$3::"ReferralState",$4::"ReferralState",$5,$6,gen_random_uuid(),$7
        FROM load_inputs
      `,
        [version, f.reviewer.account.id, previous, state, action, now, reason],
      );
    }
    await client.query(
      `
      INSERT INTO appointment_assistance_grants(id,patient_id,holder_account_id,employee_account_id,purpose,target_slot_id,modality,
        confirmed_at,expires_at,referral_id,referral_version)
      SELECT "grant",patient,holder,employee,'BOOK',slot,'REFERRED',$1,$2,referral,3 FROM load_inputs
    `,
      [now, new Date(now.getTime() + 15 * 60_000)],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
  const requests = participants.map((row) => ({
    ...employees[Math.floor(row.index / perEmployee)]!.syntheticHttpCredentials(),
    route: '/api/v1/admin/referrals/' + row.referral + '/schedule',
    key: randomUUID(),
    body: { expectedVersion: 3, grantId: row.grant, confirmed: true },
  }));
  scratch = await mkdtemp(path.join(tmpdir(), 'hra-spec005-load-'));
  const input = path.join(scratch, 'participants.json');
  const server = f.app.app.listen(0, '127.0.0.1');
  close = () =>
    new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected an isolated listener.');
  await writeFile(
    input,
    JSON.stringify({
      base: 'http://127.0.0.1:' + address.port,
      origin: schedulingOrigin,
      requests,
    }),
    { mode: 0o600 },
  );
  const pendingKeys = new Set<string>(requests.map(({ key }) => key));
  const arrivals = new Set<string>();
  let waited = 0;
  let ingress = 0;
  let barrierMs = 0;
  const holder = normal ? null : await f.connect();
  const observer = normal ? null : await f.connect();
  if (holder) {
    server.prependListener('request', (req) => {
      const key = req.headers['idempotency-key'];
      if (typeof key === 'string' && pendingKeys.has(key)) arrivals.add(key);
    });
    await holder.query('BEGIN');
    await holder.query('SELECT id FROM hra_establishment WHERE singleton_key=1 FOR UPDATE');
  }
  const worker = spawn(
    k6,
    [
      'run',
      '--quiet',
      path.join(
        import.meta.dirname,
        '../load',
        normal ? 'referral-normal-booking.k6.js' : 'referral-single-slot.k6.js',
      ),
    ],
    {
      env: { ...process.env, HRA_REFERRAL_LOAD: input, K6_NO_USAGE_REPORT: 'true' },
      stdio: ['ignore', 'pipe', 'inherit'],
      windowsHide: true,
    },
  );
  let report = '';
  worker.stdout.setEncoding('utf8').on('data', (chunk) => {
    report += String(chunk);
  });
  const finished = new Promise<number | null>((resolve, reject) =>
    worker.once('close', resolve).once('error', reject),
  );
  void finished.catch(() => undefined);
  if (holder && observer) {
    const { pid } = await queryOne<{ pid: number }>(holder, 'SELECT pg_backend_pid() AS pid');
    const start = performance.now();
    try {
      do {
        ({ waited } = await queryOne<{ waited: number }>(
          observer,
          `
          WITH RECURSIVE chain(pid) AS(SELECT $1::int UNION SELECT a.pid FROM pg_stat_activity a,chain
           WHERE a.datname=current_database() AND chain.pid=ANY(pg_blocking_pids(a.pid)))
          SELECT count(*)::int-1 AS waited FROM chain
        `,
          [pid],
        ));
        if (waited >= 2 && arrivals.size === 100) break;
        await delay(20);
      } while (performance.now() - start < 5000);
    } finally {
      ingress = arrivals.size;
      barrierMs = Math.round(performance.now() - start);
      await holder.query('ROLLBACK');
    }
  }
  const result = await finished;
  const metrics = JSON.parse(report.trim().split('\n').at(-1) ?? '{}');
  const rows = await queryOne<Record<string, number>>(
    client,
    `
    SELECT (SELECT count(*) FROM appointments WHERE modality='REFERRED')::int AS appointments,
      (SELECT count(*) FROM appointment_occupancies)::int AS occupancies,
      (SELECT count(*) FROM appointment_assignments)::int AS assignments,
      (SELECT count(*) FROM appointment_tickets)::int AS tickets,
      (SELECT count(*) FROM appointment_receipts WHERE operation='scheduleReferredAppointment')::int AS receipts,
      (SELECT count(*) FROM referral_scheduling_attempts WHERE status='COMMITTED')::int AS committed,
      (SELECT count(*) FROM appointment_assistance_grants WHERE consumed_at IS NOT NULL)::int AS grants,
      (SELECT count(*) FROM referral_events WHERE action='SCHEDULE')::int AS history,
      (SELECT count(*) FROM security_audit_logs WHERE action='REFERRAL_SCHEDULED' AND outcome='SUCCESS')::int AS audit
  `,
  );
  console.info(
    JSON.stringify({
      mode: normal ? 'normal' : 'contention',
      targets: targets.length,
      ingress,
      waited,
      barrierMs,
      metrics,
      oracles: rows,
      k6Exit: result,
    }),
  );
  const expected = normal ? metrics.http_reqs?.count : 1;
  if (
    result !== 0 ||
    !expected ||
    Object.values(rows).some((value) => value !== expected) ||
    (!normal && (ingress !== 100 || waited < 2))
  ) {
    throw new Error('Referral k6 HTTP, contention or persistence controls did not pass.');
  }
} finally {
  try {
    await close?.();
    await f.app.drainBackgroundWork();
  } finally {
    await f.dispose();
    if (scratch) {
      await rm(path.join(scratch, 'participants.json'), { force: true });
      await rmdir(scratch);
    }
  }
}
