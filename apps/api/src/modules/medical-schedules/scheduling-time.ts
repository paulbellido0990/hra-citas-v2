import { invalid } from './scheduling-validation.js';

export const schedulingZone = 'America/Lima';
const civil = new Intl.DateTimeFormat('en-CA', {
  timeZone: schedulingZone,
  calendar: 'gregory',
  numberingSystem: 'latn',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function parts(value: Date) {
  return Object.fromEntries(civil.formatToParts(value).map(({ type, value }) => [type, value]));
}
export function civilDate(value: Date) {
  const p = parts(value);
  return [p.year, p.month, p.day].join('-');
}
export const dbDate = (value: string) => new Date(value + 'T00:00:00Z');
export const dateText = (value: Date) => value.toISOString().slice(0, 10);
export const dbTime = (value: string) => new Date('1970-01-01T' + value + ':00Z');
export const timeText = (value: Date) => value.toISOString().slice(11, 16);

export function addCivilDays(date: string, days: number) {
  const result = dbDate(date);
  result.setUTCDate(result.getUTCDate() + days);
  return dateText(result);
}
export function localInstant(date: string, time: string) {
  const wall = Date.parse(date + 'T' + time + ':00Z');
  if (!Number.isFinite(wall)) return invalid();
  let instant = new Date(wall);
  for (let attempt = 0; attempt < 2; attempt++) {
    const p = parts(instant);
    const shown = Date.parse(
      [p.year, p.month, p.day].join('-') + 'T' + [p.hour, p.minute, p.second].join(':') + 'Z',
    );
    if (wall === shown) return instant;
    instant = new Date(instant.getTime() + wall - shown);
  }
  return invalid('El horario local indicado no existe.');
}
export function localInterval(input: { date: string; startLocal: string; endLocal: string }) {
  const startsAt = localInstant(input.date, input.startLocal);
  const endsAt = localInstant(input.date, input.endLocal);
  if (endsAt <= startsAt)
    return invalid('El final debe ser posterior al inicio en la misma fecha.');
  return { startsAt, endsAt };
}
export function fitsHeadroom(now: Date, date: string, horizonDays: number) {
  const today = civilDate(now);
  return date >= today && date < addCivilDays(today, horizonDays);
}
export function covers(
  windows: ReadonlyArray<{ startsAt: Date; endsAt: Date }>,
  from: Date,
  until: Date,
) {
  let covered = from.getTime();
  for (const window of [...windows].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime())) {
    if (window.startsAt.getTime() > covered) break;
    covered = Math.max(covered, window.endsAt.getTime());
    if (covered >= until.getTime()) return true;
  }
  return false;
}

export function localTime(value: Date) {
  const p = parts(value);
  return p.hour + ':' + p.minute;
}
