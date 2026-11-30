import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { AssistanceGrant, Prisma, Referral } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import { appointmentPermission } from '../appointments/appointment-authz.js';
import { loadBookableSlot } from '../appointments/appointment-eligibility.js';
import { authorizeInTransaction, type AccessActor } from '../access-control/transactional-authz.js';
import {
  invalidReferralCursor,
  makeReferralCursor,
  parseReferralCursor,
} from './referral-intake.service.js';
import { referralLabel, referralUuid } from './referral-identity.js';
import { referralPermission } from './referral-permissions.js';

type Tx = Prisma.TransactionClient;
export const referredConsentInput = z.strictObject({
  expectedVersion: z.number().int().positive(),
  recipientOption: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  targetSlotId: referralUuid,
  confirmed: z.literal(true),
});

export const missingReferredObject = () =>
  new HttpError(404, 'NOT_FOUND', 'El trámite no está disponible.');
export const referralCondition = () =>
  new HttpError(
    409,
    'REFERRAL_ELIGIBILITY_FAILED',
    'La referencia no reúne las condiciones de programación.',
  );

export async function referableSpecialty(tx: Tx, referral: Referral, version?: number) {
  if (referral.state !== 'ACCEPTED') throw referralCondition();
  if (version !== undefined && referral.version !== version) {
    throw new HttpError(
      409,
      'VERSION_CONFLICT',
      'La referencia cambió. Consulta su versión actual.',
    );
  }
  const revision = await tx.referralRevision.findUniqueOrThrow({
    where: { id: referral.currentRevisionId },
    select: {
      requestedSpecialty: {
        select: { id: true, isActive: true, isSynthetic: true, establishmentId: true },
      },
    },
  });
  const specialty = revision.requestedSpecialty;
  if (
    !specialty.isActive ||
    !specialty.isSynthetic ||
    specialty.establishmentId !== referral.establishmentId
  ) {
    throw referralCondition();
  }
  return specialty.id;
}

function candidateFilter(
  establishmentId: string,
  actorId: string,
): Prisma.DigitalAccountWhereInput {
  return {
    id: { not: actorId },
    status: 'ACTIVE',
    contactVerifiedAt: { not: null },
    mfaStatus: 'ENABLED',
    referralScopes: { some: { establishmentId, action: 'schedule', revokedAt: null } },
    accountRoles: {
      some: {
        role: {
          code: 'ADMISION_HRA',
          AND: [
            {
              rolePermissions: {
                some: { permission: { resource: 'referral', action: 'schedule' } },
              },
            },
            {
              rolePermissions: {
                some: { permission: { resource: 'appointment', action: 'book_assisted' } },
              },
            },
          ],
        },
      },
    },
  };
}

export function recipientOption(key: string, holder: string, referral: Referral, employee: string) {
  return createHmac('sha256', key)
    .update(
      JSON.stringify(['referred-recipient-v1', holder, referral.id, referral.version, employee]),
    )
    .digest('base64url');
}

async function candidates(tx: Tx, referral: Referral, holder: string) {
  return tx.digitalAccount.findMany({
    where: candidateFilter(referral.establishmentId, holder),
    orderBy: { id: 'asc' },
    select: { id: true },
  });
}

export async function resolveRecipient(
  tx: Tx,
  key: string,
  holder: string,
  referral: Referral,
  option: string,
) {
  const token = Buffer.from(option);
  const match = (await candidates(tx, referral, holder)).find(({ id }) =>
    timingSafeEqual(token, Buffer.from(recipientOption(key, holder, referral, id))),
  );
  if (!match) throw missingReferredObject();
  return match.id;
}

export async function ownSchedulingOptions(
  tx: Tx,
  referral: Referral,
  holder: string,
  key: string,
  page: { expectedVersion: number; cursor?: string; limit: number },
) {
  const specialtyId = await referableSpecialty(tx, referral, page.expectedVersion);
  const binding = ['referral-recipients', holder, referral.id, referral.version];
  const previous = page.cursor ? parseReferralCursor(page.cursor, binding, key) : undefined;
  if (previous !== undefined && typeof previous !== 'number') throw invalidReferralCursor();
  const workers = await candidates(tx, referral, holder);
  const offset = previous ?? 0;
  const window = workers.slice(offset, offset + page.limit);
  return {
    referenceVersion: referral.version,
    requestedSpecialtyId: specialtyId,
    items: window.map(({ id }, index) => ({
      recipientOption: recipientOption(key, holder, referral, id),
      alias: 'Admisión de prueba ' + (offset + index + 1),
    })),
    nextCursor:
      offset + window.length < workers.length
        ? makeReferralCursor(offset + window.length, binding, key)
        : null,
    simulationLabel: referralLabel,
  };
}

