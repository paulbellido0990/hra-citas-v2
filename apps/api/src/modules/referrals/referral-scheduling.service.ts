import { z } from 'zod';
import { Prisma as Sql } from '../../generated/prisma/client.js';
import {
  captureNotificationSource,
  type NotificationSourceCapturePort,
  type NotificationPertinenceSql,
} from '../../shared/notifications/source-capture.port.js';
import type {
  Prisma,
  PrismaClient,
  ReferralSchedulingAttempt,
} from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import {
  computeIdempotencyRequestHash,
  deriveAdvisoryLockKey,
  parseRequiredIdempotencyKey,
} from '../../shared/http/idempotency.middleware.js';
import { hashOpaqueToken, secureCompareHexHashes } from '../../shared/security/tokens.js';
import { resolveCorrelationId } from '../../shared/observability/correlation.js';
import { authorizeInTransaction, type AccessActor } from '../access-control/transactional-authz.js';
import { appointmentPermission } from '../appointments/appointment-authz.js';
import { runAppointmentTransaction } from '../appointments/appointment-transaction.js';
import { consumeGrant } from '../appointments/assistance.service.js';
import { confirmAppointment } from '../appointments/booking.service.js';
import type { AuditRepository } from '../audit/audit.repository.js';
import { lockSchedulingEstablishment } from '../medical-schedules/scheduling-transaction.js';
import { authorizeReferralWork, lockReferral } from './referral-authorization.js';
import {
  activeReferredGrant,
  missingReferredObject,
  referableSpecialty,
  referralCondition,
} from './referral-consent.service.js';
import { referralLabel, referralUuid } from './referral-identity.js';
import { referralPermission } from './referral-permissions.js';
import type { ReportSql } from '../reports/report-transaction.js';

type Tx = Prisma.TransactionClient;
export const schedulingOperation = 'scheduleReferredAppointment';
export const referralAttemptLock = (actorId: string, keyDigest: string) =>
  deriveAdvisoryLockKey(actorId, schedulingOperation, keyDigest);
export const referredBookingInput = z.strictObject({
  expectedVersion: z.number().int().positive(),
  grantId: referralUuid,
  confirmed: z.literal(true),
});

const conflict = (code: string, message: string) => new HttpError(409, code, message);
export const evidenceError = () =>
  conflict('REFERRAL_EVIDENCE_INCONSISTENT', 'No se pudo comprobar la evidencia de programación.');
const pendingError = () =>
  conflict('REFERRAL_SCHEDULING_PENDING', 'Hay una programación pendiente de comprobación.');
const notCommittedError = () =>
  conflict('APPOINTMENT_INTENT_NOT_COMMITTED', 'El intento anterior no se consolidó.');
const existingError = () =>
  conflict('ACTIVE_REFERRED_APPOINTMENT', 'La referencia ya tiene una cita vinculada vigente.');

const receiptShape = z.object({
  attemptId: referralUuid,
  referralId: referralUuid,
  appointmentId: referralUuid,
  ticketId: referralUuid,
  status: z.literal('COMMITTED'),
  simulationLabel: z.literal(referralLabel),
});

export function attemptProjection(attempt: ReferralSchedulingAttempt) {
  return {
    attemptId: attempt.id,
    referralId: attempt.referralId,
    status: attempt.status,
    simulationLabel: referralLabel,
  };
}

