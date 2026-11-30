import type { Prisma, PrismaClient, Referral } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import { forbiddenAccess } from '../access-control/rbac-policy.js';
import { authorizeInTransaction, type AccessActor } from '../access-control/transactional-authz.js';
import { linkedPatient } from '../appointments/booking.service.js';
import {
  invalidReferralCursor,
  makeReferralCursor,
  parseReferralCursor,
  referralLabel,
} from './referral-intake.service.js';
import { referralPermission } from './referral-permissions.js';
import { inspectReferralScheduling } from './referral-scheduling.service.js';

type Tx = Prisma.TransactionClient;

export async function readOwnReferral<T>(
  prisma: PrismaClient,
  actor: AccessActor,
  clock: () => Date,
  read: (tx: Tx, patientId: string, establishmentId: string) => Promise<T>,
) {
  return prisma.$transaction(async (tx) => {
    await authorizeInTransaction(tx, actor, referralPermission.readOwn, clock);
    const role = await tx.accountRole.findFirst({
      where: { accountId: actor.session.accountId, role: { code: 'PACIENTE' } },
      select: { roleId: true },
    });
    if (!role) throw forbiddenAccess();
    const patientId = await linkedPatient(tx, actor.session.accountId);
    const hra = await tx.hraEstablishment.findUnique({
      where: { singletonKey: 1 },
      select: { id: true },
    });
    if (!hra) throw new HttpError(503, 'SERVICE_UNAVAILABLE', 'El servicio no está disponible.');
    return read(tx, patientId, hra.id);
  });
}

const ownFields = { id: true, folio: true, state: true, version: true } as const;

async function projectOwn(tx: Tx, row: Pick<Referral, keyof typeof ownFields>) {
  const state = await inspectReferralScheduling(tx, row.id);
  const unsafe = state.pending || state.inconsistent;
  const appointment = unsafe
    ? undefined
    : (state.appointments.find(({ state }) => state !== 'CANCELLED') ?? state.appointments[0]);
  return {
    referralId: row.id,
    folio: row.folio,
    state: row.state,
    referenceVersion: row.version,
    programming: unsafe ? 'PENDING_VERIFICATION' : (appointment?.state ?? 'NOT_SCHEDULED'),
    appointmentId: appointment?.id ?? null,
    ticketId: appointment?.assignments[0]?.ticket?.id ?? null,
    simulationLabel: referralLabel,
  };
}

export async function listOwnReferrals(
  tx: Tx,
  patientId: string,
  establishmentId: string,
  actorId: string,
  key: string,
  page: { limit: number; cursor?: string },
) {
  const scope = { patientId, establishmentId };
  const binding = ['own', actorId, patientId, establishmentId];
  const previous = page.cursor ? parseReferralCursor(page.cursor, binding, key) : undefined;
  if (
    typeof previous === 'number' ||
    (previous &&
      !(await tx.referral.findFirst({ where: { ...scope, id: previous }, select: { id: true } })))
  ) {
    throw invalidReferralCursor();
  }
  const rows = await tx.referral.findMany({
    where: scope,
    select: ownFields,
    orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
    cursor: previous ? { id: previous } : undefined,
    skip: previous ? 1 : 0,
    take: page.limit + 1,
  });
  const items = await Promise.all(rows.slice(0, page.limit).map((row) => projectOwn(tx, row)));
  return {
    items,
    nextCursor:
      rows.length > page.limit
        ? makeReferralCursor(items[page.limit - 1]!.referralId, binding, key)
        : null,
  };
}

export async function getOwnReferral(
  tx: Tx,
  patientId: string,
  establishmentId: string,
  id: string,
) {
  const row = await tx.referral.findFirst({
    where: { id, patientId, establishmentId },
    select: ownFields,
  });
  if (!row) throw new HttpError(404, 'NOT_FOUND', 'Referencia no encontrada.');
  return projectOwn(tx, row);
}