export async function issueReferredConsent(
  tx: Tx,
  now: Date,
  referral: Referral,
  holder: string,
  worker: string,
  input: z.infer<typeof referredConsentInput>,
) {
  const specialtyId = await referableSpecialty(tx, referral, input.expectedVersion);
  const slot = await loadBookableSlot(tx, input.targetSlotId, now);
  if (slot.specialtyId !== specialtyId) throw referralCondition();
  const expiresAt = new Date(now.getTime() + 15 * 60_000);
  const grant = await tx.assistanceGrant.create({
    data: {
      id: randomUUID(),
      patientId: referral.patientId,
      holderAccountId: holder,
      employeeAccountId: worker,
      purpose: 'BOOK',
      targetSlotId: slot.id,
      modality: 'REFERRED',
      confirmedAt: now,
      expiresAt,
      referralId: referral.id,
      referralVersion: referral.version,
    },
  });
  return {
    status: 201 as const,
    targetId: referral.id,
    body: {
      grantId: grant.id,
      referralId: referral.id,
      expiresAt: expiresAt.toISOString(),
      simulationLabel: referralLabel,
    },
  };
}

export async function assertSchedulePermission(
  tx: Tx,
  actor: AccessActor,
  clock: () => Date,
  targetId?: string,
) {
  await authorizeInTransaction(tx, actor, appointmentPermission.bookAssisted, clock, {
    requireMfa: true,
    targetId,
  });
}

export async function assertHolderPermission(tx: Tx, actor: AccessActor, clock: () => Date) {
  await authorizeInTransaction(tx, actor, referralPermission.authorizeSchedule, clock);
  await authorizeInTransaction(tx, actor, appointmentPermission.authorizeAssistance, clock);
}

export async function activeReferredGrant(
  tx: Tx,
  id: string,
  referralId: string,
  employee: string,
  now: Date,
  allowConsumed = false,
) {
  const grant = await tx.assistanceGrant.findFirst({
    where: {
      id,
      referralId,
      employeeAccountId: employee,
      modality: 'REFERRED',
      purpose: 'BOOK',
      revokedAt: null,
    },
  });
  if (
    !grant ||
    (!grant.consumedAt && grant.expiresAt <= now) ||
    (grant.consumedAt && !allowConsumed)
  ) {
    throw missingReferredObject();
  }
  const holder = await tx.accountHospitalLink.findFirst({
    where: {
      accountId: grant.holderAccountId,
      hospitalRecordId: grant.patientId,
      hospitalRecord: { isSynthetic: true },
      account: {
        status: 'ACTIVE',
        contactVerifiedAt: { not: null },
        accountRoles: {
          some: {
            role: {
              code: 'PACIENTE',
              AND: [
                {
                  rolePermissions: {
                    some: { permission: { resource: 'referral', action: 'authorize_schedule' } },
                  },
                },
                {
                  rolePermissions: {
                    some: {
                      permission: { resource: 'appointment', action: 'authorize_assistance' },
                    },
                  },
                },
              ],
            },
          },
        },
      },
    },
    select: { id: true },
  });
  if (!holder) throw missingReferredObject();
  return grant;
}

export async function assignedReferredContext(
  tx: Tx,
  grant: AssistanceGrant,
  referral: Referral,
  now: Date,
) {
  const requestedSpecialtyId = await referableSpecialty(
    tx,
    referral,
    grant.referralVersion ?? undefined,
  );
  const slot = await loadBookableSlot(tx, grant.targetSlotId, now);
  if (slot.specialtyId !== requestedSpecialtyId) throw referralCondition();
  return {
    referralId: referral.id,
    version: referral.version,
    grantId: grant.id,
    requestedSpecialtyId,
    startsAt: slot.startsAt.toISOString(),
    endsAt: slot.endsAt.toISOString(),
    expiresAt: grant.expiresAt.toISOString(),
    modality: 'REFERRED',
    simulationLabel: referralLabel,
  };
}
