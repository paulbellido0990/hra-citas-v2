import type { ResourceAdmission, NotificationLease } from '../../shared/db/resource-admission.js';
import { createHash, randomUUID } from 'node:crypto';
import { Client } from 'pg';
import {
  acquirePgEligibilityBarrier,
  type EligibilityBarrier,
} from '../../shared/notifications/eligibility-barrier.js';

/** One top-level resource transaction, no savepoint, reconnect, automatic retry or reused xid. */
export class NotificationResourceSession {
  private closing?: Promise<void>;
  private committed = false;
  private readonly watchdog: ReturnType<typeof setTimeout>;

  private constructor(
    readonly client: Client,
    readonly id: string,
    readonly nonce: string,
    readonly xid: string,
    readonly pid: number,
    readonly resourceLockKey: number,
    readonly barrier: EligibilityBarrier,
    private readonly connectionString: string,
    private readonly resources?: ResourceAdmission,
    private readonly lease?: NotificationLease,
  ) {
    this.watchdog = setTimeout(() => {
      void this.close();
    }, 5000);
    this.watchdog.unref();
  }

  static async open(connectionString: string, resources?: ResourceAdmission) {
    const lease = resources?.reserveNotification('pair');
    const client = new Client({
      connectionString,
      connectionTimeoutMillis: 1000,
      ...(resources ? { application_name: `spec009-notify:${resources.options.instanceId}` } : {}),
    });
    lease?.bind('R', client);
    // A killed backend must not become an unhandled client error or a transparent reconnect.
    client.on('error', () => {});
    try {
      await client.connect();
      await client.query(
        "BEGIN ISOLATION LEVEL READ COMMITTED; SET LOCAL lock_timeout='1s'; SET LOCAL statement_timeout='2s'; SET LOCAL idle_in_transaction_session_timeout='2s'",
      );
      const { rows } = await client.query<{ xid: string; pid: number }>(
        'SELECT pg_current_xact_id()::text AS xid,pg_backend_pid() AS pid',
      );
      const identity = rows[0];
      if (!identity) throw new Error('Missing resource identity.');
      const barrier = await acquirePgEligibilityBarrier(client, 'SHARED');
      const id = randomUUID(),
        nonce = randomUUID();
      const key = createHash('sha256').update(id).digest().readInt32BE();
      await client.query('SELECT pg_advisory_xact_lock(17008,$1::int)', [key]);
      return new NotificationResourceSession(
        client,
        id,
        nonce,
        identity.xid,
        identity.pid,
        key,
        barrier,
        connectionString,
        resources,
        lease,
      );
    } catch (error) {
      lease?.seal();
      await client.end().catch(() => {});
      throw error;
    }
  }

  assertAdmission(resources?: ResourceAdmission) {
    if (resources && this.resources !== resources)
      throw new Error('Notification admission owner mismatch.');
  }

  openPrepareClient(): Client {
    // P is accounting: it may persist a spent slot after R has ended. A sealed
    // original pair cannot be reused; reserve a new bounded pair before opening P.
    const postmortem = this.closing ? this.resources?.reserveNotification('pair') : undefined;
    const client = new Client({
      connectionString: this.connectionString,
      connectionTimeoutMillis: 1000,
      ...(this.resources
        ? { application_name: `spec009-notify:${this.resources.options.instanceId}` }
        : {}),
    });
    if (postmortem) {
      postmortem.bind('P', client);
      postmortem.seal();
    } else if (!this.closing) this.lease?.bind('P', client);
    client.on('error', () => {});
    return client;
  }

  async commit() {
    if (this.closing || this.committed) throw new Error('Closed resource transaction.');
    await this.client.query('COMMIT');
    this.committed = true;
    clearTimeout(this.watchdog);
  }

  close(): Promise<void> {
    if (this.closing) return this.closing;
    clearTimeout(this.watchdog);
    this.lease?.seal();
    this.closing = (async () => {
      try {
        if (!this.committed) await this.client.query('ROLLBACK');
      } catch {
        /* Cleanup is not authoritative proof of rollback or absence of acceptance. */
      } finally {
        await this.client.end().catch(() => {});
      }
    })();
    return this.closing;
  }
}
