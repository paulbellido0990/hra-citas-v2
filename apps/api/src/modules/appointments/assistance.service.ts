import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { Prisma } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import { hasHraPermission } from '../access-control/rbac-policy.js';
import type { AppointmentTransactionContext } from './appointment-transaction.js';
import { appointmentPermission as p } from './appointment-authz.js';
import { isSlotAttendable, loadBookableSlot } from './appointment-eligibility.js';
import { missingAppointment } from './booking.service.js';
import { requireExpiryReconciliation } from './appointment-impact-sweep.js';
import { assertDemoEligibility } from './demo-eligibility.js';
import { checkAppointmentVersion, ownedAppointment } from './lifecycle.service.js';

const uuid = z.uuid().transform((value) => value.toLowerCase());
const common = {
  employeeAccountId: uuid,
  targetSlotId: uuid,
  modality: z.enum(['SIS', 'PARTICULAR']),
  confirmed: z.literal(true),
};
const origin = {
  appointmentId: uuid,
  sourceAssignmentId: uuid,
  expectedVersion: z.number().int().min(1).max(2_147_483_647),
};
export const grantInput = z
  .discriminatedUnion('purpose', [
    z.strictObject({
      ...common,
      purpose: z.literal('BOOK'),
      acceptsDemoTerms: z.literal(true).optional(),
    }),
    z.strictObject({
      ...common,
      ...origin,
      modality: z.enum(['SIS', 'PARTICULAR', 'REFERRED']),
      purpose: z.literal('IMPACT_RESCHEDULE'),
      impactId: uuid,
    }),
    z.strictObject({
      ...common,
      ...origin,
      modality: z.enum(['SIS', 'PARTICULAR', 'REFERRED']),
      purpose: z.literal('IMPACT_RESOLVE'),
      impactIds: z
        .array(uuid)
        .min(1)
        .refine((ids) => new Set(ids).size === ids.length)
        .transform((ids) => ids.sort()),
    }),
  ])
  .refine(
    (input) =>
      input.purpose !== 'BOOK' ||
      input.modality !== 'PARTICULAR' ||
      input.acceptsDemoTerms === true,
  );

type Purpose = z.infer<typeof grantInput>['purpose'];
export const grantPermissions = {
  BOOK: p.bookAssisted,
  IMPACT_RESCHEDULE: p.rescheduleImpacted,
  IMPACT_RESOLVE: p.resolveImpact,
} as const;

type Grant = {
  id: string;
  holderAccountId: string;
  employeeAccountId: string;
  patientId: string;
  purpose: Purpose;
  appointmentId: string | null;
  impactId: string | null;
  sourceAssignmentId: string | null;
  expectedVersion: number | null;
  targetSlotId: string;
  modality: 'SIS' | 'PARTICULAR' | 'REFERRED';
  expiresAt: Date;
  revokedAt: Date | null;
  consumedAt: Date | null;
};

export async function grantById(
  tx: Prisma.TransactionClient,
  id: string,
  employeeAccountId?: string,
) {
  const [grant] = await tx.$queryRaw<Grant[]>`
    SELECT id, holder_account_id AS "holderAccountId", employee_account_id AS "employeeAccountId",
      patient_id AS "patientId", purpose, appointment_id AS "appointmentId",
      source_assignment_id AS "sourceAssignmentId", expected_version AS "expectedVersion",
      impact_id AS "impactId", target_slot_id AS "targetSlotId", modality, expires_at AS "expiresAt",
      revoked_at AS "revokedAt", consumed_at AS "consumedAt"
    FROM appointment_assistance_grants WHERE id = ${id}::uuid
      ${employeeAccountId ? Prisma.sql`AND employee_account_id = ${employeeAccountId}::uuid` : Prisma.empty}
  `;
  if (!grant) throw missingAppointment();
  return grant;
}

export async function activeGrant(
  tx: Prisma.TransactionClient,
  id: string,
  employeeAccountId: string,
  now: Date,
  purpose: Purpose,
) {
  const grant = await grantById(tx, id, employeeAccountId);
  if (grant.purpose !== purpose || grant.revokedAt || (!grant.consumedAt && now >= grant.expiresAt))
    throw missingAppointment();
  const link = await tx.accountHospitalLink.findUnique({
    where: { accountId: grant.holderAccountId },
    select: {
      account: { select: { status: true, contactVerifiedAt: true } },
      hospitalRecord: { select: { id: true, isSynthetic: true } },
    },
  });
  if (
    link?.account.status !== 'ACTIVE' ||
    !link.account.contactVerifiedAt ||
    link.hospitalRecord.id !== grant.patientId ||
    !link.hospitalRecord.isSynthetic
  ) {
    throw missingAppointment();
  }
  return grant;
}

