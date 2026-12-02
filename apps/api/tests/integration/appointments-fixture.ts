import { randomUUID } from 'node:crypto';

import { seedSyntheticData } from '../../prisma/seeds/synthetic.seed.js';
import { createApp } from '../../src/app.js';
import { createLogger } from '../../src/shared/observability/logger.js';
import { parseEnv } from '../../src/config/env.js';
import { schedulingActor, schedulingOrigin } from './scheduling-http-fixture.js';
import { createSchedulingTestDatabase, schedulingClock } from './scheduling-fixture.js';

export {
  queryOne,
  schedulingClock,
  waitForBlock,
  waitForBlockedTransactions,
} from './scheduling-fixture.js';

export function createAppointmentsTestDatabase() {
  return createSchedulingTestDatabase({ prefix: 'hra_test_appointments_', requiredPort: '5433' });
}

export async function publishedAppointmentFixture(
  f: Awaited<ReturnType<typeof createAppointmentsTestDatabase>>,
  capacity = 2,
  day = '2026-12-01',
  effectiveFrom?: Date,
) {
  const clock = schedulingClock(day + 'T12:00:00Z');
  const policyStart = new Date(Date.parse(day + 'T00:00:00Z') - 86_400_000);
  f.deploy();
  await seedSyntheticData(f.db.prisma);
  await f.db.prisma.schedulingPolicyRevision.updateMany({
    data: { effectiveFrom: effectiveFrom ?? policyStart },
  });
  const app = createApp({
    db: f.db,
    logger: createLogger({ level: 'silent' }),
    clock: clock.now,
    env: parseEnv({
      ...process.env,
      DATABASE_URL: f.url,
      NODE_ENV: 'test',
      COOKIE_SECURE: 'false',
      WEB_BASE_URL: schedulingOrigin,
    }),
  });
  const patient = await schedulingActor(app, 'PACIENTE');
  const other = await schedulingActor(app, 'PACIENTE');
  const admission = await schedulingActor(app, 'ADMISION_HRA');
  for (const [index, subject] of [patient, other].entries()) {
    const record = await f.db.prisma.hospitalRecord.findFirstOrThrow({
      orderBy: { id: 'asc' },
      skip: index,
    });
    await f.db.prisma.accountHospitalLink.create({
      data: {
        accountId: subject.account.id,
        hospitalRecordId: record.id,
        linkedByAccountId: admission.account.id,
        reason: 'Fixture sintetica',
      },
    });
    const client = await f.connect();
    await client.query(
      `
      INSERT INTO appointment_demo_eligibility (id,patient_id,modality,decision,valid_from,fixture_ref)
      VALUES($1,$2,'SIS','ELIGIBLE',$3,'BOOKING_TEST')
    `,
      [randomUUID(), record.id, policyStart.toISOString().slice(0, 10)],
    );
  }
  const room = await f.db.prisma.consultationRoom.findFirstOrThrow({
    where: { code: 'CONS-101' },
  });
  const admin = '/admin/scheduling';
  const physician = (
    await admission
      .send('post', admin + '/physicians', {
        code: 'MED-SYN-BOOK',
        displayName: 'Medico sintetico',
        specialtyIds: [room.specialtyId],
      })
      .expect(201)
  ).body;
  await admission
    .send('put', admin + '/physicians/' + physician.id + '/availability', {
      expectedVersion: physician.version,
      reasonCode: 'SCHEDULE_CORRECTION',
      windows: [{ date: day, startLocal: '08:00', endLocal: '12:00' }],
    })
    .expect(200);
  const draft = (
    await admission
      .send('post', admin + '/schedules', {
        date: day,
        shiftCode: 'AM',
        physicianId: physician.id,
        specialtyId: room.specialtyId,
        roomId: room.id,
        startLocal: '08:00',
        endLocal: '09:00',
        capacity,
      })
      .expect(201)
  ).body;
  await admission
    .send('post', admin + '/schedules/' + draft.id + '/publish', {
      expectedVersion: draft.version,
      reasonCode: 'SCHEDULE_CORRECTION',
    })
    .expect(200);
  const path = '/scheduling/availability?date=' + day + '&physicianId=' + physician.id;
  return { clock, path, patient, other, admission, draft, app };
}
