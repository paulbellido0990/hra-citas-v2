import type { CacheAside } from '../../shared/cache/cache-aside.js';
import { Prisma, type PrismaClient, type Specialty } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import { CATALOG_MANAGE, CATALOG_READ_ACTIVE } from '../access-control/rbac-policy.js';
import { authorizeInTransaction, type AccessActor } from '../access-control/transactional-authz.js';
import type { AuditRepository } from '../audit/audit.repository.js';
import {
  normalizeCatalogCode,
  normalizeCatalogName,
  type ActiveSpecialtiesQuery,
  type AdminSpecialtiesQuery,
  type CreateSpecialtyInput,
  type UpdateSpecialtyInput,
} from './catalog-validation.js';

export interface SpecialtyResponseDto {
  id: string;
  establishmentId: string;
  code: string;
  name: string;
  description: string | null;
  isActive: boolean;
  deactivatedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SpecialtyPageResponseDto {
  items: SpecialtyResponseDto[];
  nextCursor: string | null;
}

interface SpecialtySqlRow {
  id: string;
  establishment_id: string;
  code: string;
  name: string;
  description: string | null;
  is_active: boolean;
  deactivated_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export function mapCatalogUniqueError(error: unknown): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    const metaText = JSON.stringify(error.meta ?? {}).toLowerCase();
    if (metaText.includes('code_normalized') || metaText.includes('codenormalized')) {
      throw new HttpError(
        409,
        'DUPLICATE_CATALOG_CODE',
        'Ya existe un registro en el catálogo del HRA con el mismo código.',
      );
    }
    if (metaText.includes('name_normalized') || metaText.includes('namenormalized')) {
      throw new HttpError(
        409,
        'DUPLICATE_CATALOG_NAME',
        'Ya existe un registro en el catálogo del HRA con el mismo nombre.',
      );
    }
    throw new HttpError(
      409,
      'DUPLICATE_CATALOG_ENTRY',
      'Ya existe un registro equivalente en el catálogo del HRA.',
    );
  }
  throw error;
}

