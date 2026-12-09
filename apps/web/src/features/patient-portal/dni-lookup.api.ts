import { httpClient } from '../../shared/api/httpClient';
import type { HospitalRecordDataSource } from './patient-portal.api';

export type DniLookupPurposeCode =
  | 'ADMISSION_NEW_RECORD'
  | 'ADMISSION_RECORD_CORRECTION'
  | 'ADMISSION_IDENTITY_ASSISTANCE';

export interface DniLookupRequestPayload {
  syntheticDni: string;
  purposeCode: DniLookupPurposeCode;
  consentAttestation: {
    attested: true;
    attestationId: string;
    basisType: 'SYNTHETIC_EXPLICIT_CONSENT';
    targetScope: 'SINGLE_DNI_LOOKUP';
  };
}

export interface DniLookupMatchedResponse {
  status: 'MATCHED';
  operationalMode: 'stub' | 'sandbox' | 'live';
  dataSource: HospitalRecordDataSource;
  observedAt: string;
  expiresAt: string;
  freshnessWindowSeconds: number;
  manualFallbackAllowed: true;
  institutionalNotice: string;
  normalizedIdentity: {
    fullName: string;
    givenNames?: string;
    paternalSurname?: string;
    maternalSurname?: string;
  };
  provenanceReceipt: string;
}

export interface DniLookupNotFoundResponse {
  status: 'NOT_FOUND';
  operationalMode: 'stub' | 'sandbox' | 'live';
  dataSource: HospitalRecordDataSource;
  observedAt: string;
  manualFallbackAllowed: true;
  institutionalNotice: string;
}

export type DniLookupResponse = DniLookupMatchedResponse | DniLookupNotFoundResponse;

export function createAttestationUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return '00000000-0000-4000-8000-000000000000';
}

export const dniLookupApi = {
  async lookup(payload: DniLookupRequestPayload): Promise<DniLookupResponse> {
    const response = await httpClient.post<DniLookupResponse>(
      '/admin/hospital-records/dni-lookup',
      payload,
    );
    return response.data;
  },

  async invalidate(): Promise<void> {
    await httpClient.post<void>('/admin/hospital-records/dni-lookup/invalidate');
  },
};
