import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, rmdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { createServer } from 'vite';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { createLogger } from '../../src/shared/observability/logger.js';
import { hashPassword } from '../../src/shared/security/password.js';
import {
  encryptTotpSecret,
  generateTotpCode,
  generateTotpSecret,
} from '../../src/shared/security/totp.js';
import { createPatientPortalHttpFixture } from './patient-portal-fixture.js';

const [command, location] = process.argv.slice(2);
if (command === '--otp' || command === '--stop') {
  if (
    !location ||
    !/^hra-spec006-lab-[a-z0-9]+$/i.test(path.basename(location)) ||
    path.dirname(path.resolve(location)) !== path.resolve(os.tmpdir())
  ) {
    throw new Error('Usa el directorio temporal impreso al iniciar el laboratorio SPEC-006.');
  }
  if (command === '--stop') {
    await writeFile(path.join(location, 'stop'), '', { flag: 'wx' });
  } else {
    const { secret, offset } = JSON.parse(
      await readFile(path.join(location, 'totp-local.json'), 'utf8'),
    ) as {
      secret: string;
      offset: number;
    };
    process.stdout.write(generateTotpCode(secret, Date.now() + offset) + '\n');
  }
  process.exit(0);
}

const allowNonTty = process.argv.includes('--allow-non-tty');
if (process.env.CI || (!process.stdin.isTTY && !allowNonTty)) {
  throw new Error('El laboratorio T046 requiere una terminal local interactiva.');
}

const envDir = await mkdtemp(path.join(os.tmpdir(), 'hra-spec006-lab-'));
const webOrigin = 'http://127.0.0.1:5276';
const logger = createLogger({ level: 'silent' });
let cleanupApi: (() => Promise<void>) | undefined;
let closeWeb: (() => Promise<void>) | undefined;

function formatLimaDate(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Lima',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const year = parts.find((p) => p.type === 'year')!.value;
  const month = parts.find((p) => p.type === 'month')!.value;
  const day = parts.find((p) => p.type === 'day')!.value;
  return `${year}-${month}-${day}`;
}

function nextOpenLimaDate(base: Date, allowedWeekdays: readonly number[]): string {
  const allowed = new Set(allowedWeekdays);
  for (let offsetDays = 1; offsetDays <= 14; offsetDays++) {
    const candidate = new Date(base.getTime() + offsetDays * 24 * 60 * 60 * 1000);
    const localDate = formatLimaDate(candidate);
    // Compute ISO weekday (1=Mon..7=Sun) strictly for that Lima calendar date
    const utcDay = new Date(`${localDate}T12:00:00Z`).getUTCDay();
    const isoWeekday = utcDay === 0 ? 7 : utcDay;
    if (allowed.has(isoWeekday)) {
      return localDate;
    }
  }
  return formatLimaDate(new Date(base.getTime() + 24 * 60 * 60 * 1000));
}

const startupNow = new Date();
const fixture = await createPatientPortalHttpFixture({
  initialTime: startupNow.toISOString(),
});
const prisma = fixture.db.prisma;

