import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** Executable source inventory for data-model §3. This describes invalidation,
 * never replaces domain authorization/locks or claims causal SQL coverage. */
export const spec009WriterTables = {
  specialties: { family: ['specialties', 'offer_control'], schedule: null },
  consultation_rooms: { family: ['rooms', 'offer_control'], schedule: null },
  hra_establishment: { family: ['offer_control'], schedule: null },
  physicians: { family: ['offer_control'], schedule: null },
  physician_specialties: { family: ['offer_control'], schedule: null },
  physician_availability: { family: ['offer_control'], schedule: null },
  scheduling_policy_revisions: { family: ['offer_control'], schedule: null },
  scheduling_shift_windows: { family: ['offer_control'], schedule: null },
  scheduling_calendar_overrides: { family: ['offer_control'], schedule: null },
  schedules: { family: ['offer_shard'], schedule: 'id' },
  schedule_revisions: { family: ['offer_shard'], schedule: 'schedule_id' },
  schedule_revision_slots: { family: ['offer_shard'], schedule: 'schedule_id' },
  availability_slots: { family: ['offer_shard'], schedule: 'schedule_id' },
  schedule_occupancies: { family: ['offer_shard'], schedule: 'schedule_id' },
  schedule_exceptions: { family: ['offer_control'], schedule: null },
  slot_suppressions: { family: ['offer_shard'], schedule: 'availability_slots.slot_id' },
  appointment_occupancies: { family: ['offer_shard'], schedule: 'availability_slots.slot_id' },
} as const;

export type Spec009WriterTable = keyof typeof spec009WriterTables;
type Writer = {
  id: string;
  source: string;
  entrypoints: readonly string[];
  tables: readonly Spec009WriterTable[];
  http: boolean;
};

export const spec009Writers = [
  {
    id: 'SPECIALTY',
    source: 'catalogs/specialty.service.ts',
    entrypoints: ['create', 'update', 'deactivate', 'reactivate'],
    tables: ['specialties'],
    http: true,
  },
  {
    id: 'ROOM',
    source: 'catalogs/consultation-room.service.ts',
    entrypoints: ['create', 'update', 'deactivate', 'reactivate'],
    tables: ['consultation_rooms'],
    http: true,
  },
  {
    id: 'ESTABLISHMENT',
    source: 'catalogs/establishment.service.ts',
    entrypoints: ['updateEstablishment'],
    tables: ['hra_establishment'],
    http: true,
  },
  {
    id: 'PHYSICIAN',
    source: 'medical-schedules/physicians.service.ts',
    entrypoints: ['createPhysician', 'updatePhysician'],
    tables: ['physicians', 'physician_specialties', 'slot_suppressions'],
    http: true,
  },
  {
    id: 'PHYSICIAN_AVAILABILITY',
    source: 'medical-schedules/schedule-preparation.service.ts',
    entrypoints: ['setPhysicianAvailability'],
    tables: ['physicians', 'physician_availability', 'slot_suppressions'],
    http: true,
  },
  {
    id: 'POLICY',
    source: 'medical-schedules/scheduling-policy.service.ts',
    entrypoints: ['seedSchedulingPolicy', 'updatePolicy'],
    tables: [
      'scheduling_policy_revisions',
      'scheduling_shift_windows',
      'scheduling_calendar_overrides',
    ],
    http: true,
  },
  {
    id: 'SCHEDULE_PREPARATION',
    source: 'medical-schedules/schedule-preparation.service.ts',
    entrypoints: ['prepareSchedule', 'editSchedule', 'holdOccupancy', 'setScheduleState'],
    tables: [
      'schedules',
      'schedule_revisions',
      'schedule_revision_slots',
      'availability_slots',
      'schedule_occupancies',
      'slot_suppressions',
    ],
    http: true,
  },
  {
    id: 'SCHEDULE_PUBLICATION',
    source: 'medical-schedules/schedule-publication.service.ts',
    entrypoints: ['publishSchedule', 'withdrawSchedule', 'resumeSchedule'],
    tables: ['schedules', 'schedule_occupancies', 'slot_suppressions'],
    http: true,
  },
  {
    id: 'EXCEPTION_RF063',
    source: 'medical-schedules/schedule-exceptions.service.ts',
    entrypoints: ['createScheduleException', 'endScheduleException'],
    tables: ['schedule_exceptions'],
    http: true,
  },
  {
    id: 'SUPPRESSION',
    source: 'medical-schedules/availability.service.ts',
    entrypoints: ['suppressIneligibleSlots'],
    tables: ['slot_suppressions'],
    http: false,
  },
  {
    id: 'BOOKING',
    source: 'appointments/booking.service.ts',
    entrypoints: ['confirmAppointment'],
    tables: ['appointment_occupancies'],
    http: true,
  },
  {
    id: 'CANCEL_RESCHEDULE',
    source: 'appointments/lifecycle.service.ts',
    entrypoints: ['changeOwnAppointment'],
    tables: ['appointment_occupancies'],
    http: true,
  },
  {
    id: 'OUTCOME',
    source: 'appointments/appointment-outcomes.service.ts',
    entrypoints: ['recordOutcome'],
    tables: ['appointment_occupancies'],
    http: true,
  },
  // Referred scheduling reaches the same booking implementation, not a second
  // occupancy model. Direct SQL and fixtures must exercise all table triggers.
  {
    id: 'REFERRED_BOOKING',
    source: 'referrals/referral-scheduling.service.ts',
    entrypoints: ['scheduleReferral', 'confirmAppointment'],
    tables: ['appointment_occupancies'],
    http: true,
  },
] as const satisfies readonly Writer[];

