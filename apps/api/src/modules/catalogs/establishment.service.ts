import type {
  EstablishmentOperationalStatus,
  HraEstablishment,
  Prisma,
  PrismaClient,
} from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import { ESTABLISHMENT_READ } from '../access-control/rbac-policy.js';
import { authorizeInTransaction, type AccessActor } from '../access-control/transactional-authz.js';
import type { AuditRepository } from '../audit/audit.repository.js';
import type { UpdateEstablishmentInput } from './catalog-validation.js';

export interface EstablishmentResponseDto {
  id: string;
  institutionalCode: string;
  name: string;
  address: string;
  contactChannel: string;
  generalHours: string;
  operationalStatus: EstablishmentOperationalStatus;
  isSynthetic: true;
  createdAt: string;
  updatedAt: string;
}

export function serializeEstablishment(row: HraEstablishment): EstablishmentResponseDto {
  return {
    id: row.id,
    institutionalCode: row.institutionalCode,
    name: row.name,
    address: row.address,
    contactChannel: row.contactChannel,
    generalHours: row.generalHours,
    operationalStatus: row.operationalStatus,
    isSynthetic: true,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export class EstablishmentService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly audit: AuditRepository,
    private readonly clock: () => Date,
  ) {}

  async getEstablishment(actor: AccessActor): Promise<EstablishmentResponseDto> {
    return this.prisma.$transaction(async (tx) => {
      await authorizeInTransaction(tx, actor, ESTABLISHMENT_READ, this.clock);
      const establishment = await tx.hraEstablishment.findUnique({
        where: { singletonKey: 1 },
      });
      if (!establishment) {
        throw new HttpError(
          404,
          'NOT_FOUND',
          'La configuración del establecimiento HRA no está inicializada.',
        );
      }
      return serializeEstablishment(establishment);
    });
  }

  async updateEstablishment(
    tx: Prisma.TransactionClient,
    actor: AccessActor,
    input: UpdateEstablishmentInput,
  ): Promise<EstablishmentResponseDto> {
    // Bloqueo transaccional de la fila singleton (data-model.md §3.1, §5) tras autorización en vivo.
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM hra_establishment WHERE singleton_key = 1 FOR UPDATE
    `;
    const target = locked[0];
    if (!target) {
      throw new HttpError(
        404,
        'NOT_FOUND',
        'La configuración del establecimiento HRA no está inicializada.',
      );
    }

    const updated = await tx.hraEstablishment.update({
      where: { id: target.id },
      data: {
        name: input.name,
        address: input.address,
        contactChannel: input.contactChannel,
        generalHours: input.generalHours,
        operationalStatus: input.operationalStatus,
      },
    });

    await this.audit.recordSuccessInTransaction(tx, {
      action: 'ESTABLISHMENT_UPDATED',
      targetResource: 'hra_establishment',
      targetId: updated.id,
      actorAccountId: actor.session.accountId,
      ipAddress: actor.ipAddress,
      reasonCode: 'ADMIN_ESTABLISHMENT_UPDATE',
      metadata: {
        scope: 'catalog',
        operationalStatus: updated.operationalStatus,
      },
    });

    return serializeEstablishment(updated);
  }
}
