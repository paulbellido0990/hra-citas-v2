import { randomUUID } from 'node:crypto';
import {
  Prisma,
  type NotificationReason,
  type NotificationState,
} from '../../generated/prisma/client.js';
import type { NotificationPertinenceSql } from '../../shared/notifications/source-capture.port.js';
import type { NotificationEvidenceRepository } from './notification-evidence.repository.js';
import type { NotificationResourceSession } from './notification-resource-session.js';
import { lockAndCheckNotification, type CheckedEligibility } from './notification-eligibility.js';
import type { composeNotification } from './notification-message.js';

type Mail = Awaited<ReturnType<typeof composeNotification>>;
type TestOptions = { url: string; useResourceClock: boolean };
type CaptureResult = {
  kind: 'MATERIALIZED' | 'SUPPRESSED' | 'EXPIRED' | 'DEFERRED';
  captureId?: string;
  reason?: NotificationReason;
};

export class DemoMailCaptureRepository {
  constructor(
    private readonly secret: string,
    private readonly evidence: NotificationEvidenceRepository,
    private readonly pertinence: NotificationPertinenceSql,
    private readonly test?: TestOptions,
    private readonly allowRealEmails = false,
  ) {
    if (test) {
      const url = new URL(test.url);
      if (
        (process.env.NODE_ENV !== 'test' && process.env.TEST_WORKER_INDEX === undefined) ||
        !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
        url.search !== '' ||
        !/^\/hra_test_appointments_[a-f0-9]{32}$/.test(url.pathname)
      )
        throw new Error('Resource clock injection requires an isolated local TEST database.');
    }
  }

  async materialize(
    notificationId: string,
    r: NotificationResourceSession,
    mail: Mail,
    hooks?: { beforeCommand?: () => Promise<void> },
  ): Promise<CaptureResult> {
    const c = r.client;
    if (hooks && !this.test) throw new Error('Resource hooks are TEST-only.');
    if (this.test) {
      const { rows } = await c.query<{ name: string }>('SELECT current_database() AS name');
      if (rows[0]?.name !== new URL(this.test.url).pathname.slice(1))
        throw new Error('Unexpected resource TEST destination.');
    }
    const prior = await c.query<{ id: string }>(
      'SELECT id FROM demo_mail_captures WHERE notification_id=$1',
      [notificationId],
    );
    if (prior.rows[0]) return { kind: 'MATERIALIZED', captureId: prior.rows[0].id };
    const checked = await lockAndCheckNotification(
        r,
        notificationId,
        this.secret,
        this.allowRealEmails,
      ),
      { notice: n, digests } = checked;
    if (checked.reason !== 'NONE')
      return this.finishWithoutStart(r, checked, 'SUPPRESSED', checked.reason);
    if (mail.envelopeTo !== n.recipient_email) throw new Error('Resource recipient mismatch.');
    await hooks?.beforeCommand?.();
    const domain = this.pertinence({
      type: n.type,
      appointmentId: n.appointment_id,
      assignmentId: n.assignment_id,
      referralId: n.referral_id,
      schedulingAttemptId: n.scheduling_attempt_id,
      at: Prisma.raw('resource_clock.started_at'),
    });
    const id = randomUUID();
    const command = Prisma.sql`
      WITH reservation AS MATERIALIZED(
        SELECT n.eligible_at,n.expires_at FROM notification_attempts a JOIN administrative_notifications n ON n.id=a.notification_id
        WHERE a.id=${r.id}::uuid AND n.id=${n.id}::uuid AND a.resource_xid=pg_current_xact_id() AND a.nonce=${r.nonce}::uuid
          AND a.status='PREPARED' AND a.closed_at IS NULL AND n.active_attempt_id=a.id AND n.state='PROCESSING'
          AND NOT EXISTS(SELECT 1 FROM demo_mail_captures prior WHERE prior.notification_id=n.id)
      ),resource_clock AS MATERIALIZED(SELECT ${Prisma.raw(this.test?.useResourceClock ? 'spec007_test_now()' : 'clock_timestamp()')} AS started_at,eligible_at,expires_at FROM reservation),
      admission AS MATERIALIZED(SELECT started_at,started_at<eligible_at AS before_eligible,started_at>=eligible_at AND started_at<expires_at AS within_window,
        (${domain}) AS relevant FROM resource_clock),
      written AS(INSERT INTO demo_mail_captures
        (id,notification_id,attempt_id,envelope_from,envelope_to,rfc822_bytes,mime_sha256,octet_length,message_id,resource_started_at,resource_xid,correlation_id,template_version)
        SELECT ${id}::uuid,${n.id}::uuid,${r.id}::uuid,${mail.envelopeFrom},${mail.envelopeTo},${mail.bytes},${mail.mimeSha256},${mail.bytes.length},${mail.messageId},started_at,pg_current_xact_id(),${n.correlation_id}::uuid,${mail.templateVersion}
        FROM admission WHERE within_window AND relevant RETURNING id,resource_started_at)
      SELECT written.id,admission.started_at AS evaluated_at,admission.before_eligible,admission.within_window,admission.relevant,written.resource_started_at
      FROM admission LEFT JOIN written ON true
    `;
    const result = await c.query<{
      id: string | null;
      evaluated_at: Date;
      within_window: boolean;
      before_eligible: boolean;
      relevant: boolean;
      resource_started_at: Date | null;
    }>(command.text, command.values);
    const written = result.rows[0];
    if (!written) throw new Error('Prepared resource identity is stale.');
    if (!written.id) {
      if (written.before_eligible) return this.finishWithoutStart(r, checked, 'PENDING', 'NONE');
      return this.finishWithoutStart(
        r,
        checked,
        written.within_window ? 'SUPPRESSED' : 'EXPIRED',
        written.within_window ? 'EVENT_OBSOLETE' : 'WINDOW_CLOSED',
      );
    }
    await c.query(
      `UPDATE notification_attempts SET status='ACCEPTED',start_certainty='CONFIRMED',resource_started_at=(SELECT resource_started_at FROM demo_mail_captures WHERE attempt_id=$1),
      acceptance_certainty='ACCEPTED',consent_revision_checked=$2,account_digest_checked=$3,link_digest_checked=$4,contact_digest_checked=$5,
      reason_code='CAPTURE_ACCEPTED',closed_at=clock_timestamp() WHERE id=$1`,
      [
        r.id,
        n.consent_revision,
        digests!.account_digest_checked,
        digests!.link_digest_checked,
        digests!.contact_digest_checked,
      ],
    );
    await c.query(
      `UPDATE administrative_notifications SET state='ACCEPTED',reason_code='CAPTURE_ACCEPTED',active_attempt_id=NULL,
      next_attempt_at=NULL,version=version+1,updated_at=clock_timestamp() WHERE id=$1`,
      [n.id],
    );
    await this.evidence.recordPg(c, {
      notificationId: n.id,
      attemptId: r.id,
      action: 'NOTIFICATION_CAPTURE_ACCEPTED',
      correlationId: n.correlation_id,
      reason: 'CAPTURE_ACCEPTED',
      certainty: 'ACCEPTED',
      previousState: 'PROCESSING',
      newState: 'ACCEPTED',
      metadata: {
        ordinal: n.ordinal,
        budgetUsed: n.budget_used,
        digestFormat: 'spec007/revalidation/v1',
        keyGeneration: digests!.keyGeneration,
      },
    });
    return { kind: 'MATERIALIZED', captureId: written.id };
  }

