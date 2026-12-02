import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '../../generated/prisma/client.js';

/** Historical source is the only input; no current-consent backfill or domain replay. */
export class NotificationIntentService {
  constructor(private readonly prisma: PrismaClient) {}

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
        AND NOT EXISTS(SELECT 1 FROM administrative_notifications n WHERE n.source_event_id=s.source_event_id AND n.account_id=s.account_id AND n.type=s.kind AND n.assignment_id=s.assignment_id)
      ORDER BY s.captured_at,s.id LIMIT ${limit}
    `;
    for (const source of sources) await this.materializeSource(source.id);
    return sources.length;
  }
}
