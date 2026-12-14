import type { NotificationReason, NotificationType } from '../../generated/prisma/client.js';
import type { NotificationResourceSession } from './notification-resource-session.js';
import { checkedRevalidationDigests } from './notification-attempt.service.js';

export type LockedNotification = {
  id: string;
  source_snapshot_id: string;
  source_event_id: string;
  account_id: string;
  assignment_id: string;
  establishment_id: string;
  link_id: string;
  recipient_email: string;
  consent_event_id: string;
  consent_revision: number;
  type: NotificationType;
  eligible_at: Date;
  expires_at: Date;
  state: string;
  budget_used: number;
  correlation_id: string;
  appointment_id: string;
  referral_id: string | null;
  scheduling_attempt_id: string | null;
  ordinal: number;
};
export type CheckedEligibility = {
  notice: LockedNotification;
  reason: NotificationReason;
  digests: ReturnType<typeof checkedRevalidationDigests> | null;
};

export type EligibilitySnapshotInput = {
  account: { status: string; email: string; verified_at: string | null } | undefined;
  hasPatientRole: boolean;
  linkSynthetic: boolean;
  recipientEmail: string;
  expectedConsentRevision: number;
  expectedConsentEventId: string;
  consent:
    | {
        granted: boolean;
        version: number;
        consent_version: string;
        event_id: string | null;
        event_granted: boolean | null;
      }
    | undefined;
  mechanism:
    { enabled: boolean; code_contract_version: string; activated_from: Date | null } | undefined;
  allowRealEmails?: boolean;
};

const SYNTHETIC_RECIPIENT_RE = /^[^\s@<>]+@synthetic\.hra\.local$/;
const REAL_RECIPIENT_RE = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

/** Single source of truth for current account, contact, link, consent epoch and mechanism validity. */
export function evaluateCurrentEligibility(input: EligibilitySnapshotInput): NotificationReason {
  if (!input.account || input.account.status !== 'ACTIVE' || !input.hasPatientRole)
    return 'ACCOUNT_INELIGIBLE';
  const emailPattern = input.allowRealEmails ? REAL_RECIPIENT_RE : SYNTHETIC_RECIPIENT_RE;
  if (
    !input.account.verified_at ||
    input.account.email !== input.recipientEmail ||
    !emailPattern.test(input.account.email)
  )
    return 'CONTACT_CHANGED';
  if (!input.linkSynthetic) return 'LINK_CHANGED';
  const current = input.consent;
  if (
    !current?.granted ||
    !current.event_granted ||
    current.consent_version !== 'optin-v1' ||
    current.version !== input.expectedConsentRevision ||
    current.event_id !== input.expectedConsentEventId
  )
    return 'CONSENT_INELIGIBLE';
  if (
    !input.mechanism?.enabled ||
    !input.mechanism.activated_from ||
    input.mechanism.code_contract_version !== 'spec007/v1'
  )
    return 'EVENT_OBSOLETE';
  return 'NONE';
}

