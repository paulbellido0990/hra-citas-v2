import { z } from 'zod';
import { EstablishmentOperationalStatus } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';

// Caracteres de control ASCII (0x00–0x1F y 0x7F) prohibidos en campos textuales.
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/;
export const CANONICAL_CATALOG_CODE_PATTERN = /^[A-Z0-9][A-Z0-9_-]{1,31}$/;

export function hasControlCharacters(value: string): boolean {
  return CONTROL_CHAR_PATTERN.test(value);
}

export function normalizeDisplayText(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ');
}

export function normalizeCatalogCode(raw: string): string {
  return raw.trim().toUpperCase();
}

export function normalizeCatalogName(raw: string): { display: string; normalized: string } {
  const display = normalizeDisplayText(raw);
  return {
    display,
    normalized: display.toLowerCase(),
  };
}

function safeTextField(min: number, max: number) {
  return z
    .string()
    .refine((value) => !hasControlCharacters(value), 'No se permiten caracteres de control.')
    .transform((value) => normalizeDisplayText(value))
    .refine((value) => value.length >= min && value.length <= max, {
      message: `Debe tener entre ${min} y ${max} caracteres.`,
    });
}

// Precisión C1: normaliza trim().toUpperCase() antes de validar el patrón canónico
// respetando los límites contractuales (minLength 2, maxLength 32).
export const catalogCodeSchema = z
  .string()
  .min(2)
  .max(32)
  .refine((value) => !hasControlCharacters(value), 'No se permiten caracteres de control.')
  .transform((value) => normalizeCatalogCode(value))
  .refine((value) => CANONICAL_CATALOG_CODE_PATTERN.test(value), {
    message: 'El código debe contener entre 2 y 32 caracteres alfanuméricos, guiones o guion bajo.',
  });

export const catalogNameSchema = safeTextField(3, 120);

export const catalogDescriptionSchema = z
  .union([
    z
      .string()
      .refine((value) => !hasControlCharacters(value), 'No se permiten caracteres de control.')
      .transform((value) => {
        const cleaned = normalizeDisplayText(value);
        return cleaned.length === 0 ? null : cleaned;
      })
      .refine((value) => value === null || value.length <= 300, {
        message: 'La descripción no puede superar los 300 caracteres.',
      }),
    z.null(),
  ])
  .optional();

export const catalogUuidSchema = z.uuid().transform((value) => value.toLowerCase());

// NANPA reserves 555-0100 through 555-0199 as non-working fictional numbers.
const syntheticPhone = /^\+1[ -]?[2-9]\d{2}[ -]?555[ -]?01\d{2}$/;
const syntheticEmail = z
  .email()
  .refine((value) => /@(?:[^@.]+\.)*synthetic\.hra\.local$/i.test(value));

export const updateEstablishmentSchema = z.strictObject({
  name: safeTextField(3, 160),
  address: safeTextField(5, 255),
  contactChannel: safeTextField(5, 160).refine(
    (value) => syntheticEmail.safeParse(value).success || syntheticPhone.test(value),
    'Usa un correo institucional sintético o un número reservado para ficción.',
  ),
  generalHours: safeTextField(5, 160),
  operationalStatus: z.enum(EstablishmentOperationalStatus),
});

export const createSpecialtySchema = z.strictObject({
  code: catalogCodeSchema,
  name: catalogNameSchema,
  description: catalogDescriptionSchema,
});

export const updateSpecialtySchema = z
  .strictObject({
    code: catalogCodeSchema.optional(),
    name: catalogNameSchema.optional(),
    description: catalogDescriptionSchema,
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Debe proporcionar al menos un campo para actualizar.',
  });

export const createConsultationRoomSchema = z.strictObject({
  specialtyId: catalogUuidSchema,
  code: catalogCodeSchema,
  name: catalogNameSchema,
  internalLocation: safeTextField(3, 160),
});

export const updateConsultationRoomSchema = z
  .strictObject({
    specialtyId: catalogUuidSchema.optional(),
    code: catalogCodeSchema.optional(),
    name: catalogNameSchema.optional(),
    internalLocation: safeTextField(3, 160).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Debe proporcionar al menos un campo para actualizar.',
  });

const limitQuerySchema = z
  .string()
  .regex(/^(?:[1-9]\d?|100)$/)
  .transform(Number)
  .optional();

const searchQuerySchema = z
  .string()
  .refine((value) => !hasControlCharacters(value), 'No se permiten caracteres de control.')
  .transform((value) => normalizeDisplayText(value))
  .refine((value) => value.length >= 1 && value.length <= 80, {
    message: 'El término de búsqueda debe tener entre 1 y 80 caracteres.',
  })
  .optional();

export const activeSpecialtiesQuerySchema = z.strictObject({
  search: searchQuerySchema,
  cursor: catalogUuidSchema.optional(),
  limit: limitQuerySchema,
});

export const adminSpecialtiesQuerySchema = z.strictObject({
  status: z.enum(['ALL', 'ACTIVE', 'INACTIVE']).optional(),
  search: searchQuerySchema,
  cursor: catalogUuidSchema.optional(),
  limit: limitQuerySchema,
});

export const activeRoomsQuerySchema = z.strictObject({
  specialtyId: catalogUuidSchema.optional(),
  search: searchQuerySchema,
  cursor: catalogUuidSchema.optional(),
  limit: limitQuerySchema,
});

export const adminRoomsQuerySchema = z.strictObject({
  specialtyId: catalogUuidSchema.optional(),
  status: z.enum(['ALL', 'ACTIVE', 'INACTIVE']).optional(),
  search: searchQuerySchema,
  cursor: catalogUuidSchema.optional(),
  limit: limitQuerySchema,
});

export function parseCatalogInput<T>(schema: z.ZodType<T>, raw: unknown): T {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new HttpError(
      400,
      'VALIDATION_ERROR',
      'Revisa los datos proporcionados para el catálogo.',
    );
  }
  return parsed.data;
}

export type UpdateEstablishmentInput = z.infer<typeof updateEstablishmentSchema>;
export type CreateSpecialtyInput = z.infer<typeof createSpecialtySchema>;
export type UpdateSpecialtyInput = z.infer<typeof updateSpecialtySchema>;
export type CreateConsultationRoomInput = z.infer<typeof createConsultationRoomSchema>;
export type UpdateConsultationRoomInput = z.infer<typeof updateConsultationRoomSchema>;
export type ActiveSpecialtiesQuery = z.infer<typeof activeSpecialtiesQuerySchema>;
export type AdminSpecialtiesQuery = z.infer<typeof adminSpecialtiesQuerySchema>;
export type ActiveRoomsQuery = z.infer<typeof activeRoomsQuerySchema>;
export type AdminRoomsQuery = z.infer<typeof adminRoomsQuerySchema>;