/** Same domain associations/receipt invariants as inspectReferralScheduling, inside resource SQL. */
export const referredNotificationPertinenceSql: NotificationPertinenceSql = (input) => {
  if (!input.referralId) return Sql.sql`true`;
  if (!input.schedulingAttemptId) return Sql.sql`false`;
  return Sql.sql`EXISTS(
    SELECT 1 FROM referral_scheduling_attempts attempt
    JOIN appointments p ON p.id=attempt.appointment_id AND p.referral_id=attempt.referral_id
    JOIN referrals ref ON ref.id=attempt.referral_id AND ref.patient_id=p.patient_id
    JOIN appointment_assistance_grants g ON g.id=attempt.grant_id AND g.referral_id=ref.id
    JOIN appointment_assignments original ON original.appointment_id=p.id AND original.ordinal=1
    JOIN appointment_tickets ticket ON ticket.assignment_id=original.id
    JOIN appointment_receipts receipt ON receipt.actor_account_id=attempt.actor_account_id AND receipt.operation='scheduleReferredAppointment' AND receipt.key_digest=attempt.key_digest
    WHERE attempt.id=${input.schedulingAttemptId}::uuid AND attempt.status='COMMITTED'
      AND ref.id=${input.referralId}::uuid AND p.id=${input.appointmentId}::uuid AND p.modality='REFERRED'
      AND original.slot_id=g.target_slot_id AND g.employee_account_id=attempt.actor_account_id
      AND g.referral_version=attempt.requested_version AND g.patient_id=p.patient_id
      AND g.result_appointment_id=p.id AND g.consumed_at IS NOT NULL
      AND receipt.result_status=201 AND receipt.intent_digest=attempt.intent_digest
      AND receipt.result_projection->>'status'='COMMITTED'
      AND receipt.result_projection->>'attemptId'=attempt.id::text
      AND receipt.result_projection->>'referralId'=ref.id::text
      AND receipt.result_projection->>'appointmentId'=p.id::text
      AND receipt.result_projection->>'ticketId'=ticket.id::text
      AND receipt.result_projection->>'simulationLabel'=${referralLabel}
      AND NOT EXISTS(SELECT 1 FROM appointments newer WHERE newer.referral_id=ref.id AND newer.id<>p.id AND newer.state<>'CANCELLED' AND newer.created_at>=p.created_at)
  )`;
};

