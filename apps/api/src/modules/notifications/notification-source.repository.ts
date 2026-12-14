import { createHash, randomUUID } from 'node:crypto';
import type { NotificationReason, NotificationType } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import { assertEligibilityBarrier } from '../../shared/notifications/eligibility-barrier.js';
import type {
  NotificationSourceCapturePort,
  SourceCaptureContext,
} from '../../shared/notifications/source-capture.port.js';

type Source = {
  id: string;
  appointmentId: string;
  assignmentId: string;
  establishmentId: string;
  kind: string;
  eventAt: string;
  startsAt: string;
  assignmentRecordedAt: string;
  impactEffectiveAt: string | null;
  impactResolved: boolean;
  accountId: string | null;
  linkId: string | null;
  email: string | null;
  active: boolean;
  verified: boolean;
  patientRole: boolean;
  synthetic: boolean;
  consentId: string | null;
  consentSequence: number | null;
  consentVersion: string | null;
  currentConsentVersion: string | null;
  consentRevision: number | null;
  granted: boolean | null;
  eventGranted: boolean | null;
  referralId: string | null;
  schedulingAttemptId: string | null;
  correlationId: string;
};
const kinds: Record<string, NotificationType> = {
  CONFIRMED: 'CONFIRMATION',
  RESCHEDULED: 'RESCHEDULED',
  CANCELLED: 'CANCELLED',
  IMPACT_OPENED: 'IMPACT',
};

/** Only domain identity/time are accepted. Current eligibility is read under the outer gate. */
export class NotificationSourceRepository implements NotificationSourceCapturePort {
  constructor(
    private readonly referredCoherent?: (
      tx: SourceCaptureContext['tx'],
      referralId: string,
      appointmentId: string,
    ) => Promise<boolean>,
    private readonly allowRealEmails = false,
  ) {}
  async capture(context: SourceCaptureContext, sourceEventId: string): Promise<void> {
    try {
      await this.captureInTransaction(context, sourceEventId);
    } catch {
      throw new HttpError(
        503,
        'NOTIFICATION_SOURCE_UNAVAILABLE',
        'No se pudo conservar la evidencia administrativa del evento.',
      );
    }
  }

