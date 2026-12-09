import { randomUUID } from 'node:crypto';
import { seedSchedulingPolicy } from '../../src/modules/medical-schedules/scheduling-policy.service.js';
import { pathToFileURL } from 'node:url';
import {
  EstablishmentOperationalStatus,
  RoleCode,
  type PrismaClient,
} from '../../src/generated/prisma/client.js';
import { createDatabaseContext } from '../../src/shared/db/prisma.js';
import { getEnv } from '../../src/config/env.js';
import {
  HOSPITAL_CORRECT,
  HOSPITAL_CREATE_MANUAL,
  HOSPITAL_DNI_ADAPTER_LOOKUP,
  HOSPITAL_LOOKUP,
  HRA_PERMISSIONS,
  NOTIFICATION_CONSENT_MANAGE_OWN,
  NOTIFICATION_CONSENT_READ_OWN,
} from '../../src/modules/access-control/rbac-policy.js';
import { appointmentGrants } from '../../src/modules/appointments/appointment-authz.js';
import { schedulingGrants } from '../../src/modules/medical-schedules/scheduling-authz.js';
import { referralRoleGrants } from '../../src/modules/referrals/referral-permissions.js';

export { HRA_PERMISSIONS };

export const HRA_ROLES = [
  {
    code: RoleCode.PACIENTE,
    description: 'Persona usuaria del HRA con acceso estándar mínimo a sus propios recursos.',
    isPrivileged: false,
  },
  {
    code: RoleCode.ADMISION_HRA,
    description:
      'Personal administrativo del HRA autorizado para vinculación explícita de registros hospitalarios.',
    isPrivileged: true,
  },
  {
    code: RoleCode.ADMIN_SEGURIDAD,
    description:
      'Administrador de seguridad del HRA con gestión de roles, estado de cuentas, reset MFA y consulta de auditoría.',
    isPrivileged: true,
  },
] as const;

export const HRA_ROLE_PERMISSIONS: Readonly<
  Record<RoleCode, ReadonlyArray<{ resource: string; action: string }>>
> = {
  [RoleCode.PACIENTE]: [
    ...schedulingGrants.PACIENTE,
    ...appointmentGrants.PACIENTE,
    ...referralRoleGrants.PACIENTE,
    { resource: 'digital_account', action: 'read_own' },
    { resource: 'session', action: 'manage_own' },
    { resource: 'hospital_record', action: 'read_own_linked' },
    { resource: 'hra_establishment', action: 'read' },
    { resource: 'hra_catalog', action: 'read_active' },
    NOTIFICATION_CONSENT_READ_OWN,
    NOTIFICATION_CONSENT_MANAGE_OWN,
  ],
  [RoleCode.ADMISION_HRA]: [
    { resource: 'administrative_notification', action: 'read_work' },
    { resource: 'administrative_notification', action: 'recover' },
    ...schedulingGrants.ADMISION_HRA,
    ...appointmentGrants.ADMISION_HRA,
    ...referralRoleGrants.ADMISION_HRA,
    { resource: 'digital_account', action: 'read_own' },
    { resource: 'session', action: 'manage_own' },
    { resource: 'hospital_record', action: 'link_account' },
    HOSPITAL_CREATE_MANUAL,
    HOSPITAL_LOOKUP,
    HOSPITAL_CORRECT,
    HOSPITAL_DNI_ADAPTER_LOOKUP,
    { resource: 'hra_establishment', action: 'read' },
    { resource: 'hra_catalog', action: 'read_active' },
  ],
  [RoleCode.ADMIN_SEGURIDAD]: [
    ...schedulingGrants.ADMIN_SEGURIDAD,
    { resource: 'digital_account', action: 'read_own' },
    { resource: 'digital_account', action: 'manage_status' },
    { resource: 'session', action: 'manage_own' },
    { resource: 'role_assignment', action: 'manage' },
    { resource: 'mfa', action: 'reset_other' },
    { resource: 'security_audit', action: 'read' },
    { resource: 'hospital_record', action: 'link_account' },
    { resource: 'hra_establishment', action: 'read' },
    { resource: 'hra_establishment', action: 'manage' },
    { resource: 'hra_catalog', action: 'read_active' },
    { resource: 'hra_catalog', action: 'manage' },
  ],
};

