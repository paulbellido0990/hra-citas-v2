import { describe, expect, it } from 'vitest';
import { HRA_ROLE_PERMISSIONS } from '../../prisma/seeds/synthetic.seed.js';
import {
  CATALOG_MANAGE,
  CATALOG_READ_ACTIVE,
  ESTABLISHMENT_MANAGE,
  ESTABLISHMENT_READ,
  hasHraPermission,
} from '../../src/modules/access-control/rbac-policy.js';
import {
  createConsultationRoomSchema,
  createSpecialtySchema,
  normalizeCatalogCode,
  normalizeCatalogName,
  parseCatalogInput,
  updateEstablishmentSchema,
  updateSpecialtySchema,
} from '../../src/modules/catalogs/catalog-validation.js';

describe('SPEC-002 catalog validation, normalization & RBAC matrix (T004)', () => {
  it('normalizes codes before validating canonical pattern (C1) and collapses whitespace in names', () => {
    expect(normalizeCatalogCode('  card-01  ')).toBe('CARD-01');
    expect(normalizeCatalogName('  Cardiología   General  ')).toEqual({
      display: 'Cardiología General',
      normalized: 'cardiología general',
    });

    const parsed = parseCatalogInput(createSpecialtySchema, {
      code: '  card_01 ',
      name: '  Cardiología   Sintética  ',
      description: '   ',
    });
    expect(parsed).toEqual({
      code: 'CARD_01',
      name: 'Cardiología Sintética',
      description: null,
    });
  });

  it('rejects control characters, invalid codes, empty updates, and unknown fields', () => {
    expect(() =>
      parseCatalogInput(createSpecialtySchema, {
        code: 'A',
        name: 'Nombre Válido',
      }),
    ).toThrow(/Revisa los datos/);

    expect(() =>
      parseCatalogInput(createSpecialtySchema, {
        code: 'CARD 01',
        name: 'Nombre Válido',
      }),
    ).toThrow(/Revisa los datos/);

    expect(() =>
      parseCatalogInput(createSpecialtySchema, {
        code: 'CARD-01',
        name: 'Cardiología\r\nInyectada',
      }),
    ).toThrow(/Revisa los datos/);

    expect(() =>
      parseCatalogInput(createSpecialtySchema, {
        code: 'CARD-01',
        name: 'Cardiología Sintética',
        extraField: 'prohibido',
      }),
    ).toThrow(/Revisa los datos/);

    expect(() => parseCatalogInput(updateSpecialtySchema, {})).toThrow(/Revisa los datos/);

    expect(() =>
      parseCatalogInput(updateEstablishmentSchema, {
        institutionalCode: 'NO-EDITABLE',
        name: 'Hospital Sintético',
        address: 'Av. Sintética 100',
        contactChannel: 'contacto@synthetic.hra.local',
        generalHours: 'Lunes a Viernes 08:00 - 16:00',
        operationalStatus: 'OPERATIONAL',
      }),
    ).toThrow(/Revisa los datos/);

    expect(() =>
      parseCatalogInput(createConsultationRoomSchema, {
        specialtyId: 'not-a-uuid',
        code: 'CONS-101',
        name: 'Consultorio 101',
        internalLocation: 'Piso 1',
      }),
    ).toThrow(/Revisa los datos/);
  });

  it('enforces minimum-privilege SPEC-002 RBAC matrix across PACIENTE, ADMISION_HRA, and ADMIN_SEGURIDAD', () => {
    for (const role of ['PACIENTE', 'ADMISION_HRA', 'ADMIN_SEGURIDAD'] as const) {
      expect(
        hasHraPermission(
          HRA_ROLE_PERMISSIONS[role],
          ESTABLISHMENT_READ.resource,
          ESTABLISHMENT_READ.action,
        ),
      ).toBe(true);
      expect(
        hasHraPermission(
          HRA_ROLE_PERMISSIONS[role],
          CATALOG_READ_ACTIVE.resource,
          CATALOG_READ_ACTIVE.action,
        ),
      ).toBe(true);
    }

    for (const role of ['PACIENTE', 'ADMISION_HRA'] as const) {
      expect(
        hasHraPermission(
          HRA_ROLE_PERMISSIONS[role],
          ESTABLISHMENT_MANAGE.resource,
          ESTABLISHMENT_MANAGE.action,
        ),
      ).toBe(false);
      expect(
        hasHraPermission(
          HRA_ROLE_PERMISSIONS[role],
          CATALOG_MANAGE.resource,
          CATALOG_MANAGE.action,
        ),
      ).toBe(false);
    }

    expect(
      hasHraPermission(
        HRA_ROLE_PERMISSIONS.ADMIN_SEGURIDAD,
        ESTABLISHMENT_MANAGE.resource,
        ESTABLISHMENT_MANAGE.action,
      ),
    ).toBe(true);
    expect(
      hasHraPermission(
        HRA_ROLE_PERMISSIONS.ADMIN_SEGURIDAD,
        CATALOG_MANAGE.resource,
        CATALOG_MANAGE.action,
      ),
    ).toBe(true);
  });
});
