import { httpClient } from '../../shared/api/httpClient';

export type HospitalRecordDataSource =
  | 'MANUAL_HRA'
  | 'DEMO_SEED'
  | 'LEGACY_PRE_SPEC006'
  | 'DNI_ADAPTER_STUB'
  | 'DNI_ADAPTER_SANDBOX'
  | 'DNI_ADAPTER_API_PERU';

export type SisCoverageDisplayStatus =
  'SIS_SIMULATED_ELIGIBLE' | 'SIS_UNVERIFIED' | 'SIS_SIMULATED_INELIGIBLE';

export type HospitalRecordCorrectionReason =
  'NAME_TYPO_CORRECTION' | 'SIS_COVERAGE_VERIFICATION_UPDATE' | 'ADMINISTRATIVE_DATA_CORRECTION';

export interface SisCoverageProjection {
  status: SisCoverageDisplayStatus;
  label: string;
  simulationDisclaimer: string;
  effectiveFrom: string | null;
}

export interface OwnHospitalRecordSummary {
  id: string;
  hraHistoryCode: string;
  maskedSyntheticDni: string;
  fullName: string;
  dataSource: HospitalRecordDataSource;
  dataRecordedAt: string;
  lastCorrectionSource: HospitalRecordDataSource | null;
  lastCorrectedAt: string | null;
  updatedAt: string;
  sisCoverage: SisCoverageProjection;
}

export interface PortalAppointmentPreview {
  appointmentId: string;
  ticketId: string;
  specialty: string;
  localDate: string;
  startsAt: string;
  state: 'CONFIRMED' | 'CANCELLED' | 'ATTENDED' | 'NO_SHOW';
  impactPending: boolean;
}

export interface PortalReferralPreview {
  referralId: string;
  folio: string;
  state: 'RECEIVED' | 'IN_REVIEW' | 'OBSERVED' | 'ACCEPTED' | 'REJECTED' | 'CLOSED';
  programming:
    'NOT_SCHEDULED' | 'PENDING_VERIFICATION' | 'CONFIRMED' | 'CANCELLED' | 'ATTENDED' | 'NO_SHOW';
  appointmentId: string | null;
  ticketId: string | null;
}

export interface NotificationConsentSummary {
  granted: boolean;
  channel: 'VERIFIED_ACCOUNT_EMAIL';
  verifiedEmail: string;
  consentVersion: 'optin-v1';
  version: number;
  grantedAt: string | null;
  revokedAt: string | null;
  updatedAt: string | null;
  deliveryActive: boolean;
  deliveryNotice: string;
}

export interface NotificationConsentEventItem {
  sequence: number;
  granted: boolean;
  consentVersion: 'optin-v1';
  channel: 'VERIFIED_ACCOUNT_EMAIL';
  occurredAt: string;
  correlationId: string;
}

export interface NotificationConsentResponse {
  consent: NotificationConsentSummary;
  history: NotificationConsentEventItem[];
}

export interface PatientPortalSummaryResponse {
  simulationLabel: string;
  account: {
    id: string;
    verifiedEmail: string;
    hasLinkedHospitalRecord: boolean;
  };
  hospitalRecord: OwnHospitalRecordSummary | null;
  linkingGuidance: string | null;
  notificationConsent: NotificationConsentSummary;
  activity: {
    totalAppointmentsCount: number;
    pendingImpactsCount: number;
    upcomingConfirmedAppointments: PortalAppointmentPreview[];
    activeReferralsCount: number;
    acceptedWithoutAppointmentCount: number;
    pendingVerificationReferralsCount: number;
    latestReferrals: PortalReferralPreview[];
  };
}

export interface AdminHospitalRecordResponse {
  id: string;
  hraHistoryCode: string;
  maskedSyntheticDni: string;
  fullName: string;
  isSynthetic: true;
  dataSource: HospitalRecordDataSource;
  dataRecordedAt: string;
  lastCorrectionSource: HospitalRecordDataSource | null;
  lastCorrectedAt: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
  hasLinkedAccount: boolean;
  sisCoverage: SisCoverageProjection;
}