export const SYNTHETIC_HRA_ESTABLISHMENT = {
  singletonKey: 1,
  institutionalCode: 'HRA-SYN-EST-01',
  name: 'Hospital Regional de Ayacucho (Entorno Sintético)',
  address: 'Av. Independencia Sintética 100, Ayacucho',
  contactChannel: 'contacto.hra@synthetic.hra.local',
  generalHours: 'Lunes a Sábado 07:00 - 19:00 (Referencial Sintético)',
  operationalStatus: EstablishmentOperationalStatus.OPERATIONAL,
  isSynthetic: true,
} as const;

export const SYNTHETIC_SPECIALTIES = [
  {
    code: 'MED-GEN',
    name: 'Medicina General Sintética',
    description: 'Atención ambulatoria administrativa de medicina general sintética.',
    isSynthetic: true,
  },
  {
    code: 'PED-GEN',
    name: 'Pediatría Sintética',
    description: 'Atención ambulatoria administrativa de pediatría sintética.',
    isSynthetic: true,
  },
  {
    code: 'GIN-OBS',
    name: 'Ginecología y Obstetricia Sintética',
    description: 'Atención ambulatoria administrativa de ginecología sintética.',
    isSynthetic: true,
  },
] as const;

export const SYNTHETIC_CONSULTATION_ROOMS = [
  {
    specialtyCode: 'MED-GEN',
    code: 'CONS-101',
    name: 'Consultorio Sintético 101',
    internalLocation: 'Pabellón A - Piso 1 - Ambiente 101',
    isSynthetic: true,
  },
  {
    specialtyCode: 'MED-GEN',
    code: 'CONS-102',
    name: 'Consultorio Sintético 102',
    internalLocation: 'Pabellón A - Piso 1 - Ambiente 102',
    isSynthetic: true,
  },
  {
    specialtyCode: 'PED-GEN',
    code: 'CONS-201',
    name: 'Consultorio Sintético 201',
    internalLocation: 'Pabellón B - Piso 2 - Ambiente 201',
    isSynthetic: true,
  },
] as const;

export const SYNTHETIC_HOSPITAL_RECORDS = [
  {
    syntheticDni: '90000001',
    hraHistoryCode: 'HRA-SYN-0001',
    fullName: 'Persona Sintética Uno HRA',
    isSynthetic: true,
  },
  {
    syntheticDni: '90000002',
    hraHistoryCode: 'HRA-SYN-0002',
    fullName: 'Persona Sintética Dos HRA',
    isSynthetic: true,
  },
  {
    syntheticDni: '90000003',
    hraHistoryCode: 'HRA-SYN-0003',
    fullName: 'Persona Sintética Tres HRA',
    isSynthetic: true,
  },
] as const;

const SYNTHETIC_DNI_PATTERN = /^9\d{7}$/;
const SYNTHETIC_HISTORY_PATTERN = /^HRA-SYN-\d{4,}$/;
const SYNTHETIC_ESTABLISHMENT_CODE_PATTERN = /^HRA-SYN-[A-Z0-9-]{2,24}$/;

function normalizeSeedCode(raw: string): string {
  return raw.trim().toUpperCase();
}

function normalizeSeedName(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ').toLowerCase();
}

