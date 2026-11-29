import { Prisma, type PrismaClient } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import { forbiddenAccess, HOSPITAL_READ } from '../access-control/rbac-policy.js';
import { authorizeInTransaction, type AccessActor } from '../access-control/transactional-authz.js';
import type { AuditRepository } from '../audit/audit.repository.js';

const linkConflict = () =>
  new HttpError(
    409,
    'HOSPITAL_RECORD_LINK_CONFLICT',
    'La cuenta o el registro ya tiene un vínculo.',
  );

export class HospitalRecordsService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly audit: AuditRepository,
    private readonly clock: () => Date,
  ) {}

  readOwn(actor: AccessActor, recordId: string) {
    return this.prisma.$transaction(async (tx) => {
      await authorizeInTransaction(tx, actor, HOSPITAL_READ, this.clock);
      // data-model.md §2.2 and §2.3: match the verified account's explicit link and expose only the summary.
      const row = await tx.accountHospitalLink.findFirst({
        where: {
          accountId: actor.session.accountId,
          hospitalRecordId: recordId,
          hospitalRecord: { isSynthetic: true },
        },
        select: { hospitalRecord: { select: { id: true, hraHistoryCode: true, fullName: true } } },
      });
      if (!row) throw forbiddenAccess();
      return row.hospitalRecord;
    });
  }

  async link(
    tx: Prisma.TransactionClient,
    actor: AccessActor,
    input: { accountId: string; hospitalRecordId: string; reason: string },
  ) {
    const account = await tx.digitalAccount.findUnique({
      where: { id: input.accountId },
      select: { contactVerifiedAt: true, status: true },
    });
    if (!account?.contactVerifiedAt || account.status === 'PENDING_VERIFICATION')
      throw forbiddenAccess();
    const [record] = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM hospital_records WHERE id = ${input.hospitalRecordId}::uuid AND is_synthetic FOR UPDATE
    `;
    if (!record) throw forbiddenAccess();
    const conflict = await tx.accountHospitalLink.findFirst({
      where: { OR: [{ accountId: input.accountId }, { hospitalRecordId: input.hospitalRecordId }] },
      select: { id: true },
    });
    if (conflict) throw linkConflict();
    const linkedByAccountId = actor.session.accountId;
    try {
      await tx.accountHospitalLink.create({ data: { ...input, linkedByAccountId } });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        throw linkConflict();
      throw error;
    }
    await this.audit.recordSuccessInTransaction(tx, {
      action: 'HOSPITAL_RECORD_LINKED',
      targetResource: 'hospital_record',
      targetId: input.hospitalRecordId,
      actorAccountId: linkedByAccountId,
      ipAddress: actor.ipAddress,
      reasonCode: 'AUTHORIZED_HOSPITAL_RECORD_LINK',
      metadata: { scope: 'rbac' },
    });
  }
}