export interface HospitalRecordCorrectionItem {
  id: string;
  sequence: number;
  actorAccountId: string;
  reasonCode: HospitalRecordCorrectionReason;
  changedFields: ('fullName' | 'sisCoverageStatus')[];
  sisStatusBefore: SisCoverageDisplayStatus | null;
  sisStatusAfter: SisCoverageDisplayStatus | null;
  dataSource: HospitalRecordDataSource;
  occurredAt: string;
  correlationId: string;
}

export interface HospitalRecordCorrectionPageResponse {
  items: HospitalRecordCorrectionItem[];
  nextCursor: string | null;
}

function createIdempotencyKey(prefix: string): string {
  const random =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
  return `${prefix}-${random}`;
}

export const patientPortalApi = {
  async getSummary(): Promise<PatientPortalSummaryResponse> {
    const response = await httpClient.get<PatientPortalSummaryResponse>('/patient-portal/summary');
    return response.data;
  },

  async getNotificationConsent(): Promise<NotificationConsentResponse> {
    const response = await httpClient.get<NotificationConsentResponse>(
      '/patient-portal/notification-consent',
    );
    return response.data;
  },

  async updateNotificationConsent(
    input: { granted: boolean; expectedVersion: number; consentVersion: 'optin-v1' },
    idempotencyKey = createIdempotencyKey('optin'),
  ): Promise<NotificationConsentResponse> {
    const response = await httpClient.put<NotificationConsentResponse>(
      '/patient-portal/notification-consent',
      input,
      { idempotencyKey },
    );
    return response.data;
  },

  async createSyntheticHospitalRecord(
    input: {
      syntheticDni: string;
      hraHistoryCode: string;
      fullName: string;
      sisCoverageStatus?: SisCoverageDisplayStatus;
      provenanceReceipt?: string;
    },
    idempotencyKey = createIdempotencyKey('hr-create'),
  ): Promise<AdminHospitalRecordResponse> {
    const response = await httpClient.post<AdminHospitalRecordResponse>(
      '/admin/hospital-records',
      input,
      { idempotencyKey },
    );
    return response.data;
  },

  async lookupSyntheticHospitalRecord(input: {
    kind: 'SYNTHETIC_DNI' | 'HRA_HISTORY_CODE';
    value: string;
  }): Promise<AdminHospitalRecordResponse> {
    const response = await httpClient.post<AdminHospitalRecordResponse>(
      '/admin/hospital-records/lookup',
      input,
    );
    return response.data;
  },

  async getAdminHospitalRecord(recordId: string): Promise<AdminHospitalRecordResponse> {
    const response = await httpClient.get<AdminHospitalRecordResponse>(
      `/admin/hospital-records/${encodeURIComponent(recordId)}`,
    );
    return response.data;
  },

  async correctSyntheticHospitalRecord(
    recordId: string,
    input: {
      expectedVersion: number;
      reasonCode: HospitalRecordCorrectionReason;
      fullName?: string;
      sisCoverageStatus?: SisCoverageDisplayStatus;
      provenanceReceipt?: string;
    },
    idempotencyKey = createIdempotencyKey('hr-correct'),
  ): Promise<AdminHospitalRecordResponse> {
    const response = await httpClient.patch<AdminHospitalRecordResponse>(
      `/admin/hospital-records/${encodeURIComponent(recordId)}`,
      input,
      { idempotencyKey },
    );
    return response.data;
  },

  async listHospitalRecordCorrections(
    recordId: string,
    params?: { cursor?: string; limit?: number },
  ): Promise<HospitalRecordCorrectionPageResponse> {
    const query = new URLSearchParams();
    if (params?.cursor) query.set('cursor', params.cursor);
    if (params?.limit !== undefined) query.set('limit', String(params.limit));
    const suffix = query.toString() ? `?${query.toString()}` : '';
    const response = await httpClient.get<HospitalRecordCorrectionPageResponse>(
      `/admin/hospital-records/${encodeURIComponent(recordId)}/corrections${suffix}`,
    );
    return response.data;
  },
};