try {
  const policyEffectiveFrom = new Date(startupNow.getTime() - 24 * 60 * 60 * 1000);
  await prisma.schedulingPolicyRevision.updateMany({
    data: { effectiveFrom: policyEffectiveFrom },
  });
  await prisma.demoEligibility.updateMany({
    data: { validFrom: policyEffectiveFrom },
  });
  const policy = await prisma.schedulingPolicyRevision.findFirstOrThrow({
    orderBy: { version: 'desc' },
    select: { weekdays: true },
  });
  const scheduleDate = nextOpenLimaDate(startupNow, policy.weekdays);
  const referralIssueDate = formatLimaDate(startupNow);
  const referralReceivedAt = new Date(startupNow.getTime() - 60 * 60 * 1000).toISOString();

  // Prepare a future published schedule relative to the real clock (3 slots) + 1 SIS booking + 1 ACCEPTED referral for pacienteA
  const room = await prisma.consultationRoom.findFirstOrThrow({ where: { code: 'CONS-101' } });
  const physician = (
    await fixture.admission
      .send('post', '/admin/scheduling/physicians', {
        code: 'MED-SYN-LAB06',
        displayName: 'Dra. Sintetica Laboratorio',
        specialtyIds: [room.specialtyId],
      })
      .expect(201)
  ).body;
  await fixture.admission
    .send('put', `/admin/scheduling/physicians/${physician.id}/availability`, {
      expectedVersion: physician.version,
      reasonCode: 'SCHEDULE_CORRECTION',
      windows: [{ date: scheduleDate, startLocal: '08:00', endLocal: '12:00' }],
    })
    .expect(200);
  const draft = (
    await fixture.admission
      .send('post', '/admin/scheduling/schedules', {
        date: scheduleDate,
        shiftCode: 'AM',
        physicianId: physician.id,
        specialtyId: room.specialtyId,
        roomId: room.id,
        startLocal: '08:00',
        endLocal: '10:00',
        capacity: 3,
      })
      .expect(201)
  ).body;
  await fixture.admission
    .send('post', `/admin/scheduling/schedules/${draft.id}/publish`, {
      expectedVersion: draft.version,
      reasonCode: 'SCHEDULE_CORRECTION',
    })
    .expect(200);
  const avail = (
    await fixture.pacienteA
      .get(`/scheduling/availability?date=${scheduleDate}&physicianId=${physician.id}`)
      .expect(200)
  ).body;
  await fixture.pacienteA
    .send(
      'post',
      '/appointments',
      {
        targetSlotId: (avail.items as Array<{ id: string }>)[0]!.id,
        modality: 'SIS',
        confirmed: true,
      },
      randomUUID(),
    )
    .expect(201);

  const client = await fixture.connect();
  const est = await prisma.hraEstablishment.findFirstOrThrow();
  const originId = randomUUID();
  const refId = randomUUID();
  const revId = randomUUID();
  await client.query('BEGIN');
  await client.query(
    `INSERT INTO referral_origins (id, code, label) VALUES ($1, 'SYN-LAB06-ORIG', 'Centro Salud Sintetico Lab')`,
    [originId],
  );
  await client.query(
    `INSERT INTO referrals (id, origin_id, folio, establishment_id, patient_id, origin_label_at_receipt, received_at, current_revision_id, version, state)
     VALUES ($1, $2, 'REF-LAB06-0001', $3, $4, 'Centro Salud Sintetico Lab', $5, $6, 1, 'RECEIVED')`,
    [refId, originId, est.id, fixture.recordA.id, referralReceivedAt, revId],
  );
  await client.query(
    `INSERT INTO referral_revisions (id, referral_id, ordinal, recorded_by, recorded_at, issue_date, requested_specialty_id, source_ref, source_received_at)
     VALUES ($1, $2, 1, $3, $4, $5, $6, 'SRC-LAB06-1', $4)`,
    [
      revId,
      refId,
      fixture.admission.account.id,
      referralReceivedAt,
      referralIssueDate,
      room.specialtyId,
    ],
  );
  await client.query(
    `INSERT INTO referral_events (id, referral_id, sequence, revision_id, actor_account_id, to_state, action, occurred_at, correlation_id)
     VALUES ($1, $2, 1, $3, $4, 'RECEIVED', 'RECEIVE', $5, $6)`,
    [randomUUID(), refId, revId, fixture.admission.account.id, referralReceivedAt, randomUUID()],
  );
  await client.query(`UPDATE referrals SET state = 'IN_REVIEW', version = 2 WHERE id = $1`, [
    refId,
  ]);
  await client.query(`UPDATE referrals SET state = 'ACCEPTED', version = 3 WHERE id = $1`, [refId]);
  await client.query('COMMIT');

  const config = parseEnv({
    ...process.env,
    DATABASE_URL: fixture.url,
    WEB_BASE_URL: webOrigin,
    NODE_ENV: 'test',
    COOKIE_SECURE: 'false',
    MFA_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    CSRF_SECRET: randomBytes(32).toString('hex'),
  });
  // Use the real system clock so browser cookie Expires and TOTP codes stay synchronized with Chromium (OBS-006-21).
  const labClock = () => new Date();

  const accounts: string[] = [];
  for (const [alias, id] of [
    ['PACIENTE_A (vinculado SIS)', fixture.pacienteA.account.id],
    ['PACIENTE_B (vinculado PARTICULAR)', fixture.pacienteB.account.id],
    ['PACIENTE_SIN_VINCULO', fixture.unlinkedPatient.account.id],
    ['ADMISION_HRA (MFA + scopes)', fixture.admission.account.id],
  ] as const) {
    const password = 'Hra!' + randomBytes(16).toString('base64url') + 'Z9';
    const account = await prisma.digitalAccount.update({
      where: { id },
      data: { passwordHash: await hashPassword(password) },
      select: { email: true },
    });
    accounts.push(`${alias}\t${account.email}\t${password}`);
  }

  const secret = generateTotpSecret(fixture.admission.account.email).secretBase32;
  const encrypted = encryptTotpSecret(secret, config.MFA_ENCRYPTION_KEY);
  await prisma.mfaFactor.upsert({
    where: { accountId: fixture.admission.account.id },
    update: {
      ...encrypted,
      enrolledAt: labClock(),
      secretCiphertext: Uint8Array.from(encrypted.secretCiphertext),
      secretIv: Uint8Array.from(encrypted.secretIv),
      secretAuthTag: Uint8Array.from(encrypted.secretAuthTag),
    },
    create: {
      ...encrypted,
      accountId: fixture.admission.account.id,
      enrolledAt: labClock(),
      secretCiphertext: Uint8Array.from(encrypted.secretCiphertext),
      secretIv: Uint8Array.from(encrypted.secretIv),
      secretAuthTag: Uint8Array.from(encrypted.secretAuthTag),
    },
  });
  await prisma.session.updateMany({ data: { status: 'REVOKED', revokedAt: labClock() } });

  const api = createApp({ env: config, db: fixture.db, logger, clock: labClock });
  const http = api.app.listen(0, '127.0.0.1');
  await once(http, 'listening');
  cleanupApi = async () => {
    await new Promise<void>((resolve, reject) =>
      http.close((error) => (error ? reject(error) : resolve())),
    );
    await api.drainBackgroundWork();
  };
  const address = http.address();
  if (!address || typeof address === 'string') throw new Error('Expected isolated API binding.');
  process.env.VITE_API_BASE_URL = `http://127.0.0.1:${address.port}/api/v1`;

  const webRoot = path.resolve(import.meta.dirname, '../../../web');
  const vite = await createServer({
    root: webRoot,
    server: { host: '127.0.0.1', port: 5276, strictPort: true },
  });
  closeWeb = () => vite.close();
  await vite.listen();

  const accountFile = path.join(envDir, 'cuentas-sinteticas.txt');
  await writeFile(accountFile, accounts.join('\n') + '\n', { mode: 0o600 });
  await writeFile(path.join(envDir, 'totp-local.json'), JSON.stringify({ secret, offset: 0 }), {
    mode: 0o600,
  });

  process.stdout.write(
    [
      '=== Laboratorio local aislado SPEC-006 (T046) listo ===',
      `URL Web: ${webOrigin}`,
      `Portal paciente: ${webOrigin}/mi-portal`,
      `Gestión Admisión: ${webOrigin}/admin/pacientes`,
      `Fecha de oferta sintética futura (Lima): ${scheduleDate}`,
      `Credenciales sintéticas temporales: ${accountFile}`,
      `Directorio de control: ${envDir}`,
      `DNI sintéticos existentes para lookup: ${fixture.recordA.syntheticDni} (${fixture.recordA.hraHistoryCode}), ${fixture.recordB.syntheticDni} (${fixture.recordB.hraHistoryCode})`,
      'Comandos en esta terminal: escribe "mfa" para un código TOTP vigente o "salir" para cierre limpio (solo detiene este laboratorio y elimina la BD temporal).',
      `Cierre limpio desde otra terminal: npx tsx apps/api/tests/integration/patient-portal-manual-lab.ts --stop "${envDir}"`,
      '',
    ].join('\n'),
  );

  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const stop = () => terminal.close();
  const checkStop = setInterval(() => {
    void readFile(path.join(envDir, 'stop'))
      .then(stop)
      .catch(() => undefined);
  }, 1000).unref();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    for await (const line of terminal) {
      if (line.trim() === 'salir') break;
      if (line.trim() === 'mfa') {
        process.stdout.write(generateTotpCode(secret, labClock().getTime()) + '\n');
      }
    }
  } finally {
    clearInterval(checkStop);
    terminal.close();
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
} finally {
  try {
    await closeWeb?.();
  } finally {
    try {
      await cleanupApi?.();
    } finally {
      try {
        await fixture.dispose();
      } finally {
        for (const name of ['cuentas-sinteticas.txt', 'totp-local.json', 'stop']) {
          await rm(path.join(envDir, name), { force: true });
        }
        await rmdir(envDir);
      }
    }
  }
}
