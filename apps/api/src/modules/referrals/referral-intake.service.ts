import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { Prisma, PrismaClient, ReferralState } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import type { AccessActor } from '../access-control/transactional-authz.js';
import { authorizeReferralWork } from './referral-authorization.js';
import { referralPermission as p, type ReferralWorkPermission } from './referral-permissions.js';
import { inspectReferralScheduling } from './referral-scheduling.service.js';
import { projectReturn } from './referral-identity.js';

import { referralLabel, referralUuid } from './referral-identity.js';
export { referralLabel, referralUuid } from './referral-identity.js';
export const referralState = z.enum([
  'RECEIVED',
  'IN_REVIEW',
  'OBSERVED',
  'ACCEPTED',
  'REJECTED',
  'CLOSED',
]);
export const dateAndSource = {
  issueDate: z.iso.date(),
  requestedSpecialtyId: referralUuid,
  sourceRef: z.string().regex(/^[A-Z0-9][A-Z0-9-]{0,63}$/),
  sourceReceivedAt: z.iso.datetime({ offset: true }),
};
const canonicalFolio = /^[A-Z0-9][A-Z0-9-]{0,39}$/;
export function normalizeReferralFolio(input: string) {
  const normalized = input.trim().replace(/[a-z]/g, (letter) => letter.toUpperCase());
  return canonicalFolio.test(normalized) ? normalized : null;
}
export const intakeInput = z.strictObject({
  originId: referralUuid,
  folio: z.string().regex(canonicalFolio),
  patientId: referralUuid,
  ...dateAndSource,
});
export const pageInput = {
  cursor: z.string().min(1).max(1024).optional(),
  limit: z
    .string()
    .regex(/^\d{1,3}$/)
    .transform(Number)
    .pipe(z.number().int().min(1).max(100))
    .default(50),
};

const allowedSources = new Set(['SYN-SOURCE-001', 'SYN-SOURCE-002']);
const invalidData = () =>
  new HttpError(400, 'VALIDATION_ERROR', 'Los datos de prueba no son válidos.');

export async function checkReferralSource(
  tx: Prisma.TransactionClient,
  data: z.infer<typeof intakeInput> | z.infer<z.ZodObject<typeof dateAndSource>>,
  establishmentId: string,
  now: Date,
) {
  const issueDate = new Date(data.issueDate);
  const sourceReceivedAt = new Date(data.sourceReceivedAt);
  if (
    !allowedSources.has(data.sourceRef) ||
    issueDate > sourceReceivedAt ||
    sourceReceivedAt > now
  ) {
    throw invalidData();
  }
  const specialty = await tx.specialty.findFirst({
    where: { id: data.requestedSpecialtyId, establishmentId, isActive: true, isSynthetic: true },
    select: { id: true },
  });
  if (!specialty) throw invalidData();
  return {
    issueDate,
    sourceReceivedAt,
    sourceRef: data.sourceRef,
    requestedSpecialtyId: specialty.id,
  };
}

