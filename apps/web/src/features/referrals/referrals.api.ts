import { httpClient } from '../../shared/api/httpClient';

export const referralRoot = '/admin/referrals';
export const simulationLabel = 'Referencia simulada - no es REFCON oficial';
export const referralStates = {
  RECEIVED: 'Recibida',
  IN_REVIEW: 'En evaluación',
  OBSERVED: 'Observada',
  ACCEPTED: 'Aceptada',
  REJECTED: 'Rechazada',
  CLOSED: 'Cerrada',
};

export type Page<T> = { items: T[]; nextCursor: string | null };
export type ReferralOrigin = { originId: string; label: string; code: string };
export type WorkItem = {
  referralId: string;
  folio: string;
  originLabel: string;
  requestedSpecialtyId: string;
  receivedAt: string;
  state: keyof typeof referralStates;
  version: number;
};
export type WorkDetail = {
  item: WorkItem;
  patientId: string;
  revision: { ordinal: number; issueDate: string; sourceRef: string; sourceReceivedAt: string };
  identityError: boolean;
  programming:
    'NOT_SCHEDULED' | 'PENDING_VERIFICATION' | 'CONFIRMED' | 'CANCELLED' | 'ATTENDED' | 'NO_SHOW';
  consistencyIncident: boolean;
  pendingAttemptId: string | null;
  return: { outcome: 'ATTENDED' | 'NO_SHOW'; simulationLabel: string } | null;
};

export async function listReferralOrigins(cursor: string | null = null) {
  const params = new URLSearchParams({ limit: '50' });
  if (cursor) params.set('cursor', cursor);
  return (await httpClient.get<Page<ReferralOrigin>>(referralRoot + '/origins?' + params)).data;
}

export const receiptSources = [
  ['SYN-SOURCE-001', 'Fuente sintética 1'],
  ['SYN-SOURCE-002', 'Fuente sintética 2'],
] as const;
