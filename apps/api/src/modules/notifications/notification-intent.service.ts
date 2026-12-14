import { randomUUID } from 'node:crypto';
import type {
  NotificationReason,
  NotificationState,
  PrismaClient,
} from '../../generated/prisma/client.js';
import { acquireEligibilityBarrier } from '../../shared/notifications/eligibility-barrier.js';
import { evaluateCurrentEligibility } from './notification-eligibility.js';
import type { NotificationEvidenceRepository } from './notification-evidence.repository.js';
import { notificationWindow } from './notification-policy.js';

/** Historical source is the only input; no current-consent backfill or domain replay. */
export class NotificationIntentService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly evidence?: NotificationEvidenceRepository,
    private readonly allowRealEmails = false,
  ) {}

  async materializeSource(sourceId: string) {
    const source = await this.prisma.notificationSourceSnapshot.findUnique({
      where: { id: sourceId },
    });
    if (!source || source.decision !== 'ELIGIBLE' || !source.accountId) return null;
    await this.prisma.$executeRaw`
      INSERT INTO administrative_notifications
        (id,source_snapshot_id,source_event_id,account_id,assignment_id,type,establishment_id,link_id,
         recipient_email,consent_event_id,consent_revision,eligible_at,expires_at,event_at,starts_at,correlation_id)
      SELECT ${randomUUID()}::uuid,id,source_event_id,account_id,assignment_id,kind,establishment_id,link_id,
        verified_email,consent_event_id,consent_revision,event_at,LEAST(event_at+interval '24 hours',starts_at),event_at,starts_at,correlation_id
      FROM notification_source_snapshots WHERE id=${sourceId}::uuid AND decision='ELIGIBLE'
      ON CONFLICT(source_event_id,account_id,type,assignment_id) DO NOTHING
    `;
    if (
      (source.kind === 'CONFIRMATION' || source.kind === 'RESCHEDULED') &&
      notificationWindow('REMINDER', source.eventAt, source.startsAt, source.assignmentRecordedAt)
    ) {
      // Compute reminder window in SQL to preserve exact PostgreSQL microsecond timestamps.
      await this.prisma.$executeRaw`
        INSERT INTO administrative_notifications
          (id,source_snapshot_id,source_event_id,account_id,assignment_id,type,establishment_id,link_id,
           recipient_email,consent_event_id,consent_revision,eligible_at,expires_at,event_at,starts_at,correlation_id)
        SELECT ${randomUUID()}::uuid,id,source_event_id,account_id,assignment_id,'REMINDER'::"NotificationType",establishment_id,link_id,
          verified_email,consent_event_id,consent_revision,starts_at-interval '24 hours',starts_at-interval '2 hours',event_at,starts_at,correlation_id
        FROM notification_source_snapshots
        WHERE id=${sourceId}::uuid AND decision='ELIGIBLE' AND kind IN ('CONFIRMATION','RESCHEDULED')
          AND starts_at-assignment_recorded_at>=interval '24 hours'
        ON CONFLICT DO NOTHING
      `;
    }
    return this.prisma.administrativeNotification.findUnique({
      where: {
        sourceEventId_accountId_type_assignmentId: {
          sourceEventId: source.sourceEventId,
          accountId: source.accountId,
          type: source.kind,
          assignmentId: source.assignmentId,
        },
      },
    });
  }

  async consumeSources(limit = 25) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 25)
      throw new Error('Notification batch outside approved bound.');
    // Discovery holds no account/HRA locks; uniqueness is enforced by the write, never a timer.
    const sources = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT s.id FROM notification_source_snapshots s WHERE s.decision='ELIGIBLE'
        AND (
          NOT EXISTS(SELECT 1 FROM administrative_notifications n WHERE n.source_event_id=s.source_event_id AND n.account_id=s.account_id AND n.type=s.kind AND n.assignment_id=s.assignment_id)
          OR (
            s.kind IN ('CONFIRMATION','RESCHEDULED')
            AND s.starts_at-s.assignment_recorded_at>=interval '24 hours'
            AND NOT EXISTS(SELECT 1 FROM administrative_notifications r WHERE r.account_id=s.account_id AND r.assignment_id=s.assignment_id AND r.type='REMINDER')
          )
        )
      ORDER BY s.captured_at,s.id LIMIT ${limit}
    `;
    for (const source of sources) await this.materializeSource(source.id);
    return sources.length;
  }

  /** Evaluates current account/contact/link/consent epoch in global D2 order and suppresses PENDING/RETRY_WAIT without spending slots. */
  async suppressIfIneligible(
    notificationId: string,
  ): Promise<{ suppressed: boolean; reason: NotificationReason }> {
    const candidate = await this.prisma.$queryRaw<
      { account_id: string; establishment_id: string; link_id: string; appointment_id: string }[]
    >`SELECT n.account_id,n.establishment_id,n.link_id,s.appointment_id
      FROM administrative_notifications n JOIN notification_source_snapshots s ON s.id=n.source_snapshot_id
      WHERE n.id=${notificationId}::uuid`;
    const initial = candidate[0];
    if (!initial) return { suppressed: false, reason: 'NONE' };

    return this.prisma.$transaction(async (tx) => {
      await acquireEligibilityBarrier(tx, 'SHARED');
      const [account] = await tx.$queryRaw<
        { status: string; email: string; verified_at: string | null }[]
      >`SELECT status::text AS status,email,
          to_char(contact_verified_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS verified_at
        FROM digital_accounts WHERE id=${initial.account_id}::uuid FOR UPDATE`;
      const roles = await tx.$queryRaw<{ code: string }[]>`
        SELECT role.code::text AS code FROM account_roles ar JOIN roles role ON role.id=ar.role_id
        WHERE ar.account_id=${initial.account_id}::uuid FOR SHARE OF ar,role`;
      await tx.$queryRaw`SELECT id FROM hra_establishment WHERE id=${initial.establishment_id}::uuid FOR UPDATE`;
      const [link] = await tx.$queryRaw<{ is_synthetic: boolean }[]>`
        SELECT h.is_synthetic FROM account_hospital_links l
        JOIN hospital_records h ON h.id=l.hospital_record_id
        JOIN appointments p ON p.patient_id=l.hospital_record_id
        WHERE l.account_id=${initial.account_id}::uuid AND l.id=${initial.link_id}::uuid
          AND p.id=${initial.appointment_id}::uuid`;
      const [consent] = await tx.$queryRaw<
        {
          granted: boolean;
          version: number;
          consent_version: string;
          event_id: string | null;
          event_granted: boolean | null;
        }[]
      >`SELECT c.granted,c.version,c.consent_version,e.id AS event_id,e.granted AS event_granted
        FROM patient_notification_consents c
        LEFT JOIN LATERAL(SELECT id,granted FROM patient_notification_consent_events
          WHERE account_id=c.account_id ORDER BY sequence DESC LIMIT 1) e ON true
        WHERE c.account_id=${initial.account_id}::uuid`;
      const [mechanism] = await tx.$queryRaw<
        { enabled: boolean; code_contract_version: string; activated_from: Date | null }[]
      >`SELECT enabled,code_contract_version,activated_from FROM notification_mechanism_states WHERE id=1`;
      const [notice] = await tx.$queryRaw<
        {
          id: string;
          state: NotificationState;
          recipient_email: string;
          consent_revision: number;
          consent_event_id: string;
          budget_used: number;
          correlation_id: string;
          active_attempt_id: string | null;
        }[]
      >`SELECT id,state,recipient_email,consent_revision,consent_event_id,budget_used,correlation_id,active_attempt_id
        FROM administrative_notifications WHERE id=${notificationId}::uuid FOR UPDATE`;
      if (
        !notice ||
        notice.active_attempt_id ||
        !['PENDING', 'RETRY_WAIT'].includes(notice.state)
      ) {
        return { suppressed: false, reason: 'NONE' };
      }
      const reason = evaluateCurrentEligibility({
        account,
        hasPatientRole: roles.some((r) => r.code === 'PACIENTE'),
        linkSynthetic: Boolean(link?.is_synthetic),
        recipientEmail: notice.recipient_email,
        expectedConsentRevision: notice.consent_revision,
        expectedConsentEventId: notice.consent_event_id,
        consent,
        mechanism,
        allowRealEmails: this.allowRealEmails,
      });
      if (reason === 'NONE') return { suppressed: false, reason: 'NONE' };
      await tx.$executeRaw`
        UPDATE administrative_notifications
        SET state='SUPPRESSED',reason_code=${reason}::"NotificationReason",next_attempt_at=NULL,
            version=version+1,updated_at=clock_timestamp()
        WHERE id=${notice.id}::uuid`;
      if (this.evidence) {
        await this.evidence.record(tx, {
          notificationId: notice.id,
          action: 'NOTIFICATION_SUPPRESSED',
          correlationId: notice.correlation_id,
          reason,
          previousState: notice.state,
          newState: 'SUPPRESSED',
          certainty: 'NOT_COMMITTED',
          metadata: { budgetUsed: notice.budget_used },
        });
      }
      return { suppressed: true, reason };
    });
  }
}
