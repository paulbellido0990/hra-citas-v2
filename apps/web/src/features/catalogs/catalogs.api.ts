import { httpClient, type HttpResponseEnvelope } from '../../shared/api/httpClient';

export type EstablishmentOperationalStatus = 'OPERATIONAL' | 'SCHEDULED_MAINTENANCE';
export type CatalogStatusFilter = 'ALL' | 'ACTIVE' | 'INACTIVE';

export interface EstablishmentDto {
  id: string;
  institutionalCode: string;
  name: string;
  address: string;
  contactChannel: string;
  generalHours: string;
  operationalStatus: EstablishmentOperationalStatus;
  isSynthetic: true;
  createdAt: string;
  updatedAt: string;
}

export interface UpdateEstablishmentPayload {
  name: string;
  address: string;
  contactChannel: string;
  generalHours: string;
  operationalStatus: EstablishmentOperationalStatus;
}

export interface SpecialtyDto {
  id: string;
  establishmentId: string;
  code: string;
  name: string;
  description: string | null;
  isActive: boolean;
  deactivatedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SpecialtyPageDto {
  items: SpecialtyDto[];
  nextCursor: string | null;
}

export interface CreateSpecialtyPayload {
  code: string;
  name: string;
  description?: string | null;
}

export interface UpdateSpecialtyPayload {
  code?: string;
  name?: string;
  description?: string | null;
}

export interface ConsultationRoomDto {
  id: string;
  establishmentId: string;
  specialtyId: string;
  specialtyCode: string;
  specialtyName: string;
  code: string;
  name: string;
  internalLocation: string;
  isActive: boolean;
  deactivatedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ConsultationRoomPageDto {
  items: ConsultationRoomDto[];
  nextCursor: string | null;
}

export interface CreateConsultationRoomPayload {
  specialtyId: string;
  code: string;
  name: string;
  internalLocation: string;
}

export interface UpdateConsultationRoomPayload {
  specialtyId?: string;
  code?: string;
  name?: string;
  internalLocation?: string;
}

function buildQuery(params: Record<string, string | number | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && String(value).trim().length > 0) {
      search.set(key, String(value));
    }
  }
  const encoded = search.toString();
  return encoded ? `?${encoded}` : '';
}

export function createIdempotencyKey(prefix: string): string {
  const suffix =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2, 14)}`;
  return `${prefix}-${suffix}`.slice(0, 128);
}

export const catalogsApi = {
  getEstablishment(): Promise<HttpResponseEnvelope<EstablishmentDto>> {
    return httpClient.get<EstablishmentDto>('/establishment');
  },

  updateEstablishment(
    payload: UpdateEstablishmentPayload,
    idempotencyKey = createIdempotencyKey('est-update'),
  ): Promise<HttpResponseEnvelope<EstablishmentDto>> {
    return httpClient.put<EstablishmentDto, UpdateEstablishmentPayload>(
      '/admin/establishment',
      payload,
      { idempotencyKey },
    );
  },

  listActiveSpecialties(filters?: {
    search?: string;
    cursor?: string;
    limit?: number;
  }): Promise<HttpResponseEnvelope<SpecialtyPageDto>> {
    return httpClient.get<SpecialtyPageDto>(`/catalogs/specialties${buildQuery(filters ?? {})}`);
  },

  listActiveConsultationRooms(filters?: {
    specialtyId?: string;
    search?: string;
    cursor?: string;
    limit?: number;
  }): Promise<HttpResponseEnvelope<ConsultationRoomPageDto>> {
    return httpClient.get<ConsultationRoomPageDto>(
      `/catalogs/consultation-rooms${buildQuery(filters ?? {})}`,
    );
  },

  listAdminSpecialties(filters?: {
    status?: CatalogStatusFilter;
    search?: string;
    cursor?: string;
    limit?: number;
  }): Promise<HttpResponseEnvelope<SpecialtyPageDto>> {
    return httpClient.get<SpecialtyPageDto>(`/admin/specialties${buildQuery(filters ?? {})}`);
  },

  createSpecialty(
    payload: CreateSpecialtyPayload,
    idempotencyKey = createIdempotencyKey('spec-create'),
  ): Promise<HttpResponseEnvelope<SpecialtyDto>> {
    return httpClient.post<SpecialtyDto, CreateSpecialtyPayload>('/admin/specialties', payload, {
      idempotencyKey,
    });
  },

  updateSpecialty(
    specialtyId: string,
    payload: UpdateSpecialtyPayload,
    idempotencyKey = createIdempotencyKey('spec-update'),
  ): Promise<HttpResponseEnvelope<SpecialtyDto>> {
    return httpClient.patch<SpecialtyDto, UpdateSpecialtyPayload>(
      `/admin/specialties/${specialtyId}`,
      payload,
      { idempotencyKey },
    );
  },

  deactivateSpecialty(
    specialtyId: string,
    idempotencyKey = createIdempotencyKey('spec-deact'),
  ): Promise<HttpResponseEnvelope<SpecialtyDto>> {
    return httpClient.post<SpecialtyDto>(
      `/admin/specialties/${specialtyId}/deactivate`,
      undefined,
      { idempotencyKey },
    );
  },

  reactivateSpecialty(
    specialtyId: string,
    idempotencyKey = createIdempotencyKey('spec-react'),
  ): Promise<HttpResponseEnvelope<SpecialtyDto>> {
    return httpClient.post<SpecialtyDto>(
      `/admin/specialties/${specialtyId}/reactivate`,
      undefined,
      { idempotencyKey },
    );
  },

  listAdminConsultationRooms(filters?: {
    specialtyId?: string;
    status?: CatalogStatusFilter;
    search?: string;
    cursor?: string;
    limit?: number;
  }): Promise<HttpResponseEnvelope<ConsultationRoomPageDto>> {
    return httpClient.get<ConsultationRoomPageDto>(
      `/admin/consultation-rooms${buildQuery(filters ?? {})}`,
    );
  },

  createConsultationRoom(
    payload: CreateConsultationRoomPayload,
    idempotencyKey = createIdempotencyKey('room-create'),
  ): Promise<HttpResponseEnvelope<ConsultationRoomDto>> {
    return httpClient.post<ConsultationRoomDto, CreateConsultationRoomPayload>(
      '/admin/consultation-rooms',
      payload,
      { idempotencyKey },
    );
  },

  updateConsultationRoom(
    roomId: string,
    payload: UpdateConsultationRoomPayload,
    idempotencyKey = createIdempotencyKey('room-update'),
  ): Promise<HttpResponseEnvelope<ConsultationRoomDto>> {
    return httpClient.patch<ConsultationRoomDto, UpdateConsultationRoomPayload>(
      `/admin/consultation-rooms/${roomId}`,
      payload,
      { idempotencyKey },
    );
  },

  deactivateConsultationRoom(
    roomId: string,
    idempotencyKey = createIdempotencyKey('room-deact'),
  ): Promise<HttpResponseEnvelope<ConsultationRoomDto>> {
    return httpClient.post<ConsultationRoomDto>(
      `/admin/consultation-rooms/${roomId}/deactivate`,
      undefined,
      { idempotencyKey },
    );
  },

  reactivateConsultationRoom(
    roomId: string,
    idempotencyKey = createIdempotencyKey('room-react'),
  ): Promise<HttpResponseEnvelope<ConsultationRoomDto>> {
    return httpClient.post<ConsultationRoomDto>(
      `/admin/consultation-rooms/${roomId}/reactivate`,
      undefined,
      { idempotencyKey },
    );
  },
};
