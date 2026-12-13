import { admissionForPrisma } from '../../shared/db/prisma.js';
import {
  Prisma,
  type NotificationReason,
  type NotificationState,
  type NotificationType,
  type PrismaClient,
} from '../../generated/prisma/client.js';
import type { ContactDeliveryPort } from '../../shared/delivery/contact-delivery.js';
import type { DemoMailCaptureRepository } from './demo-mail-capture.repository.js';
import {
  NotificationResourceFailure,
  type NotificationAttemptService,
} from './notification-attempt.service.js';
import type { NotificationEvidenceRepository } from './notification-evidence.repository.js';
import { composeNotification } from './notification-message.js';
import type { NotificationRecoveryService } from './notification-recovery.service.js';
import type { NotificationResourceSession } from './notification-resource-session.js';

export type DispatchOutcome =
  | { status: 'ACCEPTED'; captureId?: string }
  | { status: 'NOT_FOUND' | 'NOT_DUE' | 'LIVE_RESOURCE' | 'UNCERTAIN' }
  | { status: 'TERMINAL'; state: NotificationState; reason: NotificationReason }
  | {
      status: Exclude<NotificationState, 'ACCEPTED' | 'UNCERTAIN'>;
      reason: NotificationReason;
    };

type TestOptions = {
  url: string;
  useResourceClock?: boolean;
  beforeMaterialize?: (r: NotificationResourceSession) => Promise<void>;
};