export async function consumeGrant(
  { tx, now }: AppointmentTransactionContext,
  grant: Pick<Grant, 'id'>,
  appointmentId: string,
) {
  const changed = await tx.$executeRaw`
    UPDATE appointment_assistance_grants SET consumed_at=${now}, result_appointment_id=${appointmentId}::uuid
    WHERE id=${grant.id}::uuid AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at>${now}
  `;
  if (changed !== 1) throw missingAppointment();
}

export async function revokeGrant(
  { tx, now }: Pick<AppointmentTransactionContext, 'tx' | 'now'>,
  grant: Pick<Grant, 'id'>,
) {
  const changed = await tx.$executeRaw`
    UPDATE appointment_assistance_grants SET revoked_at=${now}
    WHERE id=${grant.id}::uuid AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at>${now}
  `;
  if (changed !== 1) throw missingAppointment();
}

export async function createGrant(
  { tx, now }: AppointmentTransactionContext,
  holderAccountId: string,
  patientId: string,
  input: z.infer<typeof grantInput>,
) {
  const employee = await tx.digitalAccount.findUnique({
    where: { id: input.employeeAccountId },
    select: {
      status: true,
      contactVerifiedAt: true,
      mfaStatus: true,
      accountRoles: {
        select: {
          role: { select: { code: true, rolePermissions: { select: { permission: true } } } },
        },
      },
    },
  });
  const permissions =
    employee?.accountRoles
      .filter(({ role }) => role.code === 'ADMISION_HRA')
      .flatMap(({ role }) => role.rolePermissions.map(({ permission }) => permission)) ?? [];
  const permission = grantPermissions[input.purpose];
  if (
    input.employeeAccountId === holderAccountId ||
    employee?.status !== 'ACTIVE' ||
    !employee.contactVerifiedAt ||
    employee.mfaStatus !== 'ENABLED' ||
    !hasHraPermission(permissions, permission.resource, permission.action)
  )
    throw missingAppointment();

  if (input.purpose === 'BOOK') {
    await assertDemoEligibility(tx, patientId, input.modality, now);
    await loadBookableSlot(tx, input.targetSlotId, now);
  } else {
    const a = await ownedAppointment(tx, patientId, input.appointmentId);
    checkAppointmentVersion(a, input.expectedVersion);
    if (
      a.current.id !== input.sourceAssignmentId ||
      now >= a.current.startsAt ||
      a.modality !== input.modality
    ) {
      throw missingAppointment();
    }
    if (input.purpose === 'IMPACT_RESOLVE') {
      if (a.current.slotId !== input.targetSlotId) throw missingAppointment();
      await assertImpactSet(tx, a.id, a.current.id, input.impactIds);
    } else {
      const [matched] = await tx.$queryRaw<unknown[]>`
        SELECT id FROM appointment_impacts WHERE id=${input.impactId}::uuid
          AND appointment_id=${a.id}::uuid AND assignment_id=${a.current.id}::uuid AND resolved_at IS NULL
      `;
      if (!matched) throw missingAppointment();
      await loadBookableSlot(tx, input.targetSlotId, now);
    }
  }
  const id = randomUUID();
  const expiresAt = new Date(now.getTime() + 15 * 60_000);
  await tx.$executeRaw`
    INSERT INTO appointment_assistance_grants (
      id,patient_id,holder_account_id,employee_account_id,purpose,appointment_id,
      source_assignment_id,expected_version,target_slot_id,modality,confirmed_at,expires_at,
      impact_id,demo_terms_accepted
    ) VALUES (
      ${id}::uuid,${patientId}::uuid,${holderAccountId}::uuid,${input.employeeAccountId}::uuid,
      ${input.purpose}::"AssistancePurpose",${input.purpose === 'BOOK' ? null : input.appointmentId}::uuid,
      ${input.purpose === 'BOOK' ? null : input.sourceAssignmentId}::uuid,
      ${input.purpose === 'BOOK' ? null : input.expectedVersion},
      ${input.targetSlotId}::uuid,${input.modality}::"AppointmentModality",${now},${expiresAt},
      ${input.purpose === 'IMPACT_RESCHEDULE' ? input.impactId : null}::uuid,
      ${input.purpose === 'BOOK' && input.modality === 'PARTICULAR' ? true : null}
    )
  `;
  if (input.purpose === 'IMPACT_RESOLVE') {
    await tx.$executeRaw`INSERT INTO appointment_grant_impacts (grant_id, impact_id)
      VALUES ${Prisma.join(input.impactIds.map((impactId) => Prisma.sql`(${id}::uuid, ${impactId}::uuid)`))}`;
  }
  return {
    id,
    purpose: input.purpose,
    targetSlotId: input.targetSlotId,
    appointmentId: input.purpose === 'BOOK' ? null : input.appointmentId,
    confirmedAt: now.toISOString(),
    expiresAt: expiresAt.toISOString(),
  };
}