export async function receiveReferral(
  tx: Prisma.TransactionClient,
  establishmentId: string,
  now: Date,
  actorId: string,
  correlationId: string,
  data: z.infer<typeof intakeInput>,
) {
  const [origin, holder] = await Promise.all([
    tx.referralOrigin.findUnique({ where: { id: data.originId } }),
    tx.hospitalRecord.findFirst({
      where: { id: data.patientId, isSynthetic: true },
      select: { id: true },
    }),
  ]);
  if (!origin || !holder) throw invalidData();
  const source = await checkReferralSource(tx, data, establishmentId, now);
  const folio = normalizeReferralFolio(data.folio);
  if (folio === null) throw invalidData();
  const duplicate = await tx.referral.findUnique({
    where: { originId_folio: { originId: origin.id, folio } },
    select: { id: true },
  });
  if (duplicate)
    throw new HttpError(409, 'REFERRAL_DUPLICATE', 'El origen y folio ya están registrados.');
  const id = randomUUID();
  const revisionId = randomUUID();
  const record = await tx.referral.create({
    data: {
      id,
      originId: origin.id,
      folio,
      establishmentId,
      patientId: holder.id,
      originLabelAtReceipt: origin.label,
      receivedAt: now,
      currentRevisionId: revisionId,
    },
  });
  await tx.referralRevision.create({
    data: {
      id: revisionId,
      referralId: id,
      ordinal: 1,
      recordedBy: actorId,
      recordedAt: now,
      ...source,
    },
  });
  await tx.referralEvent.create({
    data: {
      referralId: id,
      sequence: 1,
      revisionId,
      actorAccountId: actorId,
      toState: 'RECEIVED',
      action: 'RECEIVE',
      occurredAt: now,
      correlationId,
    },
  });
  return { status: 201 as const, body: referralTransition(record), targetId: id };
}

export function referralTransition(record: { id: string; version: number; state: ReferralState }) {
  return {
    referralId: record.id,
    version: record.version,
    state: record.state,
    simulationLabel: referralLabel,
  };
}

type CursorBinding = readonly (string | number | null)[];
const cursorAnchor = z.union([referralUuid, z.number().int().positive()]);

export function makeReferralCursor(anchor: string | number, binding: CursorBinding, key: string) {
  const payload = Buffer.from(JSON.stringify(anchor)).toString('base64url');
  const signature = createHmac('sha256', key)
    .update(JSON.stringify(['referral-cursor-v1', binding, payload]))
    .digest('base64url');
  return payload + '.' + signature;
}

export const invalidReferralCursor = () =>
  new HttpError(400, 'VALIDATION_ERROR', 'El cursor no corresponde a la consulta.');

export function parseReferralCursor(cursor: string, binding: CursorBinding, key: string) {
  const [payload] = cursor.split('.');
  if (!payload || !/^[0-9a-zA-Z_-]+\.[0-9a-zA-Z_-]{43}$/.test(cursor))
    throw invalidReferralCursor();
  let anchor: unknown;
  try {
    anchor = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    throw invalidReferralCursor();
  }
  const valid = cursorAnchor.safeParse(anchor);
  if (!valid.success) throw invalidReferralCursor();
  const actual = Buffer.from(cursor);
  const expected = Buffer.from(makeReferralCursor(valid.data, binding, key));
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected))
    throw invalidReferralCursor();
  return valid.data;
}

export function projectReferralRevision(revision: {
  ordinal: number;
  issueDate: Date;
  recordedAt: Date;
  sourceRef: string;
  sourceReceivedAt: Date;
  requestedSpecialtyId: string;
}) {
  return {
    ordinal: revision.ordinal,
    issueDate: revision.issueDate.toISOString().slice(0, 10),
    recordedAt: revision.recordedAt.toISOString(),
    sourceRef: revision.sourceRef,
    sourceReceivedAt: revision.sourceReceivedAt.toISOString(),
    requestedSpecialtyId: revision.requestedSpecialtyId,
  };
}

const workRead = { currentRevision: true } as const;
type WorkRecord = Prisma.ReferralGetPayload<{ include: typeof workRead }>;

function projectWork(record: WorkRecord) {
  return {
    ...referralTransition(record),
    folio: record.folio,
    originLabel: record.originLabelAtReceipt,
    requestedSpecialtyId: record.currentRevision.requestedSpecialtyId,
    receivedAt: record.receivedAt.toISOString(),
  };
}

export async function readReferralWork<T>(
  prisma: PrismaClient,
  actor: AccessActor,
  clock: () => Date,
  read: (tx: Prisma.TransactionClient, establishmentId: string) => Promise<T>,
  permission: ReferralWorkPermission = p.readWork,
) {
  return prisma.$transaction(async (tx) => {
    const hra = await tx.hraEstablishment.findUnique({
      where: { singletonKey: 1 },
      select: { id: true },
    });
    if (!hra) throw new HttpError(503, 'SERVICE_UNAVAILABLE', 'El servicio no está disponible.');
    await authorizeReferralWork(tx, actor, permission, clock, hra.id);
    return read(tx, hra.id);
  });
}