export function serializeSpecialty(row: Specialty): SpecialtyResponseDto {
  return {
    id: row.id,
    establishmentId: row.establishmentId,
    code: row.code,
    name: row.name,
    description: row.description,
    isActive: row.isActive,
    deactivatedAt: row.deactivatedAt ? row.deactivatedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function serializeSpecialtyRow(row: SpecialtySqlRow): SpecialtyResponseDto {
  return {
    id: row.id,
    establishmentId: row.establishment_id,
    code: row.code,
    name: row.name,
    description: row.description,
    isActive: row.is_active,
    deactivatedAt: row.deactivated_at ? new Date(row.deactivated_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function buildSpecialtyPredicates(options: {
  establishmentId: string;
  status: 'ALL' | 'ACTIVE' | 'INACTIVE';
  search?: string;
}) {
  const clauses: Prisma.Sql[] = [Prisma.sql`s.establishment_id = ${options.establishmentId}::uuid`];
  if (options.status === 'ACTIVE') {
    clauses.push(Prisma.sql`s.is_active = true`);
  } else if (options.status === 'INACTIVE') {
    clauses.push(Prisma.sql`s.is_active = false`);
  }
  if (options.search) {
    const pattern = `%${options.search.toLowerCase()}%`;
    clauses.push(
      Prisma.sql`(s.name_normalized LIKE ${pattern} OR LOWER(s.code_normalized) LIKE ${pattern})`,
    );
  }
  return Prisma.join(clauses, ' AND ');
}

type SpecialtyPageOptions = {
  status: 'ALL' | 'ACTIVE' | 'INACTIVE';
  search?: string;
  cursor?: string;
  limit?: number;
};

export class SpecialtyService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly audit: AuditRepository,
    private readonly clock: () => Date,
    private readonly cache?: CacheAside,
  ) {}

  private async preparePage(tx: Prisma.TransactionClient, options: SpecialtyPageOptions) {
    const establishment = await tx.hraEstablishment.findUnique({
      where: { singletonKey: 1 },
      select: { id: true },
    });
    if (!establishment) {
      return null;
    }

    const limit = options.limit ?? 20;
    const whereSql = buildSpecialtyPredicates({
      establishmentId: establishment.id,
      status: options.status,
      search: options.search,
    });

    let cursorClause = Prisma.empty;
    if (options.cursor) {
      const [cursorRow] = await tx.$queryRaw<{ id: string }[]>`
        SELECT s.id
        FROM specialties s
        WHERE s.id = ${options.cursor}::uuid AND ${whereSql}
      `;
      if (!cursorRow) {
        throw new HttpError(400, 'INVALID_CURSOR', 'El cursor no corresponde a la consulta.');
      }
      cursorClause = Prisma.sql`AND (s.name_normalized, s.id) > (
        SELECT c.name_normalized, c.id FROM specialties c WHERE c.id = ${cursorRow.id}::uuid
      )`;
    }

    return { establishmentId: establishment.id, limit, whereSql, cursorClause };
  }

  private async queryPage(
    tx: Prisma.TransactionClient,
    options: SpecialtyPageOptions,
  ): Promise<SpecialtyPageResponseDto> {
    const prepared = await this.preparePage(tx, options);
    if (!prepared) return { items: [], nextCursor: null };
    const { limit, whereSql, cursorClause } = prepared;
    const rows = await tx.$queryRaw<SpecialtySqlRow[]>`
      SELECT
        s.id,
        s.establishment_id,
        s.code,
        s.name,
        s.description,
        s.is_active,
        s.deactivated_at,
        s.created_at,
        s.updated_at
      FROM specialties s
      WHERE ${whereSql} ${cursorClause}
      ORDER BY s.name_normalized ASC, s.id ASC
      LIMIT ${limit + 1}
    `;

    const slice = rows.slice(0, limit).map(serializeSpecialtyRow);
    return {
      items: slice,
      nextCursor: rows.length > limit ? slice.at(-1)!.id : null,
    };
  }

  async listActive(
    actor: AccessActor,
    query: ActiveSpecialtiesQuery,
  ): Promise<SpecialtyPageResponseDto> {
    if (this.cache && !query.search)
      return this.cache.read({
        family: 'specialties',
        query,
        authorize: (tx) => authorizeInTransaction(tx, actor, CATALOG_READ_ACTIVE, this.clock),
        scope: async (tx) =>
          (
            await this.preparePage(tx, {
              status: 'ACTIVE',
              search: query.search,
              cursor: query.cursor,
              limit: query.limit,
            })
          )?.establishmentId ?? null,
        load: (tx) =>
          this.queryPage(tx, {
            status: 'ACTIVE',
            search: query.search,
            cursor: query.cursor,
            limit: query.limit,
          }),
      });
    return this.prisma.$transaction(async (tx) => {
      await authorizeInTransaction(tx, actor, CATALOG_READ_ACTIVE, this.clock);
      return this.queryPage(tx, {
        status: 'ACTIVE',
        search: query.search,
        cursor: query.cursor,
        limit: query.limit,
      });
    });
  }

  async listActiveInTransaction(
    tx: Prisma.TransactionClient,
    actor: AccessActor,
    query: ActiveSpecialtiesQuery,
  ) {
    await authorizeInTransaction(tx, actor, CATALOG_READ_ACTIVE, this.clock);
    return this.queryPage(tx, {
      status: 'ACTIVE',
      search: query.search,
      cursor: query.cursor,
      limit: query.limit,
    });
  }

  async listAdmin(
    actor: AccessActor,
    query: AdminSpecialtiesQuery,
  ): Promise<SpecialtyPageResponseDto> {
    return this.prisma.$transaction(async (tx) => {
      await authorizeInTransaction(tx, actor, CATALOG_MANAGE, this.clock, { requireMfa: true });
      return this.queryPage(tx, {
        status: query.status ?? 'ALL',
        search: query.search,
        cursor: query.cursor,
        limit: query.limit,
      });
    });
  }

  async create(
    tx: Prisma.TransactionClient,
    actor: AccessActor,
    input: CreateSpecialtyInput,
  ): Promise<SpecialtyResponseDto> {
    const establishment = await tx.hraEstablishment.findUnique({
      where: { singletonKey: 1 },
      select: { id: true },
    });
    if (!establishment) {
      throw new HttpError(404, 'NOT_FOUND', 'El establecimiento HRA no está inicializado.');
    }

    const code = normalizeCatalogCode(input.code);
    const { display: name, normalized: nameNormalized } = normalizeCatalogName(input.name);
    const description = input.description ?? null;

    let created: Specialty;
    try {
      created = await tx.specialty.create({
        data: {
          establishmentId: establishment.id,
          code,
          codeNormalized: code,
          name,
          nameNormalized,
          description,
          isActive: true,
          deactivatedAt: null,
          isSynthetic: true,
        },
      });
    } catch (error) {
      mapCatalogUniqueError(error);
    }

    await this.audit.recordSuccessInTransaction(tx, {
      action: 'SPECIALTY_CREATED',
      targetResource: 'hra_catalog',
      targetId: created.id,
      actorAccountId: actor.session.accountId,
      ipAddress: actor.ipAddress,
      reasonCode: 'ADMIN_SPECIALTY_CREATE',
      metadata: { scope: 'catalog', isActive: true },
    });

    return serializeSpecialty(created);
  }

  async update(
    tx: Prisma.TransactionClient,
    actor: AccessActor,
    specialtyId: string,
    input: UpdateSpecialtyInput,
  ): Promise<SpecialtyResponseDto> {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM specialties WHERE id = ${specialtyId}::uuid FOR UPDATE
    `;
    if (!locked[0]) {
      throw new HttpError(404, 'NOT_FOUND', 'La especialidad solicitada no existe en el HRA.');
    }

    const data: Prisma.SpecialtyUpdateInput = {};
    if (input.code !== undefined) {
      const code = normalizeCatalogCode(input.code);
      data.code = code;
      data.codeNormalized = code;
    }
    if (input.name !== undefined) {
      const { display, normalized } = normalizeCatalogName(input.name);
      data.name = display;
      data.nameNormalized = normalized;
    }
    if (input.description !== undefined) {
      data.description = input.description;
    }

    let updated: Specialty;
    try {
      updated = await tx.specialty.update({
        where: { id: specialtyId },
        data,
      });
    } catch (error) {
      mapCatalogUniqueError(error);
    }

    await this.audit.recordSuccessInTransaction(tx, {
      action: 'SPECIALTY_UPDATED',
      targetResource: 'hra_catalog',
      targetId: updated.id,
      actorAccountId: actor.session.accountId,
      ipAddress: actor.ipAddress,
      reasonCode: 'ADMIN_SPECIALTY_UPDATE',
      metadata: { scope: 'catalog', isActive: updated.isActive },
    });

    return serializeSpecialty(updated);
  }

  async deactivate(
    tx: Prisma.TransactionClient,
    actor: AccessActor,
    specialtyId: string,
  ): Promise<SpecialtyResponseDto> {
    // Bloqueo padre FOR UPDATE (data-model.md §5): serializa contra alta/reasignación/reactivación de consultorios.
    const locked = await tx.$queryRaw<{ id: string; is_active: boolean }[]>`
      SELECT id, is_active FROM specialties WHERE id = ${specialtyId}::uuid FOR UPDATE
    `;
    const target = locked[0];
    if (!target) {
      throw new HttpError(404, 'NOT_FOUND', 'La especialidad solicitada no existe en el HRA.');
    }

    if (!target.is_active) {
      const current = await tx.specialty.findUniqueOrThrow({ where: { id: specialtyId } });
      await this.audit.recordSuccessInTransaction(tx, {
        action: 'SPECIALTY_DEACTIVATED',
        targetResource: 'hra_catalog',
        targetId: current.id,
        actorAccountId: actor.session.accountId,
        ipAddress: actor.ipAddress,
        reasonCode: 'ADMIN_SPECIALTY_ALREADY_INACTIVE',
        metadata: { scope: 'catalog', isActive: false, activeRoomsCount: 0 },
      });
      return serializeSpecialty(current);
    }

    const [roomCount] = await tx.$queryRaw<{ count: number }[]>`
      SELECT COUNT(*)::int AS count
      FROM consultation_rooms
      WHERE specialty_id = ${specialtyId}::uuid AND is_active = true
    `;
    const activeRoomsCount = roomCount?.count ?? 0;
    if (activeRoomsCount > 0) {
      throw new HttpError(
        409,
        'SPECIALTY_HAS_ACTIVE_ROOMS',
        'No se puede desactivar la especialidad mientras tenga consultorios activos asociados.',
      );
    }

    const updated = await tx.specialty.update({
      where: { id: specialtyId },
      data: {
        isActive: false,
        deactivatedAt: this.clock(),
      },
    });

    await this.audit.recordSuccessInTransaction(tx, {
      action: 'SPECIALTY_DEACTIVATED',
      targetResource: 'hra_catalog',
      targetId: updated.id,
      actorAccountId: actor.session.accountId,
      ipAddress: actor.ipAddress,
      reasonCode: 'ADMIN_SPECIALTY_DEACTIVATE',
      metadata: { scope: 'catalog', isActive: false, activeRoomsCount: 0 },
    });

    return serializeSpecialty(updated);
  }

  async reactivate(
    tx: Prisma.TransactionClient,
    actor: AccessActor,
    specialtyId: string,
  ): Promise<SpecialtyResponseDto> {
    const locked = await tx.$queryRaw<{ id: string; is_active: boolean }[]>`
      SELECT id, is_active FROM specialties WHERE id = ${specialtyId}::uuid FOR UPDATE
    `;
    const target = locked[0];
    if (!target) {
      throw new HttpError(404, 'NOT_FOUND', 'La especialidad solicitada no existe en el HRA.');
    }

    const updated = target.is_active
      ? await tx.specialty.findUniqueOrThrow({ where: { id: specialtyId } })
      : await tx.specialty.update({
          where: { id: specialtyId },
          data: {
            isActive: true,
            deactivatedAt: null,
          },
        });

    await this.audit.recordSuccessInTransaction(tx, {
      action: 'SPECIALTY_REACTIVATED',
      targetResource: 'hra_catalog',
      targetId: updated.id,
      actorAccountId: actor.session.accountId,
      ipAddress: actor.ipAddress,
      reasonCode: target.is_active
        ? 'ADMIN_SPECIALTY_ALREADY_ACTIVE'
        : 'ADMIN_SPECIALTY_REACTIVATE',
      metadata: { scope: 'catalog', isActive: true },
    });

    return serializeSpecialty(updated);
  }
}
