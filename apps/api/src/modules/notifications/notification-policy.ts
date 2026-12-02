import type {
  NotificationAcceptanceCertainty,
  NotificationType,
} from '../../generated/prisma/client.js';

export type NotificationWindow = { eligibleAt: Date; expiresAt: Date };
const hour = 3_600_000;

export function notificationWindow(
  kind: NotificationType,
  eventAt: Date,
  startsAt: Date,
  assignmentRecordedAt: Date,
): NotificationWindow | null {
  const e = eventAt.getTime(),
    t = startsAt.getTime(),
    a = assignmentRecordedAt.getTime();
  if (![e, t, a].every(Number.isFinite)) throw new Error('Invalid notification source time.');
  if (kind === 'REMINDER') {
    if (t - a < 24 * hour) return null;
    return { eligibleAt: new Date(t - 24 * hour), expiresAt: new Date(t - 2 * hour) };
  }
  return { eligibleAt: new Date(e), expiresAt: new Date(Math.min(e + 24 * hour, t)) };
}

export function isWithinNotificationWindow(now: Date, window: NotificationWindow) {
  return now.getTime() >= window.eligibleAt.getTime() && now.getTime() < window.expiresAt.getTime();
}

/** Caller must prove terminal resource outcome; never use an absent row from a live R. */
export function nextNotificationRetry(
  budgetUsed: number,
  observedFailureAt: Date,
  acceptance: NotificationAcceptanceCertainty,
  transient: boolean,
): Date | null {
  if (
    acceptance !== 'NOT_COMMITTED' ||
    !transient ||
    ![1, 2].includes(budgetUsed) ||
    !Number.isFinite(observedFailureAt.getTime())
  )
    return null;
  return new Date(observedFailureAt.getTime() + (budgetUsed === 1 ? 60_000 : 300_000));
}
