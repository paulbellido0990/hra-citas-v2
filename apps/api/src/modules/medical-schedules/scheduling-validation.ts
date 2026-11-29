import { z } from 'zod';
import { HttpError } from '../../shared/http/errors.js';
import {
  normalizeDisplayText,
  hasControlCharacters,
  catalogCodeSchema,
} from '../catalogs/catalog-validation.js';

const uuid = z.uuid().transform((value) => value.toLowerCase());
const date = z.iso.date();
const hour = z.string().regex(/^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/);
const interval = { date, startLocal: hour, endLocal: hour };
const normalizedName = z
  .string()
  .max(120)
  .refine((value) => !hasControlCharacters(value))
  .transform(normalizeDisplayText)
  .refine((value) => value.length >= 3);
export const reasonCode = z.enum([
  'DEMO_CONFIGURATION',
  'ABSENCE',
  'RESOURCE_UNAVAILABLE',
  'CAPACITY_ADJUSTMENT',
  'SCHEDULE_CORRECTION',
  'OTHER_ADMINISTRATIVE',
]);
const expectedVersion = z.number().int().min(1).max(2_147_483_647);
const count = z.number().int().min(0).max(1_440);
const reason = { reasonCode };
const shiftCode = z
  .string()
  .min(1)
  .max(16)
  .regex(/^[A-Z0-9_-]+$/);
const assignment = {
  ...interval,
  shiftCode,
  physicianId: uuid,
  specialtyId: uuid,
  roomId: uuid,
};
const unique = (items: readonly (string | number)[]) => new Set(items).size === items.length;
export const physicianInput = z.strictObject({
  code: catalogCodeSchema,
  displayName: normalizedName,
  specialtyIds: z.array(uuid).refine(unique),
});
export const physicianChange = physicianInput.extend({
  expectedVersion,
  isActive: z.boolean(),
  ...reason,
});
export const availabilityInput = z.strictObject({
  expectedVersion,
  windows: z.array(z.strictObject(interval)),
  ...reason,
});
export const scheduleInput = z.strictObject({ ...assignment, capacity: count });
export const scheduleEdit = z.strictObject({
  ...assignment,
  expectedVersion,
  capacity: count.optional(),
  ...reason,
});
export const transition = z.strictObject({ expectedVersion, ...reason });
export const exceptionInput = z.strictObject({
  ...interval,
  targetType: z.enum(['SCHEDULE', 'PHYSICIAN', 'ROOM']),
  targetId: uuid,
  ...reason,
});
export const exceptionEnd = z.strictObject(reason);
const shift = z.strictObject({
  code: shiftCode,
  startLocal: hour,
  endLocal: hour,
  maxCapacity: count,
});
const override = z.discriminatedUnion('mode', [
  z.strictObject({ date, mode: z.literal('CLOSED') }),
  z.strictObject({
    date,
    mode: z.literal('OPEN'),
    shiftCodes: z.array(shiftCode).min(1).refine(unique),
  }),
]);
export const policyInput = z.strictObject({
  expectedVersion,
  ...reason,
  zone: z.literal('America/Lima'),
  horizonDays: z.number().int().min(1).max(3650),
  slotMinutes: z.number().int().min(1).max(1440),
  weekdays: z.array(z.number().int().min(1).max(7)).min(1).refine(unique),
  effectiveUntil: z.iso.datetime({ offset: true }).nullable(),
  shifts: z.array(shift).min(1),
  overrides: z.array(override),
});
export const policyQuery = z
  .strictObject({ view: z.enum(['full', 'preparation']).default('full'), date: date.optional() })
  .refine((query) => (query.view === 'preparation' ? !!query.date : query.date === undefined));
const limit = z
  .string()
  .regex(/^(?:[1-9]\d?|100)$/)
  .transform(Number)
  .optional()
  .default(20);
export const listQuery = z.strictObject({ cursor: uuid.optional(), limit });
export const scheduleQuery = listQuery.extend({ date: date.optional() });
export const offerQuery = z.strictObject({
  cursor: z.string().min(1).max(1024).optional(),
  limit,
  date: date.optional(),
  physicianId: uuid.optional(),
  specialtyId: uuid.optional(),
});
export const resourceId = uuid;

export function invalid(message = 'Revisa los datos de programación del HRA.'): never {
  throw new HttpError(400, 'VALIDATION_ERROR', message);
}

export function conflict(code: string, message: string): never {
  throw new HttpError(409, code, message);
}

export function missing(): never {
  throw new HttpError(404, 'SCHEDULING_NOT_FOUND', 'El recurso de programación no existe.');
}
