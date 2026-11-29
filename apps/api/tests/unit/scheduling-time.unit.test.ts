import { expect, it } from 'vitest';
import {
  localInterval,
  fitsHeadroom,
  covers,
} from '../../src/modules/medical-schedules/scheduling-time.js';
import { validatePolicyShape } from '../../src/modules/medical-schedules/scheduling-policy.service.js';

const base = {
  zone: 'America/Lima' as const,
  expectedVersion: 1,
  reasonCode: 'DEMO_CONFIGURATION' as const,
  effectiveUntil: null,
  horizonDays: 30,
  slotMinutes: 20,
  weekdays: [1, 2, 3, 4, 5, 6],
  shifts: [
    { code: 'AM', startLocal: '08:00', endLocal: '12:00', maxCapacity: 12 },
    { code: 'PM', startLocal: '14:00', endLocal: '17:00', maxCapacity: 9 },
  ],
  overrides: [],
};
it('uses Lima calendar boundaries and excludes the first day outside the horizon', () => {
  const now = new Date('2026-12-01T03:59:59Z');
  expect(fitsHeadroom(now, '2026-11-30', 30)).toBe(true);
  expect(fitsHeadroom(now, '2026-12-29', 30)).toBe(true);
  expect(fitsHeadroom(now, '2026-12-30', 30)).toBe(false);
  const a = localInterval({ date: '2026-12-01', startLocal: '08:00', endLocal: '09:00' });
  const b = localInterval({ date: '2026-12-01', startLocal: '09:00', endLocal: '10:00' });
  expect(a.startsAt.toISOString()).toBe('2026-12-01T13:00:00.000Z');
  expect(covers([a, b], a.startsAt, b.endsAt)).toBe(true);
  expect(covers([b], a.startsAt, b.endsAt)).toBe(false);
  expect(() =>
    localInterval({ date: '2026-12-01', startLocal: '22:00', endLocal: '01:00' }),
  ).toThrow();
});
it('validates duration and capacity, rejects overlapping windows and invalid effective ends', () => {
  const now = new Date('2026-12-01T03:59:59Z');
  expect(() => validatePolicyShape(base, now)).not.toThrow();
  expect(() =>
    validatePolicyShape({ ...base, shifts: [{ ...base.shifts[0]!, maxCapacity: 13 }] }, now),
  ).toThrow();
  expect(() =>
    validatePolicyShape(
      {
        ...base,
        shifts: [
          base.shifts[0]!,
          { code: 'X', startLocal: '11:00', endLocal: '13:00', maxCapacity: 1 },
        ],
      },
      now,
    ),
  ).toThrow();
  expect(() => validatePolicyShape({ ...base, effectiveUntil: now.toISOString() }, now)).toThrow();
});