export async function seedSyntheticData(
  prisma: PrismaClient,
  options: { historicalCatalogsOnly?: boolean } = {},
): Promise<void> {
  if (
    !SYNTHETIC_HRA_ESTABLISHMENT.isSynthetic ||
    !SYNTHETIC_ESTABLISHMENT_CODE_PATTERN.test(SYNTHETIC_HRA_ESTABLISHMENT.institutionalCode)
  ) {
    throw new Error(
      `Establecimiento rechazado por política de datos sintéticos (FR-014): ${SYNTHETIC_HRA_ESTABLISHMENT.institutionalCode}`,
    );
  }

  for (const record of SYNTHETIC_HOSPITAL_RECORDS) {
    if (
      !record.isSynthetic ||
      !SYNTHETIC_DNI_PATTERN.test(record.syntheticDni) ||
      !SYNTHETIC_HISTORY_PATTERN.test(record.hraHistoryCode)
    ) {
      throw new Error(
        `Registro rechazado por política de datos sintéticos (FR-016): ${record.hraHistoryCode}`,
      );
    }
  }

  await prisma.$transaction(async (tx) => {
    const roleIds = new Map<RoleCode, string>();
    for (const role of HRA_ROLES) {
      const saved = await tx.role.upsert({
        where: { code: role.code },
        update: {
          description: role.description,
          isPrivileged: role.isPrivileged,
        },
        create: role,
      });
      roleIds.set(saved.code, saved.id);
    }

    const [{ has_portal_schema }] = await tx.$queryRaw<[{ has_portal_schema: boolean }]>`
      SELECT EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'hospital_records'
          AND column_name = 'data_source'
      ) AS has_portal_schema
    `;

    const schedulingPermissions = new Set<string>(
      Object.values(schedulingGrants)
        .flat()
        .map(({ resource, action }) => resource + ':' + action),
    );
    const [{ has_notification_schema }] = await tx.$queryRaw<
      [{ has_notification_schema: boolean }]
    >`
      SELECT to_regclass('public.notification_mechanism_states') IS NOT NULL AS has_notification_schema
    `;
    if (has_notification_schema) {
      await tx.notificationMechanismState.upsert({
        where: { id: 1 },
        create: { id: 1, enabled: false, activatedFrom: null, codeContractVersion: 'spec007/v1' },
        update: {},
      });
    }
    const portalPermissions = new Set<string>([
      `${NOTIFICATION_CONSENT_READ_OWN.resource}:${NOTIFICATION_CONSENT_READ_OWN.action}`,
      `${NOTIFICATION_CONSENT_MANAGE_OWN.resource}:${NOTIFICATION_CONSENT_MANAGE_OWN.action}`,
      `${HOSPITAL_CREATE_MANUAL.resource}:${HOSPITAL_CREATE_MANUAL.action}`,
      `${HOSPITAL_LOOKUP.resource}:${HOSPITAL_LOOKUP.action}`,
      `${HOSPITAL_CORRECT.resource}:${HOSPITAL_CORRECT.action}`,
    ]);
    function includePermission(permission: { resource: string; action: string }) {
      if (
        permission.resource === 'administrative_notification' &&
        (!has_notification_schema || options.historicalCatalogsOnly)
      )
        return false;
      const pair = permission.resource + ':' + permission.action;
      if (!has_portal_schema && portalPermissions.has(pair)) {
        return false;
      }
      return (
        !options.historicalCatalogsOnly ||
        (!schedulingPermissions.has(pair) &&
          !portalPermissions.has(pair) &&
          permission.resource !== 'appointment' &&
          permission.resource !== 'referral')
      );
    }

    const filteredPermissions = HRA_PERMISSIONS.filter(includePermission);
    await tx.permission.createMany({
      data: filteredPermissions.map(({ resource, action }) => ({ resource, action })),
      skipDuplicates: true,
    });
    const allPermissions = await tx.permission.findMany({
      select: { id: true, resource: true, action: true },
    });
    const permissionIds = new Map<string, string>(
      allPermissions.map((saved) => [`${saved.resource}:${saved.action}`, saved.id]),
    );

    const rolePermissionRows: Array<{ roleId: string; permissionId: string }> = [];
    for (const [roleCode, permissions] of Object.entries(HRA_ROLE_PERMISSIONS) as Array<
      [RoleCode, ReadonlyArray<{ resource: string; action: string }>]
    >) {
      const roleId = roleIds.get(roleCode);
      if (!roleId) {
        throw new Error(`Rol no encontrado durante la semilla: ${roleCode}`);
      }
      for (const permission of permissions.filter(includePermission)) {
        const permissionId = permissionIds.get(`${permission.resource}:${permission.action}`);
        if (!permissionId) {
          throw new Error(
            `Permiso no encontrado durante la semilla: ${permission.resource}:${permission.action}`,
          );
        }
        rolePermissionRows.push({ roleId, permissionId });
      }
    }
    if (rolePermissionRows.length > 0) {
      await tx.rolePermission.createMany({
        data: rolePermissionRows,
        skipDuplicates: true,
      });
    }

    // Non-destructive, schema-aware insert: works on pre-0017 historical cuts and >= 0017
    // without overwriting administrative corrections, SIS coverage, provenance, or version.
    for (const record of SYNTHETIC_HOSPITAL_RECORDS) {
      if (has_portal_schema) {
        await tx.$executeRaw`
          INSERT INTO hospital_records (
            id,
            synthetic_dni,
            hra_history_code,
            full_name,
            is_synthetic,
            data_source
          )
          VALUES (
            ${randomUUID()}::uuid,
            ${record.syntheticDni},
            ${record.hraHistoryCode},
            ${record.fullName},
            true,
            'DEMO_SEED'::"HospitalRecordDataSource"
          )
          ON CONFLICT (synthetic_dni) DO NOTHING
        `;
      } else {
        await tx.$executeRaw`
          INSERT INTO hospital_records (
            id,
            synthetic_dni,
            hra_history_code,
            full_name,
            is_synthetic
          )
          VALUES (
            ${randomUUID()}::uuid,
            ${record.syntheticDni},
            ${record.hraHistoryCode},
            ${record.fullName},
            true
          )
          ON CONFLICT (synthetic_dni) DO NOTHING
        `;
      }
    }

    // Semillas de SPEC-002 estrictamente no destructivas (update: {}):
    // las ejecuciones repetidas jamás sobrescriben ediciones, desactivaciones ni cambios administrativos.
    const establishment = await tx.hraEstablishment.upsert({
      where: { singletonKey: 1 },
      update: {},
      create: SYNTHETIC_HRA_ESTABLISHMENT,
    });

    // Catalog seeds are installed atomically once. Rows cannot be physically deleted,
    // so an existing catalog stays initialized even after all editable fields change.
    // Serialize first-time seed runs on the singleton, without matching mutable names or codes.
    await tx.$queryRaw`SELECT id FROM hra_establishment WHERE id = ${establishment.id}::uuid FOR UPDATE`;
    if (!options.historicalCatalogsOnly)
      await seedSchedulingPolicy(tx, establishment.id, new Date());
    if (
      (await tx.specialty.count({ where: { establishmentId: establishment.id } })) > 0 ||
      (await tx.consultationRoom.count({ where: { establishmentId: establishment.id } })) > 0
    ) {
      return;
    }

    const specialtyIds = new Map<string, string>();
    for (const spec of SYNTHETIC_SPECIALTIES) {
      const saved = await tx.specialty.create({
        data: {
          ...spec,
          establishmentId: establishment.id,
          codeNormalized: normalizeSeedCode(spec.code),
          nameNormalized: normalizeSeedName(spec.name),
        },
        select: { id: true },
      });
      specialtyIds.set(spec.code, saved.id);
    }

    for (const { specialtyCode, ...room } of SYNTHETIC_CONSULTATION_ROOMS) {
      const specialtyId = specialtyIds.get(specialtyCode);
      if (!specialtyId) throw new Error('Consultorio semilla sin especialidad semilla.');
      await tx.consultationRoom.create({
        data: {
          ...room,
          establishmentId: establishment.id,
          specialtyId,
          codeNormalized: normalizeSeedCode(room.code),
          nameNormalized: normalizeSeedName(room.name),
        },
      });
    }
  });
}

export async function seedSyntheticReferralOrigins(prisma: PrismaClient) {
  await prisma.referralOrigin.createMany({
    data: [
      { code: 'SYN-ORIGIN-001', label: 'Establecimiento remitente simulado 1' },
      { code: 'SYN-ORIGIN-002', label: 'Establecimiento remitente simulado 2' },
    ],
    skipDuplicates: true,
  });
}

const isMainModule =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainModule) {
  const env = getEnv();
  const db = createDatabaseContext(env.DATABASE_URL);
  seedSyntheticData(db.prisma)
    .then(() => seedSyntheticReferralOrigins(db.prisma))
    .then(() => {
      console.log('Semillas sintéticas del HRA aplicadas de forma idempotente.');
    })
    .finally(async () => {
      await db.disconnect();
    });
}
