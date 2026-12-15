import type { ResourceAdmission } from '../../shared/db/resource-admission.js';
import { Client } from 'pg';
import type { NotificationReason, NotificationState } from '../../generated/prisma/client.js';
import { acquirePgEligibilityBarrier } from '../../shared/notifications/eligibility-barrier.js';
import { evaluateCurrentEligibility } from './notification-eligibility.js';
import type { NotificationEvidenceRepository } from './notification-evidence.repository.js';

export type RecoveryOutcome =
  | { outcome: 'ACCEPTED_RECOVERED'; captureId: string }
  | { outcome: 'LIVE_RESOURCE' }
  | { outcome: 'UNCERTAIN' }
  | { outcome: 'RESOLVED'; state: NotificationState; reason: NotificationReason }
  | { outcome: 'NO_OP'; state: NotificationState; reason: NotificationReason };

type TestOptions = {
  url: string;
  useResourceClock?: boolean;
  xactStatusOverride?: (xid: string) => 'committed' | 'aborted' | 'in progress' | null;
};

/** Authoritative outcome recovery: never waits for fence while holding rows, never retries UNKNOWN. */
export class NotificationRecoveryService {
  constructor(
    private readonly connectionString: string,
    private readonly evidence: NotificationEvidenceRepository,
    private readonly test?: TestOptions,
    private readonly resources?: ResourceAdmission,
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
        throw new Error('Recovery TEST hooks require an isolated local TEST database.');
    }
  }

  async recover(notificationId: string): Promise<RecoveryOutcome> {
    const lease = this.resources?.reserveNotification('recovery');
    const c = new Client({
      connectionString: this.connectionString,
      connectionTimeoutMillis: 1000,
      ...(this.resources
        ? { application_name: `spec009-notify:${this.resources.options.instanceId}` }
        : {}),
    });
    lease?.bind('recovery', c);
    c.on('error', () => {});
    try {
      await c.connect();
      const clockExpr = this.test?.useResourceClock ? 'spec007_test_now()' : 'clock_timestamp()';
      if (this.test) {
        const db = await c.query<{ name: string }>('SELECT current_database() AS name');
        if (db.rows[0]?.name !== new URL(this.test.url).pathname.slice(1))
          throw new Error('Unexpected recovery TEST destination.');
      }

      // Lock-free candidate discovery before acquiring fence or any domain rows.
      const pre = await c.query<{
        id: string;
        account_id: string;
        establishment_id: string;
        link_id: string;
        appointment_id: string;
        active_attempt_id: string | null;
        resource_lock_key: number | null;
      }>(
        `SELECT n.id,n.account_id,n.establishment_id,n.link_id,s.appointment_id,n.active_attempt_id,
                a.resource_lock_key
         FROM administrative_notifications n
         JOIN notification_source_snapshots s ON s.id=n.source_snapshot_id
         LEFT JOIN notification_attempts a ON a.id=n.active_attempt_id
         WHERE n.id=$1`,
        [notificationId],
      );
      const cand = pre.rows[0];
      if (!cand) throw new Error('Notification not found for recovery.');

      await c.query(
        "BEGIN ISOLATION LEVEL READ COMMITTED; SET LOCAL lock_timeout='1s'; SET LOCAL statement_timeout='2s'; SET LOCAL idle_in_transaction_session_timeout='2s'",
      );
      await acquirePgEligibilityBarrier(c, 'SHARED');

      if (cand.resource_lock_key !== null) {
        const lock = await c.query<{ acquired: boolean }>(
          'SELECT pg_try_advisory_xact_lock(17008,$1::int) AS acquired',
          [cand.resource_lock_key],
        );
        if (!lock.rows[0]?.acquired) {
          await c.query('ROLLBACK');
          return { outcome: 'LIVE_RESOURCE' };
        }
      }

      // Global D2 order: accounts -> roles -> HRA -> link/consent -> notification -> attempt.
      const accountRows = await c.query<{
        status: string;
        email: string;
        verified_at: string | null;
      }>(
        `SELECT status::text AS status,email,
                to_char(contact_verified_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS verified_at
         FROM digital_accounts WHERE id=$1 FOR UPDATE`,
        [cand.account_id],
      );
      const roleRows = await c.query<{ code: string }>(
        'SELECT role.code::text AS code FROM account_roles ar JOIN roles role ON role.id=ar.role_id WHERE ar.account_id=$1 FOR SHARE OF ar,role',
        [cand.account_id],
      );
      await c.query('SELECT id FROM hra_establishment WHERE id=$1 FOR UPDATE', [
        cand.establishment_id,
      ]);
      const linkRows = await c.query<{ is_synthetic: boolean }>(
        `SELECT h.is_synthetic FROM account_hospital_links l
         JOIN hospital_records h ON h.id=l.hospital_record_id
         JOIN appointments p ON p.patient_id=l.hospital_record_id
         WHERE l.account_id=$1 AND l.id=$2 AND p.id=$3`,
        [cand.account_id, cand.link_id, cand.appointment_id],
      );
      const consentRows = await c.query<{
        granted: boolean;
        version: number;
        consent_version: string;
        event_id: string | null;
        event_granted: boolean | null;
      }>(
        `SELECT c.granted,c.version,c.consent_version,e.id AS event_id,e.granted AS event_granted
         FROM patient_notification_consents c
         LEFT JOIN LATERAL(SELECT id,granted FROM patient_notification_consent_events
           WHERE account_id=c.account_id ORDER BY sequence DESC LIMIT 1) e ON true
         WHERE c.account_id=$1`,
        [cand.account_id],
      );
      const mechRows = await c.query<{
        enabled: boolean;
        code_contract_version: string;
        activated_from: Date | null;
      }>(
        'SELECT enabled,code_contract_version,activated_from FROM notification_mechanism_states WHERE id=1',
      );
      const noticeRows = await c.query<{
        id: string;
        state: NotificationState;
        reason_code: NotificationReason;
        budget_used: number;
        active_attempt_id: string | null;
        recipient_email: string;
        consent_event_id: string;
        consent_revision: number;
        correlation_id: string;
      }>(
        `SELECT id,state,reason_code,budget_used,active_attempt_id,recipient_email,consent_event_id,consent_revision,correlation_id
         FROM administrative_notifications WHERE id=$1 FOR UPDATE`,
        [notificationId],
      );
      const notice = noticeRows.rows[0];
      if (!notice) {
        await c.query('ROLLBACK');
        throw new Error('Notification disappeared during recovery.');
      }

      // 1. Authoritative positive check: durable capture always reconciles to ACCEPTED without duplicating.
      const captureRows = await c.query<{ id: string; attempt_id: string }>(
        'SELECT id,attempt_id FROM demo_mail_captures WHERE notification_id=$1',
        [notificationId],
      );
      if (captureRows.rows[0]) {
        const cap = captureRows.rows[0];
        await c.query(
          `UPDATE notification_attempts SET ack_observed_at=COALESCE(ack_observed_at,${clockExpr}) WHERE id=$1`,
          [cap.attempt_id],
        );
        await c.query(
          `UPDATE administrative_notifications
           SET state='ACCEPTED',reason_code='CAPTURE_ACCEPTED',active_attempt_id=NULL,next_attempt_at=NULL,
               version=version+1,updated_at=clock_timestamp()
           WHERE id=$1`,
          [notificationId],
        );
        await this.evidence.recordPg(c, {
          notificationId,
          attemptId: cap.attempt_id,
          action: 'NOTIFICATION_RECOVERY_RESOLVED',
          correlationId: notice.correlation_id,
          reason: 'CAPTURE_ACCEPTED',
          previousState: notice.state,
          newState: 'ACCEPTED',
          certainty: 'ACCEPTED',
          metadata: { budgetUsed: notice.budget_used },
        });
        await c.query('COMMIT');
        return { outcome: 'ACCEPTED_RECOVERED', captureId: cap.id };
      }

      const eligibilityReason = evaluateCurrentEligibility({
        account: accountRows.rows[0],
        hasPatientRole: roleRows.rows.some((r) => r.code === 'PACIENTE'),
        linkSynthetic: Boolean(linkRows.rows[0]?.is_synthetic),
        recipientEmail: notice.recipient_email,
        expectedConsentRevision: notice.consent_revision,
        expectedConsentEventId: notice.consent_event_id,
        consent: consentRows.rows[0],
        mechanism: mechRows.rows[0],
        allowRealEmails: this.allowRealEmails,
      });

      // 2. No active attempt: evaluate window/eligibility only for non-terminal PENDING/RETRY_WAIT.
      if (!notice.active_attempt_id) {
        if (!['PENDING', 'RETRY_WAIT'].includes(notice.state)) {
          await c.query('COMMIT');
          return { outcome: 'NO_OP', state: notice.state, reason: notice.reason_code };
        }
        const win = await c.query<{ expired: boolean }>(
          `SELECT ${clockExpr}>=expires_at AS expired FROM administrative_notifications WHERE id=$1`,
          [notificationId],
        );
        if (eligibilityReason !== 'NONE' || win.rows[0]?.expired) {
          const nextState: NotificationState =
            eligibilityReason !== 'NONE' ? 'SUPPRESSED' : 'EXPIRED';
          const nextReason: NotificationReason =
            eligibilityReason !== 'NONE' ? eligibilityReason : 'WINDOW_CLOSED';
          await c.query(
            `UPDATE administrative_notifications
             SET state=$2::"NotificationState",reason_code=$3::"NotificationReason",next_attempt_at=NULL,
                 version=version+1,updated_at=clock_timestamp()
             WHERE id=$1`,
            [notificationId, nextState, nextReason],
          );
          await this.evidence.recordPg(c, {
            notificationId,
            action: 'NOTIFICATION_RECOVERY_RESOLVED',
            correlationId: notice.correlation_id,
            reason: nextReason,
            previousState: notice.state,
            newState: nextState,
            certainty: 'NOT_COMMITTED',
            metadata: { budgetUsed: notice.budget_used },
          });
          await c.query('COMMIT');
          return { outcome: 'RESOLVED', state: nextState, reason: nextReason };
        }
        await c.query('COMMIT');
        return { outcome: 'NO_OP', state: notice.state, reason: notice.reason_code };
      }

      // 3. Active unresolved attempt: lock it and verify its fence & authoritative xid8 terminal status.
      const attRows = await c.query<{
        id: string;
        ordinal: number;
        resource_xid: string;
        resource_lock_key: number;
        status: string;
        reason_code: NotificationReason;
      }>(
        `SELECT id,ordinal,resource_xid::text AS resource_xid,resource_lock_key,status,reason_code
         FROM notification_attempts WHERE id=$1 AND notification_id=$2 FOR UPDATE`,
        [notice.active_attempt_id, notificationId],
      );
      const attempt = attRows.rows[0];
      if (!attempt) {
        await c.query('ROLLBACK');
        throw new Error('Active attempt missing.');
      }
      if (attempt.resource_lock_key !== cand.resource_lock_key) {
        const relock = await c.query<{ acquired: boolean }>(
          'SELECT pg_try_advisory_xact_lock(17008,$1::int) AS acquired',
          [attempt.resource_lock_key],
        );
        if (!relock.rows[0]?.acquired) {
          await c.query('ROLLBACK');
          return { outcome: 'LIVE_RESOURCE' };
        }
      }

      let xactStatus: 'committed' | 'aborted' | 'in progress' | null = null;
      if (this.test?.xactStatusOverride) {
        xactStatus = this.test.xactStatusOverride(attempt.resource_xid);
      } else {
        const xact = await c.query<{
          status: 'committed' | 'aborted' | 'in progress' | null;
        }>('SELECT pg_xact_status($1::xid8) AS status', [attempt.resource_xid]);
        xactStatus = xact.rows[0]?.status ?? null;
      }

      if (xactStatus === 'in progress' || xactStatus === null) {
        const win = await c.query<{ expired: boolean }>(
          `SELECT ${clockExpr}>=expires_at AS expired FROM administrative_notifications WHERE id=$1`,
          [notificationId],
        );
        const expired = Boolean(win.rows[0]?.expired);
        // Never convert ineligibility/expiry into NOT_COMMITTED or erase unresolved attempt certainty.
        if (eligibilityReason !== 'NONE' || expired) {
          const nextState: NotificationState =
            eligibilityReason !== 'NONE' ? 'SUPPRESSED' : 'EXPIRED';
          const nextReason: NotificationReason =
            eligibilityReason !== 'NONE' ? eligibilityReason : 'WINDOW_CLOSED';
          const action =
            eligibilityReason !== 'NONE'
              ? 'NOTIFICATION_SUPPRESSED'
              : 'NOTIFICATION_OUTCOME_UNKNOWN';
          await c.query(
            `UPDATE administrative_notifications
             SET state=$2::"NotificationState",reason_code=$3::"NotificationReason",next_attempt_at=NULL,
                 version=version+1,updated_at=clock_timestamp()
             WHERE id=$1`,
            [notificationId, nextState, nextReason],
          );
          await this.evidence.recordPg(c, {
            notificationId,
            attemptId: attempt.id,
            action,
            correlationId: notice.correlation_id,
            reason: nextReason,
            previousState: notice.state,
            newState: nextState,
            certainty: 'UNKNOWN',
            metadata: { ordinal: attempt.ordinal, budgetUsed: notice.budget_used },
          });
          await c.query('COMMIT');
          return { outcome: 'RESOLVED', state: nextState, reason: nextReason };
        }
        await c.query(
          `UPDATE administrative_notifications
           SET state='UNCERTAIN',reason_code='OUTCOME_UNKNOWN',next_attempt_at=NULL,
               version=version+1,updated_at=clock_timestamp()
           WHERE id=$1`,
          [notificationId],
        );
        await this.evidence.recordPg(c, {
          notificationId,
          attemptId: attempt.id,
          action: 'NOTIFICATION_OUTCOME_UNKNOWN',
          correlationId: notice.correlation_id,
          reason: 'OUTCOME_UNKNOWN',
          previousState: notice.state,
          newState: 'UNCERTAIN',
          certainty: 'UNKNOWN',
          metadata: { ordinal: attempt.ordinal, budgetUsed: notice.budget_used },
        });
        await c.query('COMMIT');
        return { outcome: 'UNCERTAIN' };
      }

      // Terminal R without capture: authoritatively NOT_COMMITTED; never fabricate resource_started_at or NOT_STARTED.
      await c.query(
        `UPDATE notification_attempts
         SET status=CASE WHEN status='PREPARED' THEN 'ABORTED'::"NotificationAttemptStatus" ELSE status END,
             acceptance_certainty='NOT_COMMITTED',
             observed_failure_at=COALESCE(observed_failure_at,${clockExpr}),
             closed_at=COALESCE(closed_at,clock_timestamp()),
             reason_code=CASE WHEN reason_code='PREPARED' THEN 'TRANSIENT_FAILURE'::"NotificationReason" ELSE reason_code END
         WHERE id=$1`,
        [attempt.id],
      );

      const timing = await c.query<{ expired: boolean; retry_past_expiry: boolean | null }>(
        `SELECT ${clockExpr}>=n.expires_at AS expired,
                CASE WHEN n.budget_used=1 THEN (a.observed_failure_at+interval '1 minute')>=n.expires_at
                     WHEN n.budget_used=2 THEN (a.observed_failure_at+interval '5 minutes')>=n.expires_at
                     ELSE true END AS retry_past_expiry
         FROM administrative_notifications n JOIN notification_attempts a ON a.id=$2
         WHERE n.id=$1`,
        [notificationId, attempt.id],
      );
      const t = timing.rows[0]!;
      let nextState: NotificationState;
      let nextReason: NotificationReason;
      let scheduleRetry = false;
      if (eligibilityReason !== 'NONE') {
        nextState = 'SUPPRESSED';
        nextReason = eligibilityReason;
      } else if (t.expired) {
        nextState = 'EXPIRED';
        nextReason = 'WINDOW_CLOSED';
      } else if (attempt.status === 'REJECTED_PERMANENT') {
        nextState = 'FAILED_FINAL';
        nextReason = 'PERMANENT_FAILURE';
      } else if (notice.budget_used >= 3) {
        nextState = 'FAILED_FINAL';
        nextReason = 'BUDGET_EXHAUSTED';
      } else if (t.retry_past_expiry) {
        nextState = 'EXPIRED';
        nextReason = 'WINDOW_CLOSED';
      } else {
        nextState = 'RETRY_WAIT';
        nextReason = 'TRANSIENT_FAILURE';
        scheduleRetry = true;
      }

      if (scheduleRetry) {
        await c.query(
          `UPDATE administrative_notifications n
           SET state='RETRY_WAIT',reason_code='TRANSIENT_FAILURE',active_attempt_id=NULL,
               next_attempt_at=(SELECT a.observed_failure_at + CASE WHEN n.budget_used=1 THEN interval '1 minute' ELSE interval '5 minutes' END
                                FROM notification_attempts a WHERE a.id=$2),
               version=n.version+1,updated_at=clock_timestamp()
           WHERE n.id=$1`,
          [notificationId, attempt.id],
        );
      } else {
        await c.query(
          `UPDATE administrative_notifications
           SET state=$2::"NotificationState",reason_code=$3::"NotificationReason",active_attempt_id=NULL,
               next_attempt_at=NULL,version=version+1,updated_at=clock_timestamp()
           WHERE id=$1`,
          [notificationId, nextState, nextReason],
        );
      }

      await this.evidence.recordPg(c, {
        notificationId,
        attemptId: attempt.id,
        action: 'NOTIFICATION_RECOVERY_RESOLVED',
        correlationId: notice.correlation_id,
        reason: nextReason,
        previousState: notice.state,
        newState: nextState,
        certainty: 'NOT_COMMITTED',
        metadata: { ordinal: attempt.ordinal, budgetUsed: notice.budget_used },
      });
      await c.query('COMMIT');
      return { outcome: 'RESOLVED', state: nextState, reason: nextReason };
    } catch (error) {
      await c.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      lease?.seal();
      await c.end().catch(() => {});
    }
  }
}
