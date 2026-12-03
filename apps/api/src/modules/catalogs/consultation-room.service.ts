import type { CacheAside } from '../../shared/cache/cache-aside.js';
import {
  Prisma,
  type ConsultationRoom,
  type PrismaClient,
  type Specialty,
} from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import { CATALOG_MANAGE, CATALOG_READ_ACTIVE } from '../access-control/rbac-policy.js';
import { authorizeInTransaction, type AccessActor } from '../access-control/transactional-authz.js';
import type { AuditRepository } from '../audit/audit.repository.js';
import {
  normalizeCatalogCode,
  normalizeCatalogName,
  type ActiveRoomsQuery,
  type AdminRoomsQuery,
  type CreateConsultationRoomInput,
  type UpdateConsultationRoomInput,
} from './catalog-validation.js';
import { mapCatalogUniqueError } from './specialty.service.js';

export interface ConsultationRoomResponseDto {
  id: string;
  establishmentId: string;
  specialtyId: string;
  specialtyCode: string;
  specialtyName: string;
  code: string;
  name: string;
  internalLocation: string;
  isActive: boolean;
  deactivatedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ConsultationRoomPageResponseDto {
  items: ConsultationRoomResponseDto[];
  nextCursor: string | null;
}

interface ConsultationRoomSqlRow {
  id: string;
  establishment_id: string;
  specialty_id: string;
  specialty_code: string;
  specialty_name: string;
  code: string;
  name: string;
  internal_location: string;
  is_active: boolean;
  deactivated_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

interface LockedSpecialtyRow {
  id: string;
  establishment_id: string;
  code: string;
  name: string;
  is_active: boolean;
}

interface LockedRoomRow {
  id: string;
  specialty_id: string;
  is_active: boolean;
}

type ConsultationRoomWithSpecialty = ConsultationRoom & {
  specialty: Pick<Specialty, 'code' | 'name'>;
};

export function serializeConsultationRoom(
  row: ConsultationRoomWithSpecialty,
): ConsultationRoomResponseDto {
  return {
    id: row.id,
    establishmentId: row.establishmentId,
    specialtyId: row.specialtyId,
    specialtyCode: row.specialty.code,
    specialtyName: row.specialty.name,
    code: row.code,
    name: row.name,
    internalLocation: row.internalLocation,
    isActive: row.isActive,
    deactivatedAt: row.deactivatedAt ? row.deactivatedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function serializeConsultationRoomRow(row: ConsultationRoomSqlRow): ConsultationRoomResponseDto {
  return {
    id: row.id,
    establishmentId: row.establishment_id,
    specialtyId: row.specialty_id,
    specialtyCode: row.specialty_code,
    specialtyName: row.specialty_name,
    code: row.code,
    name: row.name,
    internalLocation: row.internal_location,
    isActive: row.is_active,
    deactivatedAt: row.deactivated_at ? new Date(row.deactivated_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

function buildRoomPredicates(options: {
  establishmentId: string;
  activeOnly: boolean;
  status: 'ALL' | 'ACTIVE' | 'INACTIVE';
  specialtyId?: string;
  search?: string;
}) {
  const clauses: Prisma.Sql[] = [Prisma.sql`r.establishment_id = ${options.establishmentId}::uuid`];
  if (options.activeOnly) {
    clauses.push(Prisma.sql`r.is_active = true`);
    clauses.push(Prisma.sql`s.is_active = true`);
  } else if (options.status === 'ACTIVE') {
    clauses.push(Prisma.sql`r.is_active = true`);
  } else if (options.status === 'INACTIVE') {
    clauses.push(Prisma.sql`r.is_active = false`);
  }

  if (options.specialtyId) {
    clauses.push(Prisma.sql`r.specialty_id = ${options.specialtyId}::uuid`);
  }

  if (options.search) {
    const pattern = `%${options.search.toLowerCase()}%`;
    clauses.push(
      Prisma.sql`(r.name_normalized LIKE ${pattern} OR LOWER(r.code_normalized) LIKE ${pattern} OR LOWER(r.internal_location) LIKE ${pattern})`,
    );
  }

  return Prisma.join(clauses, ' AND ');
}

type RoomPageOptions = {
  activeOnly: boolean;
  status: 'ALL' | 'ACTIVE' | 'INACTIVE';
  specialtyId?: string;
  search?: string;
  cursor?: string;
  limit?: number;
};

export class ConsultationRoomService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly audit: AuditRepository,
    private readonly clock: () => Date,
    private readonly cache?: CacheAside,
  ) {}

  /**
   * Adquiere bloqueos en orden determinista padre -> hija (`specialties ORDER BY id FOR UPDATE`
   * seguido de `consultation_rooms FOR UPDATE`) y revalida que la relación padre-hija no cambió
   * concurrentemente antes de operar. Usa savepoint para liberar bloqueos y reintentar de forma
   * segura si una reasignación concurrente cambió `specialty_id` antes de adquirir el lock.
   */
  private async lockRoomWithParentSpecialties(
    tx: Prisma.TransactionClient,
    roomId: string,
    nextSpecialtyId?: string,
  ): Promise<{ room: LockedRoomRow; specialties: Map<string, LockedSpecialtyRow> }> {
    const MAX_ATTEMPTS = 4;

    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const currentRoom = await tx.consultationRoom.findUnique({
        where: { id: roomId },
        select: { id: true, specialtyId: true },
      });
      if (!currentRoom) {
        throw new HttpError(404, 'NOT_FOUND', 'El consultorio solicitado no existe en el HRA.');
      }

      const targetIds = Array.from(
        new Set(
          nextSpecialtyId ? [currentRoom.specialtyId, nextSpecialtyId] : [currentRoom.specialtyId],
        ),
      ).sort();

      await tx.$executeRawUnsafe('SAVEPOINT hra_room_lock_attempt');

      const lockedSpecs = await tx.$queryRaw<LockedSpecialtyRow[]>`
        SELECT id, establishment_id, code, name, is_active
        FROM specialties
        WHERE id = ANY(${targetIds}::uuid[])
        ORDER BY id ASC
        FOR UPDATE
      `;
      const specialties = new Map(lockedSpecs.map((spec) => [spec.id, spec]));

      const lockedRooms = await tx.$queryRaw<LockedRoomRow[]>`
        SELECT id, specialty_id, is_active
        FROM consultation_rooms
        WHERE id = ${roomId}::uuid
        FOR UPDATE
      `;
      const room = lockedRooms[0];
      if (!room) {
        await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT hra_room_lock_attempt');
        await tx.$executeRawUnsafe('RELEASE SAVEPOINT hra_room_lock_attempt');
        throw new HttpError(404, 'NOT_FOUND', 'El consultorio solicitado no existe en el HRA.');
      }

      if (specialties.has(room.specialty_id)) {
        await tx.$executeRawUnsafe('RELEASE SAVEPOINT hra_room_lock_attempt');
        return { room, specialties };
      }

      await tx.$executeRawUnsafe('ROLLBACK TO SAVEPOINT hra_room_lock_attempt');
      await tx.$executeRawUnsafe('RELEASE SAVEPOINT hra_room_lock_attempt');
    }

    throw new HttpError(
      409,
      'CONCURRENT_MODIFICATION',
      'El consultorio fue modificado concurrentemente; reintente la operación.',
    );
  }

  private async preparePage(tx: Prisma.TransactionClient, options: RoomPageOptions) {
    const establishment = await tx.hraEstablishment.findUnique({
      where: { singletonKey: 1 },
      select: { id: true },
    });
    if (!establishment) {
      return null;
    }

    const limit = options.limit ?? 20;
    const whereSql = buildRoomPredicates({
      establishmentId: establishment.id,
      activeOnly: options.activeOnly,
      status: options.status,
      specialtyId: options.specialtyId,
      search: options.search,
    });

    let cursorClause = Prisma.empty;
    if (options.cursor) {
      const [cursorRow] = await tx.$queryRaw<{ id: string }[]>`
        SELECT r.id
        FROM consultation_rooms r
        JOIN specialties s ON s.id = r.specialty_id
        WHERE r.id = ${options.cursor}::uuid AND ${whereSql}
      `;
      if (!cursorRow) {
        throw new HttpError(400, 'INVALID_CURSOR', 'El cursor no corresponde a la consulta.');
      }
      cursorClause = Prisma.sql`AND (r.name_normalized, r.id) > (
        SELECT c.name_normalized, c.id FROM consultation_rooms c WHERE c.id = ${cursorRow.id}::uuid
      )`;
    }

    return { establishmentId: establishment.id, limit, whereSql, cursorClause };
  }

  private async queryPage(
    tx: Prisma.TransactionClient,
    options: RoomPageOptions,
  ): Promise<ConsultationRoomPageResponseDto> {
    const prepared = await this.preparePage(tx, options);
    if (!prepared) return { items: [], nextCursor: null };
    const { limit, whereSql, cursorClause } = prepared;
    const rows = await tx.$queryRaw<ConsultationRoomSqlRow[]>`
      SELECT
        r.id,
        r.establishment_id,
        r.specialty_id,
        s.code AS specialty_code,
        s.name AS specialty_name,
        r.code,
        r.name,
        r.internal_location,
        r.is_active,
        r.deactivated_at,
        r.created_at,
        r.updated_at
      FROM consultation_rooms r
      JOIN specialties s ON s.id = r.specialty_id
      WHERE ${whereSql} ${cursorClause}
      ORDER BY r.name_normalized ASC, r.id ASC
      LIMIT ${limit + 1}
    `;

    const slice = rows.slice(0, limit).map(serializeConsultationRoomRow);
    return {
      items: slice,
      nextCursor: rows.length > limit ? slice.at(-1)!.id : null,
    };
  }

  async listActive(
    actor: AccessActor,
    query: ActiveRoomsQuery,
  ): Promise<ConsultationRoomPageResponseDto> {
    if (this.cache && !query.search)
      return this.cache.read({
        family: 'rooms',
        query,
        authorize: (tx) => authorizeInTransaction(tx, actor, CATALOG_READ_ACTIVE, this.clock),
        scope: async (tx) =>
          (
            await this.preparePage(tx, {
              activeOnly: true,
              status: 'ACTIVE',
              specialtyId: query.specialtyId,
              search: query.search,
              cursor: query.cursor,
              limit: query.limit,
            })
          )?.establishmentId ?? null,
        load: (tx) =>
          this.queryPage(tx, {
            activeOnly: true,
            status: 'ACTIVE',
            specialtyId: query.specialtyId,
            search: query.search,
            cursor: query.cursor,
            limit: query.limit,
          }),
      });
    return this.prisma.$transaction(async (tx) => {
      await authorizeInTransaction(tx, actor, CATALOG_READ_ACTIVE, this.clock);
      return this.queryPage(tx, {
        activeOnly: true,
        status: 'ACTIVE',
        specialtyId: query.specialtyId,
        search: query.search,
        cursor: query.cursor,
        limit: query.limit,
      });
    });
  }

  async listAdmin(
    actor: AccessActor,
    query: AdminRoomsQuery,
  ): Promise<ConsultationRoomPageResponseDto> {
    return this.prisma.$transaction(async (tx) => {
      await authorizeInTransaction(tx, actor, CATALOG_MANAGE, this.clock, { requireMfa: true });
      return this.queryPage(tx, {
        activeOnly: false,
        status: query.status ?? 'ALL',
        specialtyId: query.specialtyId,
        search: query.search,
        cursor: query.cursor,
        limit: query.limit,
      });
    });
  }

  async create(
    tx: Prisma.TransactionClient,
    actor: AccessActor,
    input: CreateConsultationRoomInput,
  ): Promise<ConsultationRoomResponseDto> {
    // Bloqueo padre FOR UPDATE (data-model.md §5) para serializar contra desactivación de especialidad.
    const lockedSpecs = await tx.$queryRaw<LockedSpecialtyRow[]>`
      SELECT id, establishment_id, code, name, is_active
      FROM specialties
      WHERE id = ${input.specialtyId}::uuid
      FOR UPDATE
    `;
    const specialty = lockedSpecs[0];
    if (!specialty) {
      throw new HttpError(404, 'NOT_FOUND', 'La especialidad seleccionada no existe en el HRA.');
    }
    if (!specialty.is_active) {
      throw new HttpError(
        409,
        'SPECIALTY_INACTIVE',
        'No se puede crear un consultorio asociado a una especialidad inactiva.',
      );
    }

    const code = normalizeCatalogCode(input.code);
    const { display: name, normalized: nameNormalized } = normalizeCatalogName(input.name);

    let created: ConsultationRoom;
    try {
      created = await tx.consultationRoom.create({
        data: {
          establishmentId: specialty.establishment_id,
          specialtyId: specialty.id,
          code,
          codeNormalized: code,
          name,
          nameNormalized,
          internalLocation: input.internalLocation,
          isActive: true,
          deactivatedAt: null,
          isSynthetic: true,
        },
      });
    } catch (error) {
      mapCatalogUniqueError(error);
    }

    await this.audit.recordSuccessInTransaction(tx, {
      action: 'CONSULTATION_ROOM_CREATED',
      targetResource: 'hra_catalog',
      targetId: created.id,
      actorAccountId: actor.session.accountId,
      ipAddress: actor.ipAddress,
      reasonCode: 'ADMIN_ROOM_CREATE',
      metadata: { scope: 'catalog', isActive: true },
    });

    return serializeConsultationRoom({
      ...created,
      specialty: { code: specialty.code, name: specialty.name },
    });
  }

  async update(
    tx: Prisma.TransactionClient,
    actor: AccessActor,
    roomId: string,
    input: UpdateConsultationRoomInput,
  ): Promise<ConsultationRoomResponseDto> {
    const { room, specialties } = await this.lockRoomWithParentSpecialties(
      tx,
      roomId,
      input.specialtyId,
    );

    const targetSpecialtyId = input.specialtyId ?? room.specialty_id;
    const targetSpecialty = specialties.get(targetSpecialtyId);
    if (!targetSpecialty) {
      throw new HttpError(404, 'NOT_FOUND', 'La especialidad seleccionada no existe en el HRA.');
    }

    if ((input.specialtyId !== undefined || room.is_active) && !targetSpecialty.is_active) {
      throw new HttpError(
        409,
        'SPECIALTY_INACTIVE',
        'No se puede asociar o mantener un consultorio activo en una especialidad inactiva.',
      );
    }

    const data: Prisma.ConsultationRoomUpdateInput = {};
    if (input.specialtyId !== undefined) {
      data.specialty = { connect: { id: targetSpecialty.id } };
    }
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
    if (input.internalLocation !== undefined) {
      data.internalLocation = input.internalLocation;
    }

    let updated: ConsultationRoomWithSpecialty;
    try {
      updated = await tx.consultationRoom.update({
        where: { id: roomId },
        data,
        include: { specialty: { select: { code: true, name: true } } },
      });
    } catch (error) {
      mapCatalogUniqueError(error);
    }

    await this.audit.recordSuccessInTransaction(tx, {
      action: 'CONSULTATION_ROOM_UPDATED',
      targetResource: 'hra_catalog',
      targetId: updated.id,
      actorAccountId: actor.session.accountId,
      ipAddress: actor.ipAddress,
      reasonCode: 'ADMIN_ROOM_UPDATE',
      metadata: { scope: 'catalog', isActive: updated.isActive },
    });

    return serializeConsultationRoom(updated);
  }

  async deactivate(
    tx: Prisma.TransactionClient,
    actor: AccessActor,
    roomId: string,
  ): Promise<ConsultationRoomResponseDto> {
    const locked = await tx.$queryRaw<{ id: string; is_active: boolean }[]>`
      SELECT id, is_active FROM consultation_rooms WHERE id = ${roomId}::uuid FOR UPDATE
    `;
    const target = locked[0];
    if (!target) {
      throw new HttpError(404, 'NOT_FOUND', 'El consultorio solicitado no existe en el HRA.');
    }

    if (!target.is_active) {
      const current = await tx.consultationRoom.findUniqueOrThrow({
        where: { id: roomId },
        include: { specialty: { select: { code: true, name: true } } },
      });
      await this.audit.recordSuccessInTransaction(tx, {
        action: 'CONSULTATION_ROOM_DEACTIVATED',
        targetResource: 'hra_catalog',
        targetId: current.id,
        actorAccountId: actor.session.accountId,
        ipAddress: actor.ipAddress,
        reasonCode: 'ADMIN_ROOM_ALREADY_INACTIVE',
        metadata: { scope: 'catalog', isActive: false },
      });
      return serializeConsultationRoom(current);
    }

    const deactivated = await tx.consultationRoom.update({
      where: { id: roomId },
      data: {
        isActive: false,
        deactivatedAt: this.clock(),
      },
      include: { specialty: { select: { code: true, name: true } } },
    });

    await this.audit.recordSuccessInTransaction(tx, {
      action: 'CONSULTATION_ROOM_DEACTIVATED',
      targetResource: 'hra_catalog',
      targetId: deactivated.id,
      actorAccountId: actor.session.accountId,
      ipAddress: actor.ipAddress,
      reasonCode: 'ADMIN_ROOM_DEACTIVATE',
      metadata: { scope: 'catalog', isActive: false },
    });

    return serializeConsultationRoom(deactivated);
  }

  async reactivate(
    tx: Prisma.TransactionClient,
    actor: AccessActor,
    roomId: string,
  ): Promise<ConsultationRoomResponseDto> {
    const { room, specialties } = await this.lockRoomWithParentSpecialties(tx, roomId);
    const specialty = specialties.get(room.specialty_id);
    if (!specialty || !specialty.is_active) {
      throw new HttpError(
        409,
        'SPECIALTY_INACTIVE',
        'No se puede reactivar un consultorio cuya especialidad está inactiva.',
      );
    }

    if (room.is_active) {
      const current = await tx.consultationRoom.findUniqueOrThrow({
        where: { id: roomId },
        include: { specialty: { select: { code: true, name: true } } },
      });
      await this.audit.recordSuccessInTransaction(tx, {
        action: 'CONSULTATION_ROOM_REACTIVATED',
        targetResource: 'hra_catalog',
        targetId: current.id,
        actorAccountId: actor.session.accountId,
        ipAddress: actor.ipAddress,
        reasonCode: 'ADMIN_ROOM_ALREADY_ACTIVE',
        metadata: { scope: 'catalog', isActive: true },
      });
      return serializeConsultationRoom(current);
    }

    const reactivated = await tx.consultationRoom.update({
      where: { id: roomId },
      data: {
        isActive: true,
        deactivatedAt: null,
      },
      include: { specialty: { select: { code: true, name: true } } },
    });

    await this.audit.recordSuccessInTransaction(tx, {
      action: 'CONSULTATION_ROOM_REACTIVATED',
      targetResource: 'hra_catalog',
      targetId: reactivated.id,
      actorAccountId: actor.session.accountId,
      ipAddress: actor.ipAddress,
      reasonCode: 'ADMIN_ROOM_REACTIVATE',
      metadata: { scope: 'catalog', isActive: true },
    });

    return serializeConsultationRoom(reactivated);
  }
}