export const spec009LockOrder = [
  'eligibility_17007',
  'idempotency',
  'ordered_accounts',
  'session_rbac',
  'hra',
  'domain',
  'generations_family_shard',
] as const;

// Resource fencing precedes account/HRA work. It is not acquired while holding
// generations; neither generation triggers nor cache publication may acquire it.
export const spec009NotificationLockOrder = [
  'eligibility_17007',
  'resource_fence_17008',
  'ordered_accounts',
  'session_rbac',
  'hra',
  'domain',
  'generations_family_shard',
] as const;

export function assertSpec009WriterInventory(repositoryRoot: string) {
  const read = (relative: string) => readFileSync(path.join(repositoryRoot, relative), 'utf8');
  const schema = read('apps/api/prisma/schema.prisma');
  const covered = new Set<string>();
  for (const writer of spec009Writers) {
    const source = read(`apps/api/src/modules/${writer.source}`);
    for (const entrypoint of writer.entrypoints) {
      if (!new RegExp(`\\b${entrypoint}\\s*\\(`).test(source)) {
        throw new Error(`Writer entrypoint missing: ${writer.id}/${entrypoint}`);
      }
    }
    for (const table of writer.tables) covered.add(table);
  }
  for (const table of Object.keys(spec009WriterTables)) {
    if (!schema.includes(`@@map("${table}")`) || !covered.has(table)) {
      throw new Error(`Unmapped/uncovered generation source: ${table}`);
    }
  }
  const appointment = read('apps/api/src/modules/appointments/appointment-transaction.ts');
  const scheduling = read('apps/api/src/modules/medical-schedules/scheduling-transaction.ts');
  const resource = read('apps/api/src/modules/notifications/notification-resource-session.ts');
  const barrier = appointment.indexOf("acquireEligibilityBarrier(tx, 'SHARED')");
  const idem = appointment.indexOf('pg_advisory_xact_lock(${lock}');
  const auth = appointment.indexOf('await authorizeInTransaction', idem);
  const hra = appointment.indexOf('await lockSchedulingEstablishment', auth);
  if (!(barrier >= 0 && barrier < idem && idem < auth && auth < hra))
    throw new Error('Appointment lock order changed');
  if (!scheduling.includes('singleton_key = 1 FOR UPDATE'))
    throw new Error('HRA write lock missing');
  if (
    !(
      resource.indexOf('await acquirePgEligibilityBarrier') <
      resource.indexOf('pg_advisory_xact_lock(17008')
    )
  )
    throw new Error('Resource fence order changed');
  return {
    writers: spec009Writers.length,
    tables: covered.size,
    directSqlTables: Object.keys(spec009WriterTables),
    causalCoverage: false,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  console.log(
    JSON.stringify(assertSpec009WriterInventory(path.resolve(import.meta.dirname, '../../../..'))),
  );
}

/** Causal SQL writer cases shared by the trigger and consumer oracles. */
export const spec009OfferWriterSql: Record<Spec009WriterTable, string> = {
  specialties: "UPDATE specialties SET name=name || ' TEST'",
  consultation_rooms: 'UPDATE consultation_rooms SET updated_at=clock_timestamp()',
  hra_establishment: "UPDATE hra_establishment SET name=name || ' TEST'",
  physicians: "UPDATE physicians SET display_name=display_name || ' TEST'",
  physician_specialties: 'UPDATE physician_specialties SET is_active=NOT is_active',
  physician_availability: 'UPDATE physician_availability SET is_active=NOT is_active',
  scheduling_policy_revisions: 'UPDATE scheduling_policy_revisions SET horizon_days=horizon_days-1',
  scheduling_shift_windows: 'UPDATE scheduling_shift_windows SET max_capacity=max_capacity-1',
  scheduling_calendar_overrides: 'UPDATE scheduling_calendar_overrides SET local_date=local_date+1',
  schedules: 'UPDATE schedules SET version=version+1',
  schedule_revisions: 'UPDATE schedule_revisions SET revision=revision+10',
  schedule_revision_slots: 'UPDATE schedule_revision_slots SET ordinal=ordinal+100',
  availability_slots: `UPDATE availability_slots s SET ends_at=s.ends_at-interval '1 minute'
          WHERE NOT EXISTS (SELECT 1 FROM appointment_assignments a WHERE a.slot_id=s.id)`,
  schedule_occupancies: "UPDATE schedule_occupancies SET ends_at=ends_at-interval '1 minute'",
  schedule_exceptions: "UPDATE schedule_exceptions SET reason_code='SPEC009_UPDATED'",
  slot_suppressions: "UPDATE slot_suppressions SET reason_code='SPEC009_UPDATED'",
  appointment_occupancies: 'DELETE FROM appointment_occupancies',
};