export async function assignedGrantContext(
  tx: Prisma.TransactionClient,
  id: string,
  employee: string,
  now: Date,
  purpose: Purpose,
) {
  const g = await activeGrant(tx, id, employee, now, purpose);
  if (g.consumedAt || (purpose === 'BOOK' && g.modality === 'REFERRED')) throw missingAppointment();
  const s = await tx.availabilitySlot.findUniqueOrThrow({
    where: { id: g.targetSlotId },
    include: { specialty: true },
  });
  let eligibility: 'ELIGIBLE' | 'UNAVAILABLE' = 'ELIGIBLE';
  try {
    if (purpose === 'BOOK') await assertDemoEligibility(tx, g.patientId, g.modality, now);
    if (purpose === 'IMPACT_RESOLVE') {
      if (!(await isSlotAttendable(tx, g.targetSlotId, now))) eligibility = 'UNAVAILABLE';
    } else await loadBookableSlot(tx, g.targetSlotId, now);
  } catch (error) {
    if (!(error instanceof HttpError) || ![403, 409].includes(error.statusCode)) throw error;
    eligibility = 'UNAVAILABLE';
  }
  return {
    id,
    purpose,
    ...(purpose === 'IMPACT_RESCHEDULE' ? { impactId: g.impactId } : {}),
    targetSlotId: g.targetSlotId,
    appointmentId: g.appointmentId,
    expectedVersion: g.expectedVersion,
    modality: g.modality,
    expiresAt: g.expiresAt,
    startsAt: s.startsAt,
    endsAt: s.endsAt,
    specialty: s.specialty.name,
    eligibility,
  };
}

export async function assertImpactSet(
  tx: Prisma.TransactionClient,
  appointmentId: string,
  assignmentId: string,
  expected: string[],
) {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM appointment_impacts WHERE appointment_id=${appointmentId}::uuid
      AND assignment_id=${assignmentId}::uuid AND resolved_at IS NULL ORDER BY id FOR UPDATE
  `;
  if (
    !expected.length ||
    rows.length !== expected.length ||
    rows.some((row, index) => row.id !== expected[index])
  ) {
    throw new HttpError(
      409,
      'IMPACT_SET_CHANGED',
      'Las afectaciones cambiaron. Solicite una nueva conformidad.',
    );
  }
}

export async function resolveOriginalImpact(
  context: AppointmentTransactionContext,
  grant: Grant,
  appointmentId: string,
  expectedVersion: number,
  reasonCode: string,
  correlationId: string,
) {
  const { tx, now } = context;
  const a = await ownedAppointment(tx, grant.patientId, appointmentId);
  checkAppointmentVersion(a, expectedVersion);
  if (
    grant.consumedAt ||
    grant.appointmentId !== a.id ||
    grant.expectedVersion !== a.version ||
    grant.sourceAssignmentId !== a.current.id ||
    grant.targetSlotId !== a.current.slotId ||
    grant.modality !== a.modality ||
    now >= a.current.startsAt
  )
    throw missingAppointment();
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT impact_id AS id FROM appointment_grant_impacts WHERE grant_id=${grant.id}::uuid ORDER BY impact_id
  `;
  await assertImpactSet(
    tx,
    a.id,
    a.current.id,
    rows.map((row) => row.id),
  );
  await requireExpiryReconciliation(tx, a.current.recordedAt, a.current.startsAt, now);
  if (!(await isSlotAttendable(tx, a.current.slotId, now))) {
    throw new HttpError(
      409,
      'APPOINTMENT_NOT_ATTENDABLE',
      'El cupo original aún tiene una causa activa.',
    );
  }
  await tx.$executeRaw`UPDATE appointment_impacts SET resolved_at=${now}
    WHERE appointment_id=${a.id}::uuid AND assignment_id=${a.current.id}::uuid AND resolved_at IS NULL`;
  await tx.$executeRaw`INSERT INTO appointment_events
    (id,appointment_id,kind,from_assignment_id,actor_account_id,reason_code,correlation_id,recorded_at)
    VALUES (${randomUUID()}::uuid,${a.id}::uuid,'IMPACT_RESOLVED',${a.current.id}::uuid,
      ${grant.employeeAccountId}::uuid,${reasonCode}::"AppointmentReason",${correlationId}::uuid,${now})`;
  await tx.appointment.update({ where: { id: a.id }, data: { version: a.version + 1 } });
  await consumeGrant(context, grant, a.id);
  return {
    appointmentId: a.id,
    assignmentId: a.current.id,
    ticketId: a.ticketId,
    version: a.version + 1,
    outcome: 'IMPACT_RESOLVED',
  } as const;
}