export async function inspectReferralScheduling(tx: Tx, referralId: string) {
  const [attempts, appointments] = await Promise.all([
    tx.referralSchedulingAttempt.findMany({ where: { referralId }, include: { grant: true } }),
    tx.appointment.findMany({
      where: { referralId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: { assignments: { orderBy: { ordinal: 'desc' }, include: { ticket: true } } },
    }),
  ]);
  const receipts = new Map<string, SchedulingReceipt>();
  for (const attempt of attempts) {
    const receipt = await tx.appointmentReceipt.findUnique({
      where: {
        actorAccountId_operation_keyDigest: {
          actorAccountId: attempt.actorAccountId,
          operation: schedulingOperation,
          keyDigest: attempt.keyDigest,
        },
      },
    });
    if (receipt) receipts.set(attempt.id, receipt);
  }
  return evaluateReferralScheduling(referralId, attempts, appointments, receipts);
}

type SchedulingReceipt = { resultStatus: number; resultProjection: unknown; intentDigest: string };
type SchedulingAttempt = Pick<
  ReferralSchedulingAttempt,
  | 'id'
  | 'referralId'
  | 'status'
  | 'appointmentId'
  | 'actorAccountId'
  | 'grantId'
  | 'requestedVersion'
  | 'intentDigest'
> & {
  grant: {
    resultAppointmentId: string | null;
    employeeAccountId: string;
    referralVersion: number | null;
    patientId: string;
    targetSlotId: string | null;
    consumedAt: Date | string | null;
  };
};
type SchedulingAppointment = {
  id: string;
  referralId: string | null;
  state: string;
  modality: string;
  patientId: string;
  assignments: Array<{ ordinal: number; slotId: string; ticket: { id: string } | null }>;
};

function evaluateReferralScheduling<A extends SchedulingAttempt, P extends SchedulingAppointment>(
  referralId: string,
  attempts: A[],
  appointments: P[],
  receipts: Map<string, SchedulingReceipt>,
) {
  const byAppointment = new Map(appointments.map((record) => [record.id, record]));
  const committedByGrant = new Set(
    attempts
      .filter((entry) => entry.status === 'COMMITTED')
      .map((entry) => entry.grantId + '/' + entry.appointmentId),
  );
  const reconciledAppointments = new Set<string>();
  const projections = new Map<string, z.infer<typeof receiptShape>>();
  let inconsistent = false;
  for (const attempt of attempts) {
    const receipt = receipts.get(attempt.id);
    if (attempt.status !== 'COMMITTED') {
      inconsistent ||= Boolean(
        receipt ||
        attempt.appointmentId ||
        (attempt.grant.resultAppointmentId &&
          !committedByGrant.has(attempt.grantId + '/' + attempt.grant.resultAppointmentId)),
      );
      continue;
    }
    const record = attempt.appointmentId ? byAppointment.get(attempt.appointmentId) : undefined;
    const original = record?.assignments.at(-1);
    const parsed = receiptShape.safeParse(receipt?.resultProjection);
    if (
      !record ||
      record.modality !== 'REFERRED' ||
      !original?.ticket ||
      original.ordinal !== 1 ||
      original.slotId !== attempt.grant.targetSlotId ||
      attempt.grant.employeeAccountId !== attempt.actorAccountId ||
      attempt.grant.referralVersion !== attempt.requestedVersion ||
      attempt.grant.patientId !== record.patientId ||
      attempt.grant.resultAppointmentId !== record.id ||
      !attempt.grant.consumedAt ||
      receipt?.resultStatus !== 201 ||
      !secureCompareHexHashes(receipt.intentDigest, attempt.intentDigest) ||
      !parsed.success ||
      parsed.data.attemptId !== attempt.id ||
      parsed.data.referralId !== referralId ||
      parsed.data.appointmentId !== record.id ||
      parsed.data.ticketId !== original.ticket.id
    ) {
      inconsistent = true;
    } else {
      projections.set(attempt.id, parsed.data);
      reconciledAppointments.add(record.id);
    }
  }
  inconsistent ||= appointments.some((entry) => !reconciledAppointments.has(entry.id));
  return {
    inconsistent,
    projections,
    appointments,
    pending: attempts.find(({ status }) => status === 'PENDING'),
  };
}

type Booking = {
  sourceCapture?: NotificationSourceCapturePort;
  prisma: PrismaClient;
  audit: AuditRepository;
  actor: AccessActor;
  referralId: string;
  input: z.infer<typeof referredBookingInput>;
  key: string | undefined;
  clock?: () => Date;
  afterAdmission?: (attemptId: string) => Promise<void>;
};

async function bookingTarget(tx: Tx, input: Booking['input'], actorId: string, referralId: string) {
  const grant = await tx.assistanceGrant.findFirst({
    where: { id: input.grantId, employeeAccountId: actorId, referralId },
    select: { holderAccountId: true },
  });
  if (!grant) throw missingReferredObject();
  return grant.holderAccountId;
}

export async function scheduleReferral(options: Booking) {
  const { prisma, audit, actor, referralId, input } = options;
  const { accountId } = actor.session;
  const key = parseRequiredIdempotencyKey(options.key);
  const intent = { referralId, ...input };
  const selector = { actorAccountId: accountId, keyDigest: hashOpaqueToken(key) };
  const lock = referralAttemptLock(accountId, selector.keyDigest);
  const digest = computeIdempotencyRequestHash({ operation: schedulingOperation, body: intent });
  const targetAccount = (tx: Tx) => bookingTarget(tx, input, accountId, referralId);
  const clock = options.clock ?? (() => new Date());
  const admission = await prisma
    .$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${lock}::bigint)`;
        const targetId = await targetAccount(tx);
        const authorize = () =>
          authorizeInTransaction(tx, actor, appointmentPermission.bookAssisted, clock, {
            requireMfa: true,
            targetId,
          });
        await authorize();
        const establishmentId = await lockSchedulingEstablishment(tx);
        await authorizeReferralWork(tx, actor, referralPermission.schedule, clock, establishmentId);
        const referral = await lockReferral(tx, referralId, establishmentId);
        await authorize();
        const now = clock();
        const history = await inspectReferralScheduling(tx, referralId);
        if (history.inconsistent) throw evidenceError();
        const prior = await tx.referralSchedulingAttempt.findUnique({
          where: { actorAccountId_keyDigest: selector },
        });
        if (prior) {
          if (!secureCompareHexHashes(prior.intentDigest, digest))
            throw conflict('IDEMPOTENCY_CONFLICT', 'La clave se utilizó con otra solicitud.');
          await activeReferredGrant(
            tx,
            input.grantId,
            referralId,
            accountId,
            now,
            prior.status === 'COMMITTED',
          );
          if (prior.status === 'NOT_COMMITTED') throw notCommittedError();
          return { attempt: prior, projection: history.projections.get(prior.id), opened: false };
        }
        if (history.pending) throw pendingError();
        if (history.appointments.some(({ state }) => state !== 'CANCELLED')) throw existingError();
        await referableSpecialty(tx, referral, input.expectedVersion);
        const grant = await activeReferredGrant(tx, input.grantId, referralId, accountId, now);
        if (grant.referralVersion !== input.expectedVersion) throw referralCondition();
        const attempt = await tx.referralSchedulingAttempt.create({
          data: {
            ...selector,
            referralId,
            grantId: grant.id,
            requestedVersion: input.expectedVersion,
            intentDigest: digest,
            openedAt: now,
          },
        });
        return { attempt, projection: undefined, opened: true };
      },
      { maxWait: 15_000, timeout: 20_000 },
    )
    .catch(async (error: unknown) => {
      const status = error instanceof HttpError ? error.statusCode : 500;
      await audit.recordNonSuccessIndependent({
        action: status === 401 || status === 403 ? 'AUTHORIZATION_DENIED' : 'REFERRAL_SCHEDULED',
        targetResource: 'referral',
        targetId: referralId,
        actorAccountId: accountId,
        ipAddress: actor.ipAddress,
        correlationId: resolveCorrelationId(),
        outcome: status >= 500 ? 'FAILED' : 'DENIED',
        reasonCode: error instanceof HttpError ? error.code : 'REFERRAL_ADMISSION_FAILED',
        metadata: { scope: 'referrals' },
      });
      if (error instanceof HttpError && status !== 503) throw error;
      throw new HttpError(
        503,
        'REFERRAL_RESULT_UNCERTAIN',
        'No se pudo comprobar el resultado. Reintenta con la misma clave.',
      );
    });
  if (admission.projection) return { status: 201, body: admission.projection, replayed: true };
  if (!admission.opened)
    return { status: 202, body: attemptProjection(admission.attempt), replayed: true };

  try {
    await options.afterAdmission?.(admission.attempt.id);
    return await runAppointmentTransaction({
      prisma,
      audit,
      actor,
      permission: appointmentPermission.bookAssisted,
      requireMfa: true,
      operation: schedulingOperation,
      action: 'REFERRAL_SCHEDULED',
      suppliedKey: key,
      intent,
      clock: options.clock,
      sourceCapture: options.sourceCapture,
      afterReceipt: async (ctx, result) => {
        const event = await ctx.tx.appointmentEvent.findFirstOrThrow({
          where: { appointmentId: result.targetId, kind: 'CONFIRMED' },
          select: { id: true },
        });
        await captureNotificationSource(ctx, options.sourceCapture, event.id);
      },
      advisoryLockKey: lock,
      resolveTargetAccount: targetAccount,
      authorizeObject: async ({ tx, now, establishmentId }) => {
        await authorizeReferralWork(
          tx,
          actor,
          referralPermission.schedule,
          () => now,
          establishmentId,
        );
        const referral = await lockReferral(tx, referralId, establishmentId);
        const attempt = await tx.referralSchedulingAttempt.findUniqueOrThrow({
          where: { id: admission.attempt.id },
        });
        if (attempt.status !== 'PENDING') throw notCommittedError();
        const history = await inspectReferralScheduling(tx, referralId);
        if (history.inconsistent) throw evidenceError();
        if (history.appointments.some(({ state }) => state !== 'CANCELLED')) throw existingError();
        const specialtyId = await referableSpecialty(tx, referral, input.expectedVersion);
        const grant = await activeReferredGrant(tx, input.grantId, referralId, accountId, now);
        if (grant.referralVersion !== input.expectedVersion) throw referralCondition();
        return { referral, attempt, specialtyId, grant };
      },
      mutate: async (ctx, { referral, attempt, specialtyId, grant }) => {
        const result = await confirmAppointment(ctx, {
          patientId: referral.patientId,
          actorAccountId: accountId,
          slotId: grant.targetSlotId,
          modality: 'REFERRED',
          channel: 'ASSISTED',
          referral: { id: referralId, specialtyId },
        });
        await consumeGrant(ctx, grant, result.appointmentId);
        const record = await ctx.tx.referral.update({
          where: { id: referralId },
          data: { version: { increment: 1 } },
        });
        await ctx.tx.referralEvent.create({
          data: {
            referralId,
            sequence: record.version,
            revisionId: record.currentRevisionId,
            actorAccountId: accountId,
            fromState: 'ACCEPTED',
            toState: 'ACCEPTED',
            action: 'SCHEDULE',
            occurredAt: ctx.now,
            correlationId: (
              await ctx.tx.appointmentEvent.findFirstOrThrow({
                where: { appointmentId: result.appointmentId, kind: 'CONFIRMED' },
                select: { correlationId: true },
              })
            ).correlationId,
          },
        });
        await ctx.tx.referralSchedulingAttempt.update({
          where: { id: attempt.id },
          data: {
            status: 'COMMITTED',
            resolvedAt: ctx.now,
            appointmentId: result.appointmentId,
          },
        });
        const body = {
          ...attemptProjection(attempt),
          status: 'COMMITTED',
          appointmentId: result.appointmentId,
          ticketId: result.ticketId,
        };
        return { status: 201, body, targetId: result.appointmentId };
      },
    });
  } catch (error) {
    if (!(error instanceof HttpError)) {
      throw new HttpError(
        503,
        'REFERRAL_RESULT_UNCERTAIN',
        'No se pudo comprobar el resultado. Reintenta con la misma clave.',
      );
    }
    if (error.statusCode < 500 && error.code !== 'REFERRAL_EVIDENCE_INCONSISTENT') {
      await prisma.$transaction(
        async (tx) => {
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(${lock}::bigint)`;
          const establishmentId = await lockSchedulingEstablishment(tx);
          await lockReferral(tx, referralId, establishmentId);
          const history = await inspectReferralScheduling(tx, referralId);
          if (history.inconsistent) throw evidenceError();
          await tx.referralSchedulingAttempt.updateMany({
            where: { id: admission.attempt.id, status: 'PENDING' },
            data: { status: 'NOT_COMMITTED', resolvedAt: clock() },
          });
        },
        { maxWait: 15_000, timeout: 20_000 },
      );
    }
    throw error;
  }
}