  private async finishWithoutStart(
    r: NotificationResourceSession,
    { notice: n, digests }: CheckedEligibility,
    state: Extract<NotificationState, 'PENDING' | 'SUPPRESSED' | 'EXPIRED'>,
    reason: NotificationReason,
  ): Promise<CaptureResult> {
    const c = r.client;
    await c.query(
      `UPDATE notification_attempts SET status='ABORTED',start_certainty='NOT_STARTED',acceptance_certainty='NOT_COMMITTED',
      closed_at=clock_timestamp(),reason_code=$2,consent_revision_checked=$3,account_digest_checked=$4,link_digest_checked=$5,contact_digest_checked=$6 WHERE id=$1`,
      [
        r.id,
        reason,
        digests ? n.consent_revision : null,
        digests?.account_digest_checked ?? null,
        digests?.link_digest_checked ?? null,
        digests?.contact_digest_checked ?? null,
      ],
    );
    await c.query(
      `UPDATE administrative_notifications
       SET state=$2::"NotificationState",reason_code=$3,active_attempt_id=NULL,
           next_attempt_at=CASE WHEN $2::"NotificationState"='PENDING' THEN eligible_at ELSE NULL END,
           version=version+1,updated_at=clock_timestamp()
       WHERE id=$1`,
      [n.id, state, reason],
    );
    await this.evidence.recordPg(c, {
      notificationId: n.id,
      attemptId: r.id,
      action: 'NOTIFICATION_SUPPRESSED',
      correlationId: n.correlation_id,
      reason,
      certainty: 'NOT_COMMITTED',
      previousState: 'PROCESSING',
      newState: state,
      metadata: { ordinal: n.ordinal, budgetUsed: n.budget_used },
    });
    return { kind: state === 'PENDING' ? 'DEFERRED' : state, reason };
  }
}