export async function listReferralOrigins(
  tx: Prisma.TransactionClient,
  binding: CursorBinding,
  key: string,
  limit: number,
  cursor?: string,
) {
  const anchor = cursor ? parseReferralCursor(cursor, binding, key) : undefined;
  if (anchor !== undefined && typeof anchor !== 'string') throw invalidReferralCursor();
  const previous = anchor
    ? await tx.referralOrigin.findUnique({ where: { id: anchor } })
    : undefined;
  if (anchor && !previous) throw invalidReferralCursor();
  const rows = await tx.referralOrigin.findMany({
    where: previous ? { code: { gt: previous.code } } : undefined,
    orderBy: { code: 'asc' },
    take: limit + 1,
  });
  const items = rows
    .slice(0, limit)
    .map((origin) => ({ originId: origin.id, code: origin.code, label: origin.label }));
  return {
    items,
    nextCursor:
      rows.length > limit ? makeReferralCursor(items[limit - 1]!.originId, binding, key) : null,
  };
}

export async function listReferralWork(
  tx: Prisma.TransactionClient,
  establishmentId: string,
  actorId: string,
  key: string,
  options: { limit: number; cursor?: string; state?: ReferralState; originId?: string },
) {
  const { limit, cursor, state, originId } = options;
  const binding = ['work', actorId, establishmentId, state ?? null, originId ?? null];
  const where = { establishmentId, state, originId };
  const anchor = cursor ? parseReferralCursor(cursor, binding, key) : undefined;
  if (anchor !== undefined && typeof anchor !== 'string') throw invalidReferralCursor();
  if (
    anchor &&
    !(await tx.referral.findFirst({ where: { ...where, id: anchor }, select: { id: true } }))
  ) {
    throw invalidReferralCursor();
  }
  const rows = await tx.referral.findMany({
    where,
    include: workRead,
    orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
    cursor: anchor ? { id: anchor } : undefined,
    skip: anchor ? 1 : 0,
    take: limit + 1,
  });
  const items = rows.slice(0, limit).map(projectWork);
  return {
    items,
    nextCursor:
      rows.length > limit ? makeReferralCursor(items[limit - 1]!.referralId, binding, key) : null,
  };
}

export async function getReferralWork(
  tx: Prisma.TransactionClient,
  establishmentId: string,
  id: string,
) {
  const row = await tx.referral.findFirst({ where: { id, establishmentId }, include: workRead });
  if (!row) throw new HttpError(404, 'NOT_FOUND', 'Referencia no encontrada.');
  const revision = row.currentRevision;
  const scheduling = await inspectReferralScheduling(tx, id);
  const returned = await tx.referralReturn.findUnique({ where: { referralId: id } });
  const returnEvent = returned
    ? await tx.referralEvent.findFirst({
        where: { referralId: id, action: 'RECORD_RETURN' },
        select: { sequence: true },
      })
    : null;
  const appointment =
    scheduling.appointments.find(({ state }) => state !== 'CANCELLED') ??
    scheduling.appointments[0];
  return {
    item: projectWork(row),
    patientId: row.patientId,
    revision: projectReferralRevision(revision),
    identityError: row.identityError,
    consistencyIncident: scheduling.inconsistent,
    pendingAttemptId: scheduling.pending?.id ?? null,
    programming:
      scheduling.inconsistent || scheduling.pending
        ? 'PENDING_VERIFICATION'
        : (appointment?.state ?? 'NOT_SCHEDULED'),
    return: returned && returnEvent ? projectReturn(returned, returnEvent.sequence) : null,
  };
}