/** Coordinates R/P, authoritative recovery, 3-slot irreversible budget and 1/5 min retry waits. */
export class NotificationDispatchService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly attempts: NotificationAttemptService,
    private readonly captures: DemoMailCaptureRepository,
    private readonly recovery: NotificationRecoveryService,
    private readonly webBaseUrl: string,
    private readonly test?: TestOptions,
    private readonly evidence?: NotificationEvidenceRepository,
    private readonly mailDelivery?: {
      mode: 'synthetic' | 'smtp';
      fromAddress: string;
      port: ContactDeliveryPort;
    },
  ) {
    if (test) {
      const url = new URL(test.url);
      if (
        (process.env.NODE_ENV !== 'test' && process.env.TEST_WORKER_INDEX === undefined) ||
        !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
        url.search !== '' ||
        !/^\/hra_test_appointments_[a-f0-9]{32}$/.test(url.pathname)
      )
        throw new Error('Dispatch TEST hooks require an isolated local TEST database.');
    }
  }

  async processNotification(notificationId: string): Promise<DispatchOutcome> {
    const resources = admissionForPrisma(this.prisma)?.resources;
    const work = () => this.processNotificationAdmitted(notificationId);
    return resources ? resources.scope('background', work) : work();
  }

  private async processNotificationAdmitted(notificationId: string): Promise<DispatchOutcome> {
    const clockRaw = Prisma.raw(
      this.test?.useResourceClock ? 'spec007_test_now()' : 'clock_timestamp()',
    );
    const [notice] = await this.prisma.$queryRaw<
      {
        id: string;
        type: NotificationType;
        state: NotificationState;
        reason_code: NotificationReason;
        budget_used: number;
        recipient_email: string;
        active_attempt_id: string | null;
        correlation_id: string;
        is_due: boolean;
        is_expired: boolean;
      }[]
    >`SELECT id,type,state,reason_code,budget_used,recipient_email,active_attempt_id,correlation_id,
             (${clockRaw} >= COALESCE(next_attempt_at,eligible_at)) AS is_due,
             (${clockRaw} >= expires_at) AS is_expired
      FROM administrative_notifications WHERE id=${notificationId}::uuid`;

    if (!notice) return { status: 'NOT_FOUND' };

    if (['ACCEPTED', 'SUPPRESSED', 'EXPIRED', 'FAILED_FINAL'].includes(notice.state)) {
      if (notice.state !== 'ACCEPTED' && notice.reason_code === 'RECOVERY_REQUESTED') {
        return this.mapRecovery(await this.recovery.recover(notificationId));
      }
      return { status: 'TERMINAL', state: notice.state, reason: notice.reason_code };
    }

    if (
      notice.state === 'PROCESSING' ||
      notice.state === 'UNCERTAIN' ||
      notice.active_attempt_id !== null
    ) {
      return this.mapRecovery(await this.recovery.recover(notificationId));
    }

    if (notice.is_expired) {
      return this.mapRecovery(await this.recovery.recover(notificationId));
    }

    if (!notice.is_due) return { status: 'NOT_DUE' };

    if (notice.budget_used >= 3) {
      return { status: 'TERMINAL', state: 'FAILED_FINAL', reason: 'BUDGET_EXHAUSTED' };
    }

    let mail: Awaited<ReturnType<typeof composeNotification>>;
    try {
      mail = await composeNotification(notice.type, notice.recipient_email, this.webBaseUrl, {
        mailMode: this.mailDelivery?.mode,
        fromAddress: this.mailDelivery?.fromAddress,
      });
    } catch {
      await this.markPermanentFailure(
        notice.id,
        notice.state,
        notice.correlation_id,
        notice.budget_used,
      );
      return { status: 'FAILED_FINAL', reason: 'PERMANENT_FAILURE' };
    }

    try {
      const result = await this.attempts.execute(notificationId, async (r) => {
        await this.test?.beforeMaterialize?.(r);
        if (this.mailDelivery?.mode === 'smtp' && this.mailDelivery.port.sendNotification) {
          await this.mailDelivery.port.sendNotification({
            recipientEmail: mail.envelopeTo,
            subject: mail.subject,
            text: mail.text,
            correlationId: notice.correlation_id,
          });
        }
        return this.captures.materialize(notificationId, r, mail);
      });
      if (result.kind === 'MATERIALIZED') {
        return { status: 'ACCEPTED', captureId: result.captureId };
      }
      if (result.kind === 'DEFERRED') {
        return { status: 'NOT_DUE' };
      }
      return { status: result.kind, reason: result.reason ?? 'EVENT_OBSOLETE' };
    } catch (error) {
      if (error instanceof NotificationResourceFailure) {
        return this.mapRecovery(await this.recovery.recover(notificationId));
      }
      throw error;
    }
  }

  private mapRecovery(
    rec: Awaited<ReturnType<NotificationRecoveryService['recover']>>,
  ): DispatchOutcome {
    if (rec.outcome === 'ACCEPTED_RECOVERED') {
      return { status: 'ACCEPTED', captureId: rec.captureId };
    }
    if (rec.outcome === 'LIVE_RESOURCE') return { status: 'LIVE_RESOURCE' };
    if (rec.outcome === 'UNCERTAIN') return { status: 'UNCERTAIN' };
    if (rec.state === 'ACCEPTED') return { status: 'ACCEPTED' };
    if (rec.state === 'UNCERTAIN') return { status: 'UNCERTAIN' };
    return { status: rec.state, reason: rec.reason };
  }

  private async markPermanentFailure(
    notificationId: string,
    previousState: NotificationState,
    correlationId: string,
    budgetUsed: number,
  ) {
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`
        UPDATE administrative_notifications
        SET state='FAILED_FINAL',reason_code='PERMANENT_FAILURE',next_attempt_at=NULL,
            version=version+1,updated_at=clock_timestamp()
        WHERE id=${notificationId}::uuid AND state IN ('PENDING','RETRY_WAIT') AND active_attempt_id IS NULL`;
      if (this.evidence) {
        await this.evidence.record(tx, {
          notificationId,
          action: 'NOTIFICATION_SUPPRESSED',
          correlationId,
          reason: 'PERMANENT_FAILURE',
          previousState,
          newState: 'FAILED_FINAL',
          certainty: 'NOT_COMMITTED',
          metadata: { budgetUsed },
        });
      }
    });
  }
}
