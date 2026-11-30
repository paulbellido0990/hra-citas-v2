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
import {
  createAppointmentsTestDatabase,
  publishedAppointmentFixture,
} from './appointments-fixture.js';

const [command, location] = process.argv.slice(2);
if (command === '--otp' || command === '--stop') {
  if (
    !location ||
    !/^hra-spec004-f-[a-z0-9]+$/i.test(path.basename(location)) ||
    path.dirname(path.resolve(location)) !== path.resolve(os.tmpdir())
  ) {
    throw new Error('Usa el directorio temporal impreso al comenzar el laboratorio.');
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

if (process.env.CI || !process.stdin.isTTY)
  throw new Error('El laboratorio requiere una terminal local interactiva.');
const envFile = await mkdtemp(path.join(os.tmpdir(), 'hra-spec004-f-'));
const lab = await createAppointmentsTestDatabase();
const prisma = lab.db.prisma;
const webOrigin = 'http://127.0.0.1:5274';
const logger = createLogger({ level: 'silent' });
let cleanupApi: (() => Promise<void>) | undefined;
let closeWeb: (() => Promise<void>) | undefined;

try {
  const setup = await publishedAppointmentFixture(lab);
  const { patient, other, admission, draft, clock, path: currentOffer } = setup;
  const past = (await patient.get(currentOffer).expect(200)).body.items;
  async function book(holder: typeof patient, targetSlotId: string) {
    return (
      await holder
        .send(
          'post',
          '/appointments',
          {
            targetSlotId,
            modality: 'SIS',
            confirmed: true,
          },
          randomUUID(),
        )
        .expect(201)
    ).body;
  }
  await book(patient, past[0].id);
  await book(other, past[1].id);
  await prisma.outcomeScope.create({
    data: {
      employeeAccountId: admission.account.id,
      scheduleId: draft.id,
      fixtureRef: 'MANUAL_OUTCOMES',
    },
  });
  const physician = await prisma.physician.findFirstOrThrow({
    where: { codeNormalized: 'MED-SYN-BOOK' },
  });
  const room = await prisma.consultationRoom.findFirstOrThrow({ where: { code: 'CONS-101' } });
  const date = '2026-12-02';
  const scheduleApi = '/admin/scheduling/schedules';
  await admission
    .send('put', '/admin/scheduling/physicians/' + physician.id + '/availability', {
      expectedVersion: physician.version,
      reasonCode: 'SCHEDULE_CORRECTION',
      windows: [
        { date: '2026-12-01', startLocal: '08:00', endLocal: '12:00' },
        { date, startLocal: '08:00', endLocal: '12:00' },
      ],
    })
    .expect(200);
  const future = (
    await admission
      .send('post', scheduleApi, {
        date,
        shiftCode: 'AM',
        physicianId: physician.id,
        specialtyId: room.specialtyId,
        roomId: room.id,
        startLocal: '08:00',
        endLocal: '12:00',
        capacity: 9,
      })
      .expect(201)
  ).body;
  await admission
    .send('post', scheduleApi + '/' + future.id + '/publish', {
      expectedVersion: future.version,
      reasonCode: 'SCHEDULE_CORRECTION',
    })
    .expect(200);
  const available = (await patient.get('/scheduling/availability?date=' + date).expect(200)).body
    .items;
  await book(other, available[0].id);
  await admission
    .send('post', '/admin/scheduling/exceptions', {
      date,
      startLocal: '08:00',
      endLocal: '08:20',
      targetType: 'SCHEDULE',
      targetId: future.id,
      reasonCode: 'ABSENCE',
    })
    .expect(201);
  if ((await prisma.appointmentImpact.count({ where: { resolvedAt: null } })) !== 1) {
    throw new Error('Expected one synthetic impact for scenario F.');
  }

  const config = parseEnv({
    ...process.env,
    DATABASE_URL: lab.url,
    WEB_BASE_URL: webOrigin,
    NODE_ENV: 'test',
    COOKIE_SECURE: 'false',
    MFA_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    CSRF_SECRET: randomBytes(32).toString('hex'),
  });
  const authTime = Date.now();
  const logicalStart = new Date('2026-12-01T14:00:00Z').getTime();
  const labClock = () => new Date(logicalStart + Date.now() - authTime);
  const accounts = [];
  for (const [alias, id] of [
    ['PACIENTE A', patient.account.id],
    ['PACIENTE B', other.account.id],
    ['ADMISION_HRA', admission.account.id],
  ] as const) {
    const password = 'Hra!' + randomBytes(18).toString('base64url') + 'Z9';
    const account = await prisma.digitalAccount.update({
      where: { id },
      data: { passwordHash: await hashPassword(password) },
      select: { email: true },
    });
    accounts.push(alias + '  ' + account.email + '  ' + password);
    if (alias !== 'ADMISION_HRA') {
      const link = await prisma.accountHospitalLink.findUniqueOrThrow({ where: { accountId: id } });
      await prisma.demoEligibility.create({
        data: {
          id: randomUUID(),
          patientId: link.hospitalRecordId,
          modality: 'PARTICULAR',
          decision: 'ELIGIBLE',
          validFrom: new Date('2026-11-30T00:00:00Z'),
          fixtureRef: 'MANUAL_PARTICULAR',
        },
      });
    }
  }
  const secret = generateTotpSecret(admission.account.email).secretBase32;
  const encrypted = encryptTotpSecret(secret, config.MFA_ENCRYPTION_KEY);
  await prisma.mfaFactor.create({
    data: {
      ...encrypted,
      accountId: admission.account.id,
      enrolledAt: labClock(),
      secretCiphertext: Uint8Array.from(encrypted.secretCiphertext),
      secretIv: Uint8Array.from(encrypted.secretIv),
      secretAuthTag: Uint8Array.from(encrypted.secretAuthTag),
    },
  });
  await prisma.session.updateMany({ data: { status: 'REVOKED', revokedAt: clock.now() } });
  const api = createApp({ env: config, db: lab.db, logger, clock: labClock });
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
  process.env.VITE_API_BASE_URL = 'http://127.0.0.1:' + address.port + '/api/v1';
  const root = path.resolve(import.meta.dirname, '../../../web');
  const vite = await createServer({
    root,
    server: { host: '127.0.0.1', port: 5274, strictPort: true },
  });
  closeWeb = () => vite.close();
  await vite.listen();
  const accountFile = path.join(envFile, 'cuentas-sinteticas.txt');
  await writeFile(accountFile, accounts.join('\n') + '\n', { mode: 0o600 });
  process.stdout.write(
    'Laboratorio listo en ' +
      webOrigin +
      '\n' +
      'Cuentas sintéticas: ' +
      accountFile +
      '\n' +
      'Reloj de citas: 01/12/2026 09:00 Lima al arrancar. Oferta futura: 02/12/2026.\n' +
      'Escribe mfa para obtener un código temporal o salir para cerrar el laboratorio.\n',
  );
  await writeFile(
    path.join(envFile, 'totp-local.json'),
    JSON.stringify({ secret, offset: logicalStart - authTime }),
    { mode: 0o600 },
  );
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  const stop = () => terminal.close();
  const checkStop = setInterval(() => {
    void readFile(path.join(envFile, 'stop'))
      .then(stop)
      .catch(() => undefined);
  }, 1000).unref();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    for await (const line of terminal) {
      if (line.trim() === 'salir') break;
      if (line.trim() === 'mfa')
        process.stdout.write(generateTotpCode(secret, labClock().getTime()) + '\n');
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
        await lab.dispose();
      } finally {
        for (const name of ['cuentas-sinteticas.txt', 'totp-local.json', 'stop']) {
          await rm(path.join(envFile, name), { force: true });
        }
        await rmdir(envFile);
      }
    }
  }
}