/** Accounts/RBAC -> HRA -> domain/link -> intention -> attempt. Never acquires the outer gate again. */
export async function lockAndCheckNotification(
  r: NotificationResourceSession,
  notificationId: string,
  secret: string,
  allowRealEmails = false,
): Promise<CheckedEligibility> {
  const c = r.client;
  const candidate = await c.query<LockedNotification>(
    `SELECT n.*,s.appointment_id,s.referral_id,s.scheduling_attempt_id FROM administrative_notifications n
    JOIN notification_source_snapshots s ON s.id=n.source_snapshot_id WHERE n.id=$1`,
    [notificationId],
  );
  const initial = candidate.rows[0];
  if (!initial) throw new Error('Missing prepared notification.');
  const accounts = await c.query<{
    id: string;
    status: 'ACTIVE';
    email: string;
    verified_at: string | null;
  }>(
    `SELECT id,status,email,
    to_char(contact_verified_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS verified_at FROM digital_accounts WHERE id=$1 FOR UPDATE`,
    [initial.account_id],
  );
  const account = accounts.rows[0];
  const roles = await c.query<{ code: string }>(
    'SELECT role.code FROM account_roles ar JOIN roles role ON role.id=ar.role_id WHERE ar.account_id=$1 FOR SHARE OF ar,role',
    [initial.account_id],
  );
  const hra = await c.query('SELECT id FROM hra_establishment WHERE id=$1 FOR UPDATE', [
    initial.establishment_id,
  ]);
  if (hra.rowCount !== 1) throw new Error('Missing HRA resource authority.');
  const link = await c.query<{ id: string; hospital_record_id: string; is_synthetic: boolean }>(
    `SELECT l.id,l.hospital_record_id,h.is_synthetic FROM account_hospital_links l JOIN hospital_records h ON h.id=l.hospital_record_id
    JOIN appointments p ON p.patient_id=l.hospital_record_id WHERE l.account_id=$1 AND l.id=$2 AND p.id=$3`,
    [initial.account_id, initial.link_id, initial.appointment_id],
  );
  const consent = await c.query<{
    granted: boolean;
    version: number;
    consent_version: string;
    event_id: string | null;
    event_granted: boolean | null;
    sequence: number | null;
  }>(
    `SELECT c.granted,c.version,c.consent_version,e.id AS event_id,e.granted AS event_granted,e.sequence
    FROM patient_notification_consents c LEFT JOIN LATERAL(SELECT * FROM patient_notification_consent_events WHERE account_id=c.account_id ORDER BY sequence DESC LIMIT 1)e ON true WHERE c.account_id=$1`,
    [initial.account_id],
  );
  const notices = await c.query<LockedNotification>(
    'SELECT * FROM administrative_notifications WHERE id=$1 FOR UPDATE',
    [notificationId],
  );
  const attempts = await c.query<{
    resource_xid: string;
    nonce: string;
    closed_at: Date | null;
    status: string;
    ordinal: number;
  }>(
    'SELECT resource_xid::text,nonce,closed_at,status,ordinal FROM notification_attempts WHERE id=$1 AND notification_id=$2 FOR UPDATE',
    [r.id, notificationId],
  );
  const prepared = attempts.rows[0],
    n = notices.rows[0];
  const identity = await c.query<{ xid: string }>('SELECT pg_current_xact_id()::text AS xid');
  if (
    !n ||
    !prepared ||
    prepared.resource_xid !== r.xid ||
    identity.rows[0]?.xid !== r.xid ||
    prepared.nonce !== r.nonce ||
    prepared.closed_at ||
    prepared.status !== 'PREPARED'
  )
    throw new Error('Prepared slot identity is closed or stale.');
  const notice = {
    ...n,
    appointment_id: initial.appointment_id,
    referral_id: initial.referral_id,
    scheduling_attempt_id: initial.scheduling_attempt_id,
    ordinal: prepared.ordinal,
  };
  const mechanism = await c.query<{
    enabled: boolean;
    code_contract_version: string;
    activated_from: Date | null;
  }>(
    'SELECT enabled,code_contract_version,activated_from FROM notification_mechanism_states WHERE id=1',
  );
  const reason = evaluateCurrentEligibility({
    account,
    hasPatientRole: roles.rows.some((role) => role.code === 'PACIENTE'),
    linkSynthetic: Boolean(link.rows[0]?.is_synthetic),
    recipientEmail: n.recipient_email,
    expectedConsentRevision: n.consent_revision,
    expectedConsentEventId: n.consent_event_id,
    consent: consent.rows[0],
    mechanism: mechanism.rows[0],
    allowRealEmails,
  });
  const digests =
    reason === 'NONE'
      ? checkedRevalidationDigests(secret, {
          attemptId: r.id,
          accountId: account!.id,
          status: account!.status,
          patientRole: true,
          linkId: link.rows[0]!.id,
          hospitalRecordId: link.rows[0]!.hospital_record_id,
          email: account!.email,
          contactVerifiedAt: account!.verified_at!,
        })
      : null;
  return { notice, reason, digests };
}