export async function findReferralAttempt(tx: Tx, referralId: string, attemptId: string) {
  const attempt = await tx.referralSchedulingAttempt.findFirst({
    where: { id: attemptId, referralId },
  });
  if (!attempt) throw missingReferredObject();
  return attempt;
}

export async function readAttempt(tx: Tx, referralId: string, attemptId: string) {
  const attempt = await findReferralAttempt(tx, referralId, attemptId);
  if ((await inspectReferralScheduling(tx, referralId)).inconsistent) throw evidenceError();
  return attemptProjection(attempt);
}

export async function reconcileAttempt(tx: Tx, referralId: string, attemptId: string, now: Date) {
  const attempt = await findReferralAttempt(tx, referralId, attemptId);
  if ((await inspectReferralScheduling(tx, referralId)).inconsistent) throw evidenceError();
  const resolved =
    attempt.status === 'PENDING'
      ? await tx.referralSchedulingAttempt.update({
          where: { id: attemptId },
          data: { status: 'NOT_COMMITTED', resolvedAt: now },
        })
      : attempt;
  return { status: 200 as const, body: attemptProjection(resolved), targetId: referralId };
}

export async function loadReportSchedulingFacts(
  sql: ReportSql,
  ids: readonly string[],
  budget: number,
) {
  const attempts = await sql.query<SchedulingAttempt & { receipt: SchedulingReceipt | null }>(
    `SELECT a.id,a.referral_id AS "referralId",a.status,a.appointment_id AS "appointmentId",
       a.actor_account_id AS "actorAccountId",a.grant_id AS "grantId",a.requested_version AS "requestedVersion",
       a.intent_digest AS "intentDigest", jsonb_build_object(
         'resultAppointmentId',g.result_appointment_id,'employeeAccountId',g.employee_account_id,
         'referralVersion',g.referral_version,'patientId',g.patient_id,'targetSlotId',g.target_slot_id,
         'consumedAt',g.consumed_at) AS grant,
       CASE WHEN r.actor_account_id IS NULL THEN NULL ELSE jsonb_build_object('resultStatus',r.result_status,
         'resultProjection',r.result_projection,'intentDigest',r.intent_digest) END AS receipt
     FROM referral_scheduling_attempts a
     JOIN appointment_assistance_grants g ON g.id=a.grant_id
     LEFT JOIN appointment_receipts r ON r.actor_account_id=a.actor_account_id
       AND r.key_digest=a.key_digest AND r.operation=$2
     WHERE a.referral_id=ANY($1::uuid[]) LIMIT $3`,
    [ids, schedulingOperation, budget + 1],
  );
  if (attempts.rows.length > budget) throw reportSchedulingLimit();
  const appointments = await sql.query<Omit<SchedulingAppointment, 'assignments'>>(
    `SELECT a.id,a.referral_id AS "referralId",a.state,a.modality,a.patient_id AS "patientId"
      FROM appointments a WHERE a.referral_id=ANY($1::uuid[]) ORDER BY a.created_at DESC,a.id DESC LIMIT $2`,
    [ids, budget - attempts.rows.length + 1],
  );
  if (attempts.rows.length + appointments.rows.length > budget) throw reportSchedulingLimit();
  const assignments = await sql.query<
    SchedulingAppointment['assignments'][number] & { appointmentId: string }
  >(
    `SELECT x.appointment_id AS "appointmentId",x.ordinal,x.slot_id AS "slotId",
       CASE WHEN t.id IS NULL THEN NULL ELSE jsonb_build_object('id',t.id) END AS ticket
      FROM appointment_assignments x LEFT JOIN appointment_tickets t ON t.assignment_id=x.id
      WHERE x.appointment_id=ANY($1::uuid[]) ORDER BY x.appointment_id,x.ordinal DESC LIMIT $2`,
    [
      appointments.rows.map(({ id }) => id),
      budget - attempts.rows.length - appointments.rows.length + 1,
    ],
  );
  const factCount = attempts.rows.length + appointments.rows.length + assignments.rows.length;
  if (factCount > budget) throw reportSchedulingLimit();
  const byAssignmentOwner = groupRows(assignments.rows, (row) => row.appointmentId);
  const byAppointmentReferral = groupRows(appointments.rows, (row) => row.referralId);
  const byAttemptReferral = groupRows(attempts.rows, (row) => row.referralId);
  const receipts = new Map(
    attempts.rows.flatMap(({ id, receipt }) => (receipt ? [[id, receipt] as const] : [])),
  );
  const histories = new Map(
    ids.map((id) => {
      const relevantAttempts = byAttemptReferral.get(id) ?? [];
      const relevantAppointments = (byAppointmentReferral.get(id) ?? []).map((row) => ({
        ...row,
        assignments: byAssignmentOwner.get(row.id) ?? [],
      }));
      return [
        id,
        {
          ...evaluateReferralScheduling(id, relevantAttempts, relevantAppointments, receipts),
          attempts: relevantAttempts,
        },
      ];
    }),
  );
  return { histories, factCount };
}

function reportSchedulingLimit() {
  return new HttpError(422, 'REPORT_LIMIT_EXCEEDED', 'Reduce el periodo o los filtros.');
}

function groupRows<Row>(rows: Row[], key: (row: Row) => string | null) {
  const groups = new Map<string, Row[]>();
  for (const row of rows) {
    const value = key(row);
    if (value === null) continue;
    const items = groups.get(value);
    if (items) items.push(row);
    else groups.set(value, [row]);
  }
  return groups;
}
