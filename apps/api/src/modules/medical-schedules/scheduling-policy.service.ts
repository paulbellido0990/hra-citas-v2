import { type Prisma } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import { dateText, dbDate, dbTime, fitsHeadroom, timeText } from './scheduling-time.js';
import { conflict, invalid, type policyInput } from './scheduling-validation.js';
import { suppressIneligibleSlots } from './availability.service.js';
import type { z } from 'zod';

const include = {
  shifts: { orderBy: { startLocal: 'asc' as const } },
  overrides: { orderBy: { localDate: 'asc' as const } },
};
export type Policy = Prisma.SchedulingPolicyRevisionGetPayload<{ include: typeof include }>;
type Input = z.infer<typeof policyInput>;
const mins = (str: string) => Number(str.slice(0, 2)) * 60 + Number(str.slice(3, 5));

export const demoPolicy = {
  zone: 'America/Lima',
  horizonDays: 30,
  slotMinutes: 20,
  weekdays: [1, 2, 3, 4, 5, 6],
  effectiveUntil: null,
  shifts: [
    { code: 'AM', startLocal: '08:00', endLocal: '12:00', maxCapacity: 12 },
    { code: 'PM', startLocal: '14:00', endLocal: '17:00', maxCapacity: 9 },
  ],
  overrides: [],
} satisfies Omit<Input, 'expectedVersion' | 'reasonCode'>;

export function validatePolicyShape(
  policy: Omit<Input, 'expectedVersion' | 'reasonCode'>,
  now: Date,
) {
  if (policy.effectiveUntil !== null && new Date(policy.effectiveUntil) <= now)
    invalid('La vigencia debe terminar en el futuro.');
  const ordered = [...policy.shifts].sort((a, b) => a.startLocal.localeCompare(b.startLocal));
  const codes = new Set<string>();
  let lastEnd = -1;
  for (const shift of ordered) {
    const start = mins(shift.startLocal),
      end = mins(shift.endLocal);
    if (
      codes.has(shift.code) ||
      end <= start ||
      start < lastEnd ||
      shift.maxCapacity > Math.floor((end - start) / policy.slotMinutes)
    ) {
      invalid('Revisa los intervalos y topes de los turnos.');
    }
    codes.add(shift.code);
    lastEnd = end;
  }
  const dates = new Set<string>();
  for (const exception of policy.overrides) {
    if (
      dates.has(exception.date) ||
      (exception.mode === 'OPEN' && exception.shiftCodes.some((code) => !codes.has(code)))
    ) {
      invalid('Revisa la fecha y los turnos de las excepciones.');
    }
    dates.add(exception.date);
  }
}

function recordData(
  establishmentId: string,
  version: number,
  now: Date,
  input: Omit<Input, 'reasonCode' | 'expectedVersion'>,
) {
  return {
    establishmentId,
    version,
    effectiveFrom: now,
    effectiveUntil: input.effectiveUntil === null ? null : new Date(input.effectiveUntil),
    zone: input.zone,
    horizonDays: input.horizonDays,
    slotMinutes: input.slotMinutes,
    weekdays: input.weekdays,
    shifts: {
      create: input.shifts.map((shift) => ({
        ...shift,
        startLocal: dbTime(shift.startLocal),
        endLocal: dbTime(shift.endLocal),
      })),
    },
    overrides: {
      create: input.overrides.map((rule) => ({
        localDate: dbDate(rule.date),
        mode: rule.mode,
        shiftCodes: rule.mode === 'OPEN' ? rule.shiftCodes : [],
      })),
    },
  } satisfies Prisma.SchedulingPolicyRevisionUncheckedCreateInput;
}

export async function seedSchedulingPolicy(
  tx: Prisma.TransactionClient,
  establishmentId: string,
  now: Date,
) {
  if (await tx.schedulingPolicyRevision.count({ where: { establishmentId } })) return;
  await tx.schedulingPolicyRevision.create({
    data: recordData(establishmentId, 1, now, demoPolicy),
  });
}
export async function latestPolicy(tx: Prisma.TransactionClient) {
  const policy = await tx.schedulingPolicyRevision.findFirst({
    orderBy: { version: 'desc' },
    include,
  });
  if (!policy) throw new HttpError(503, 'POLICY_UNAVAILABLE', 'No hay parámetros de programación.');
  return policy;
}

