import { ResourceBusy, type ResourceAdmission } from '../../shared/db/resource-admission.js';
import { createHmac } from 'node:crypto';
import type { Client, QueryResultRow } from 'pg';
import { z } from 'zod';
import { AccountStatus } from '../../generated/prisma/client.js';
import type { NotificationEvidenceRepository } from './notification-evidence.repository.js';
import { NotificationResourceSession } from './notification-resource-session.js';

const checkedSchema = z.strictObject({
  attemptId: z.uuid(),
  accountId: z.uuid(),
  status: z.enum(AccountStatus),
  patientRole: z.boolean(),
  linkId: z.uuid(),
  hospitalRecordId: z.uuid(),
  email: z.email(),
  contactVerifiedAt: z.string().regex(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/),
});

/** Pure minimization only: never grants eligibility, persists evidence or asserts a start. */
export function checkedRevalidationDigests(secret: string, input: z.infer<typeof checkedSchema>) {
  if (secret.length < 32) throw new Error('A validated server secret is required.');
  const value = checkedSchema.parse(input),
    attemptId = value.attemptId.toLowerCase(),
    accountId = value.accountId.toLowerCase();
  const key = createHmac('sha256', secret).update('spec007/revalidation/key/v1').digest();
  const digest = (field: string, values: unknown[]) =>
    createHmac('sha256', key)
      .update(JSON.stringify(['spec007/revalidation/v1', field, attemptId, ...values]), 'utf8')
      .digest('hex');
  return {
    account_digest_checked: digest('account_digest_checked', [
      accountId,
      value.status,
      value.patientRole,
    ]),
    link_digest_checked: digest('link_digest_checked', [
      value.linkId.toLowerCase(),
      accountId,
      value.hospitalRecordId.toLowerCase(),
    ]),
    contact_digest_checked: digest('contact_digest_checked', [
      accountId,
      value.email,
      value.contactVerifiedAt,
    ]),
    keyGeneration: createHmac('sha256', key)
      .update('spec007/key-generation/v1')
      .digest('hex')
      .slice(0, 16),
  };
}

export interface PreparedNotificationAttempt extends QueryResultRow {
  id: string;
  notification_id: string;
  ordinal: number;
  resource_xid: string;
  resource_lock_key: number;
  nonce: string;
  prepared_at: Date;
  prepared_correlation_id: string;
  status: string;
  start_certainty: string;
  acceptance_certainty: string;
  resource_started_at: Date | null;
  account_digest_checked: string | null;
  link_digest_checked: string | null;
  contact_digest_checked: string | null;
}

/** P is accounting only. It never takes eligibility, accounts, sessions, HRA or resource fence. */
export class NotificationResourceFailure extends Error {
  readonly sqlState: string | null;
  constructor(error: unknown) {
    super('Notification resource outcome requires authoritative evaluation.');
    this.name = 'NotificationResourceFailure';
    const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
    this.sqlState = typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code) ? code : null;
    // Exclude PostgreSQL detail, row values, envelope/MIME and original cause.
  }
}

export class NotificationAttemptService {
  constructor(
    private readonly connectionString: string,
    private readonly evidence: NotificationEvidenceRepository,
    private readonly testHooks?: { commit?: (client: Client) => Promise<void> },
    private readonly resources?: ResourceAdmission,
  ) {
    if (testHooks) {
      const url = new URL(connectionString);
      if (
        process.env.NODE_ENV !== 'test' ||
        !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
        url.search !== '' ||
        !/^\/hra_test_appointments_[a-f0-9]{32}$/.test(url.pathname)
      )
        throw new Error('Fault injection requires an isolated local TEST database.');
    }
  }

  /** The result is exposed only after R commit; any lost response remains an error to recover. */
  async execute<T>(
    notificationId: string,
    write: (r: NotificationResourceSession) => Promise<T>,
  ): Promise<T> {
    let r: NotificationResourceSession | undefined;
    try {
      r = await NotificationResourceSession.open(this.connectionString, this.resources);
      await this.prepare(notificationId, r);
      const result = await write(r);
      await r.commit();
      return result;
    } catch (error) {
      if (error instanceof ResourceBusy) throw error;
      throw new NotificationResourceFailure(error);
    } finally {
      await r?.close();
    }
  }

  async prepare(
    notificationId: string,
    r: NotificationResourceSession,
  ): Promise<PreparedNotificationAttempt> {
    r.assertAdmission(this.resources);
    const p = r.openPrepareClient();
    try {
      await p.connect();
      await p.query(
        "BEGIN ISOLATION LEVEL READ COMMITTED; SET LOCAL lock_timeout='1s'; SET LOCAL statement_timeout='2s'; SET LOCAL idle_in_transaction_session_timeout='2s'",
      );
      const { rows } = await p.query<{
        id: string;
        budget_used: number;
        state: string;
        active_attempt_id: string | null;
        correlation_id: string;
      }>(
        'SELECT id,budget_used,state,active_attempt_id,correlation_id FROM administrative_notifications WHERE id=$1 FOR UPDATE',
        [notificationId],
      );
      const n = rows[0];
      if (!n) throw new Error('Notification not available.');
      const prior = await p.query<PreparedNotificationAttempt>(
        'SELECT *,resource_xid::text AS resource_xid FROM notification_attempts WHERE id=$1',
        [r.id],
      );
      if (prior.rows[0]) {
        const same = prior.rows[0];
        if (
          same.notification_id !== notificationId ||
          same.resource_xid !== r.xid ||
          same.nonce !== r.nonce
        )
          throw new Error('Prepared identity mismatch.');
        await p.query('COMMIT');
        return same;
      }
      if (n.active_attempt_id || ['PROCESSING', 'UNCERTAIN'].includes(n.state))
        throw new Error('An active unresolved resource blocks preparation.');
      if (['ACCEPTED', 'SUPPRESSED', 'EXPIRED', 'FAILED_FINAL'].includes(n.state))
        throw new Error('Terminal notification cannot reserve a slot.');
      if (n.budget_used >= 3) throw new Error('Notification budget exhausted.');
      const ordinal = n.budget_used + 1;
      const inserted = await p.query<PreparedNotificationAttempt>(
        `INSERT INTO notification_attempts
        (id,notification_id,ordinal,resource_xid,resource_lock_key,nonce,prepared_correlation_id)
        VALUES($1,$2,$3,$4::xid8,$5,$6,$7) RETURNING *,resource_xid::text AS resource_xid`,
        [r.id, notificationId, ordinal, r.xid, r.resourceLockKey, r.nonce, n.correlation_id],
      );
      await p.query(
        `UPDATE administrative_notifications SET budget_used=$2,active_attempt_id=$3,state='PROCESSING',reason_code='PREPARED',version=version+1,updated_at=clock_timestamp() WHERE id=$1`,
        [notificationId, ordinal, r.id],
      );
      await this.evidence.recordPg(p, {
        notificationId,
        attemptId: r.id,
        action: 'NOTIFICATION_PREPARED',
        correlationId: n.correlation_id,
        reason: 'PREPARED',
        certainty: 'UNKNOWN',
        previousState: n.state as 'PENDING' | 'RETRY_WAIT',
        newState: 'PROCESSING',
        metadata: { ordinal, budgetUsed: ordinal },
      });
      if (this.testHooks?.commit) await this.testHooks.commit(p);
      else await p.query('COMMIT');
      return inserted.rows[0]!;
    } catch (error) {
      await p.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      await p.end();
    }
  }
}
