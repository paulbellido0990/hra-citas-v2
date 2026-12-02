import { httpClient } from '../../shared/api/httpClient';

export type NotificationType = 'CONFIRMATION' | 'REMINDER' | 'RESCHEDULED' | 'IMPACT' | 'CANCELLED';

export type NotificationState =
  | 'PENDING'
  | 'PROCESSING'
  | 'RETRY_WAIT'
  | 'ACCEPTED'
  | 'SUPPRESSED'
  | 'EXPIRED'
  | 'FAILED_FINAL'
  | 'UNCERTAIN';

export type NotificationStartCertainty = 'CONFIRMED' | 'NOT_STARTED' | 'UNKNOWN';
export type NotificationAcceptanceCertainty = 'ACCEPTED' | 'NOT_COMMITTED' | 'UNKNOWN';

export type NotificationReason =
  | 'NONE'
  | 'CONSENT_INELIGIBLE'
  | 'ACCOUNT_INELIGIBLE'
  | 'CONTACT_CHANGED'
  | 'LINK_CHANGED'
  | 'EVENT_OBSOLETE'
  | 'WINDOW_CLOSED'
  | 'REFERRAL_UNVERIFIED'
  | 'PREPARED'
  | 'TRANSIENT_FAILURE'
  | 'PERMANENT_FAILURE'
  | 'OUTCOME_UNKNOWN'
  | 'BUDGET_EXHAUSTED'
  | 'CAPTURE_ACCEPTED'
  | 'RECOVERY_REQUESTED';

export interface NotificationView {
  id: string;
  type: NotificationType;
  state: NotificationState;
  version: number;
  budgetUsed: number;
  confirmedStarts: number;
  unknownStarts: number;
  createdAt: string;
  eligibleAt: string;
  expiresAt: string;
  nextAttemptAt: string | null;
  resourceStartedAt: string | null;
  startCertainty: NotificationStartCertainty;
  acceptanceCertainty: NotificationAcceptanceCertainty;
  reasonCode: NotificationReason;
  correlationId: string;
}

export interface NotificationPage {
  items: NotificationView[];
  nextCursor: string | null;
}

export interface RecoveryView {
  id: string;
  state: 'EVALUATION_QUEUED';
  version: number;
  correlationId: string;
}

function createIdempotencyKey(prefix: string): string {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}-${random}`;
}

export const notificationsApi = {
  async list(params?: {
    state?: NotificationState | '';
    limit?: number;
    cursor?: string | null;
  }): Promise<NotificationPage> {
    const query = new URLSearchParams();
    if (params?.state) query.set('state', params.state);
    if (params?.limit) query.set('limit', String(params.limit));
    if (params?.cursor) query.set('cursor', params.cursor);
    const qs = query.toString();
    const res = await httpClient.get<NotificationPage>(`/admin/notifications${qs ? `?${qs}` : ''}`);
    return res.data;
  },

  async get(notificationId: string): Promise<NotificationView> {
    const res = await httpClient.get<NotificationView>(
      `/admin/notifications/${encodeURIComponent(notificationId)}`,
    );
    return res.data;
  },

  async requestRecovery(
    notificationId: string,
    expectedVersion: number,
    idempotencyKey = createIdempotencyKey('notif-recover'),
  ): Promise<RecoveryView> {
    const res = await httpClient.post<RecoveryView>(
      `/admin/notifications/${encodeURIComponent(notificationId)}/recover`,
      { expectedVersion },
      { idempotencyKey },
    );
    return res.data;
  },
};