export async function activePolicy(tx: Prisma.TransactionClient, now: Date) {
  const policy = await tx.schedulingPolicyRevision.findFirst({
    where: {
      effectiveFrom: { lte: now },
      OR: [{ effectiveUntil: null }, { effectiveUntil: { gt: now } }],
    },
    include,
  });
  if (!policy)
    throw new HttpError(503, 'POLICY_UNAVAILABLE', 'No hay parámetros de programación vigentes.');
  return policy;
}
function overrideDto(rule: Policy['overrides'][number]) {
  return rule.mode === 'CLOSED'
    ? { date: dateText(rule.localDate), mode: rule.mode }
    : { date: dateText(rule.localDate), mode: rule.mode, shiftCodes: rule.shiftCodes };
}
export function policyDto(policy: Policy, date?: string) {
  const common = {
    version: policy.version,
    zone: policy.zone,
    effectiveFrom: policy.effectiveFrom.toISOString(),
    effectiveUntil: policy.effectiveUntil?.toISOString() ?? null,
    horizonDays: policy.horizonDays,
    slotMinutes: policy.slotMinutes,
    weekdays: policy.weekdays,
    shifts: policy.shifts.map((s) => ({
      code: s.code,
      startLocal: timeText(s.startLocal),
      endLocal: timeText(s.endLocal),
      maxCapacity: s.maxCapacity,
    })),
  };
  if (date) {
    const override = policy.overrides.find((o) => dateText(o.localDate) === date);
    return { ...common, date, override: override ? overrideDto(override) : null };
  }
  return { ...common, id: policy.id, overrides: policy.overrides.map(overrideDto) };
}
export async function updatePolicy(
  tx: Prisma.TransactionClient,
  establishmentId: string,
  now: Date,
  input: Input,
) {
  validatePolicyShape(input, now);
  const previous = await tx.schedulingPolicyRevision.findFirst({
    where: { establishmentId },
    orderBy: { version: 'desc' },
  });
  if (!previous) throw new HttpError(503, 'POLICY_UNAVAILABLE', 'No existe una política inicial.');
  if (previous.version !== input.expectedVersion || previous.effectiveFrom >= now)
    conflict('STALE_VERSION', 'Consulta la política más reciente.');
  await suppressIneligibleSlots(tx, now, 'POLICY_INELIGIBLE');
  if (!previous.effectiveUntil || previous.effectiveUntil > now) {
    await tx.schedulingPolicyRevision.update({
      where: { id: previous.id },
      data: { effectiveUntil: now },
    });
  }
  const current = await tx.schedulingPolicyRevision.create({
    data: recordData(establishmentId, previous.version + 1, now, input),
    include,
  });
  await suppressIneligibleSlots(tx, now, 'POLICY_INELIGIBLE');
  return {
    body: policyDto(current),
    targetId: current.id,
    metadata: { policyBeforeId: previous.id, policyAfterId: current.id },
  };
}
export function applicableShift(
  policy: Policy,
  input: { date: string; shiftCode: string; startLocal: string; endLocal: string },
  now: Date,
) {
  if (!fitsHeadroom(now, input.date, policy.horizonDays))
    conflict('OUTSIDE_POLICY', 'La fecha queda fuera del horizonte vigente.');
  const override = policy.overrides.find((o) => dateText(o.localDate) === input.date);
  const day = dbDate(input.date).getUTCDay() || 7;
  const open = override
    ? override.mode === 'OPEN' && override.shiftCodes.includes(input.shiftCode)
    : policy.weekdays.includes(day);
  const shift = policy.shifts.find((s) => s.code === input.shiftCode);
  if (
    !open ||
    !shift ||
    input.startLocal < timeText(shift.startLocal) ||
    input.endLocal > timeText(shift.endLocal)
  ) {
    return conflict('OUTSIDE_POLICY', 'El turno no cubre el horario solicitado.');
  }
  return shift;
}