  private async captureInTransaction(
    { tx, barrier }: SourceCaptureContext,
    sourceEventId: string,
  ): Promise<void> {
    assertEligibilityBarrier(tx, barrier);
    const [schema] = await tx.$queryRaw<
      { available: boolean }[]
    >`SELECT to_regclass('public.notification_mechanism_states') IS NOT NULL AS available`;
    if (!schema?.available) return;
    const state = await tx.notificationMechanismState.findUnique({ where: { id: 1 } });
    if (!state?.enabled || !state.activatedFrom) return;
    if (state.codeContractVersion !== 'spec007/v1')
      throw new Error('Incompatible notification source contract.');
    const rows = await tx.$queryRaw<Source[]>`
      SELECT e.id,e.appointment_id AS "appointmentId",a.id AS "assignmentId",h.id AS "establishmentId",
        e.kind::text AS kind,to_char(e.recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "eventAt",
        to_char(a.starts_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "startsAt",
        to_char(a.recorded_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "assignmentRecordedAt",
        CASE WHEN imp.effective_at IS NOT NULL THEN to_char(imp.effective_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') ELSE NULL END AS "impactEffectiveAt",
        (imp.resolved_at IS NOT NULL) AS "impactResolved",
        d.id AS "accountId",l.id AS "linkId",d.email,d.status='ACTIVE' AS active,
        d.contact_verified_at IS NOT NULL AS verified,r.is_synthetic AS synthetic,
        EXISTS(SELECT 1 FROM account_roles ar JOIN roles role ON role.id=ar.role_id WHERE ar.account_id=d.id AND role.code='PACIENTE') AS "patientRole",
        ce.id AS "consentId",ce.sequence AS "consentSequence",ce.consent_version AS "consentVersion",
        c.version AS "consentRevision",c.consent_version AS "currentConsentVersion",c.granted,ce.granted AS "eventGranted",
        p.referral_id AS "referralId",attempt.id AS "schedulingAttemptId",e.correlation_id AS "correlationId"
      FROM appointment_events e JOIN appointments p ON p.id=e.appointment_id
      JOIN appointment_assignments a ON a.id=COALESCE(e.to_assignment_id,e.from_assignment_id) AND a.appointment_id=p.id
      CROSS JOIN hra_establishment h
      JOIN hospital_records r ON r.id=p.patient_id
      LEFT JOIN account_hospital_links l ON l.hospital_record_id=p.patient_id
      LEFT JOIN digital_accounts d ON d.id=l.account_id
      LEFT JOIN patient_notification_consents c ON c.account_id=d.id
      LEFT JOIN referral_scheduling_attempts attempt ON attempt.appointment_id=p.id AND attempt.referral_id=p.referral_id AND attempt.status='COMMITTED'
      LEFT JOIN LATERAL(SELECT effective_at,resolved_at FROM appointment_impacts WHERE appointment_id=p.id AND assignment_id=a.id ORDER BY detected_at DESC,id DESC LIMIT 1) imp ON e.kind='IMPACT_OPENED'
      LEFT JOIN LATERAL(SELECT * FROM patient_notification_consent_events history WHERE history.account_id=d.id ORDER BY sequence DESC LIMIT 1) ce ON true
      WHERE e.id=${sourceEventId}::uuid AND h.singleton_key=1
        AND e.recorded_at>=(SELECT activated_from FROM notification_mechanism_states WHERE id=1)
    `;
    const row = rows[0];
    if (!row) {
      const [event] = await tx.$queryRaw<
        { legacy: boolean }[]
      >`SELECT recorded_at<(SELECT activated_from FROM notification_mechanism_states WHERE id=1) AS legacy FROM appointment_events WHERE id=${sourceEventId}::uuid`;
      if (event?.legacy) return;
      throw new Error('Missing or inconsistent notification source event.');
    }
    const kind = kinds[row.kind];
    if (!kind) return;
    const emailRe = this.allowRealEmails
      ? /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/
      : /^[^\s@<>]+@synthetic\.hra\.local$/;
    let reason: NotificationReason = 'NONE';
    if (kind === 'IMPACT' && row.impactResolved) reason = 'EVENT_OBSOLETE';
    else if (!row.linkId || !row.accountId) reason = 'LINK_CHANGED';
    else if (!row.active || !row.patientRole || !row.synthetic) reason = 'ACCOUNT_INELIGIBLE';
    else if (!row.verified || !row.email || !emailRe.test(row.email)) reason = 'CONTACT_CHANGED';
    else if (
      !row.granted ||
      !row.eventGranted ||
      !row.consentId ||
      row.consentVersion !== 'optin-v1' ||
      row.currentConsentVersion !== 'optin-v1'
    )
      reason = 'CONSENT_INELIGIBLE';
    if (
      reason === 'NONE' &&
      row.referralId &&
      (!row.schedulingAttemptId ||
        !this.referredCoherent ||
        !(await this.referredCoherent(tx, row.referralId, row.appointmentId)))
    )
      reason = 'REFERRAL_UNVERIFIED';
    const eligible = reason === 'NONE',
      id = randomUUID();
    const accountId = eligible ? row.accountId : null,
      linkId = eligible ? row.linkId : null,
      email = eligible ? row.email : null;
    const consentId = eligible ? row.consentId : null,
      sequence = eligible ? row.consentSequence : null,
      version = eligible ? row.consentVersion : null,
      revision = eligible ? row.consentRevision : null;
    const digest = createHash('sha256')
      .update(
        JSON.stringify([
          row.referralId ? 'notification-source/v1:referred' : 'notification-source/v1',
          row.id,
          row.appointmentId,
          row.assignmentId,
          kind,
          row.eventAt,
          row.startsAt,
          row.assignmentRecordedAt,
          accountId,
          linkId,
          email,
          consentId,
          sequence,
          version,
          revision,
          reason,
          row.referralId,
          ...(row.referralId ? [row.schedulingAttemptId] : []),
          ...(kind === 'IMPACT' ? [row.impactEffectiveAt] : []),
        ]),
      )
      .digest('hex');
    await tx.$executeRaw`
      INSERT INTO notification_source_snapshots
        (id,source_event_id,establishment_id,appointment_id,assignment_id,kind,event_at,starts_at,assignment_recorded_at,impact_effective_at,
         account_id,link_id,verified_email,consent_event_id,consent_sequence,consent_version,consent_revision,decision,reason_code,referral_id,scheduling_attempt_id,correlation_id,payload_digest)
      SELECT ${id}::uuid,e.id,${row.establishmentId}::uuid,e.appointment_id,a.id,${kind}::"NotificationType",e.recorded_at,a.starts_at,a.recorded_at,imp.effective_at,
        ${accountId}::uuid,${linkId}::uuid,${email},${consentId}::uuid,${sequence},${version},${revision},${eligible ? 'ELIGIBLE' : 'INELIGIBLE'},${reason}::"NotificationReason",${row.referralId}::uuid,${row.schedulingAttemptId}::uuid,e.correlation_id,${digest}
      FROM appointment_events e
      JOIN appointment_assignments a ON a.id=${row.assignmentId}::uuid
      LEFT JOIN LATERAL(SELECT effective_at FROM appointment_impacts WHERE appointment_id=e.appointment_id AND assignment_id=a.id ORDER BY detected_at DESC,id DESC LIMIT 1) imp ON e.kind='IMPACT_OPENED'
      WHERE e.id=${sourceEventId}::uuid
      ON CONFLICT(source_event_id) DO NOTHING
    `;
  }
}
