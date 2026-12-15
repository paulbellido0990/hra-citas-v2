import { chatbotDb } from './chatbot-sql-deadline.js';
import { randomUUID } from 'node:crypto';
import { appointmentPermission } from '../appointments/appointment-authz.js';
import { authorizeInTransaction } from '../access-control/transactional-authz.js';
import {
  AuditAction,
  type AppointmentModality,
  type PrismaClient,
} from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import { runAppointmentTransaction } from '../appointments/appointment-transaction.js';
import { confirmAppointment, linkedPatient } from '../appointments/booking.service.js';
import { changeOwnAppointment, ownedAppointment } from '../appointments/lifecycle.service.js';
import type { NotificationSourceCapturePort } from '../../shared/notifications/source-capture.port.js';
import type { AuditRepository } from '../audit/audit.repository.js';
import type { ValidatedSessionContext } from '../auth/session.service.js';
import { sha256CanonicalJson, type ChatbotDraftRepository } from './chatbot-draft.repository.js';
import type { ChatbotEpochHandleRepository } from './chatbot-epoch-handle.repository.js';

export interface ChatbotConfirmationServiceDeps {
  prisma: PrismaClient;
  auditRepository: AuditRepository;
  epochHandleRepo: ChatbotEpochHandleRepository;
  draftRepo: ChatbotDraftRepository;
  notificationSource?: NotificationSourceCapturePort;
  clock?: () => Date;
}

function buildBookingSummary(params: {
  establishmentName: string;
  specialtyName: string;
  physicianOrRoom: string | null;
  startsAt: Date;
  modality: AppointmentModality;
}) {
  return {
    establishmentName: params.establishmentName,
    specialtyName: params.specialtyName,
    physicianOrRoom: params.physicianOrRoom,
    startsAt: params.startsAt.toISOString(),
    modality: params.modality,
    fictionalTariffNotice:
      params.modality === 'PARTICULAR'
        ? 'Tarifa referencial ficticia del prototipo académico (S/ 25.00 simbólico; no constituye cobro real ni verificación de elegibilidad).'
        : 'Sin cobro en el prototipo académico (modalidad sujeta a verificación real en admisión).',
  };
}

/**
 * Coordinates human-confirmed appointment booking (201 + ticketCode) and cancellation (200)
 * inside a single `SPEC-004` `withHraWriteGate` ACID transaction (RF-049, RF-050).
 */
export class ChatbotConfirmationService {
  constructor(private readonly deps: ChatbotConfirmationServiceDeps) {}

  async createBookingDraft(params: {
    session: ValidatedSessionContext;
    sessionEpoch: bigint;
    slotOpaqueHandle: string;
    modality: AppointmentModality;
  }): Promise<Record<string, unknown> | null> {
    const resolved = await this.deps.epochHandleRepo.resolveHandle({
      handleToken: params.slotOpaqueHandle,
      actorAccountId: params.session.accountId,
      sessionId: params.session.sessionId,
      resourceType: 'SLOT',
    });
    if (!resolved) {
      return null;
    }

    const slot = await chatbotDb(this.deps.prisma).availabilitySlot.findFirst({
      where: {
        id: resolved.resourceId,
        suppression: null,
        schedule: { state: 'PUBLISHED' },
      },
      include: {
        specialty: { select: { name: true } },
        physician: { select: { displayName: true } },
        room: { select: { name: true } },
        schedule: { include: { establishment: { select: { name: true } } } },
      },
    });
    if (!slot) {
      return null;
    }

    const summary = buildBookingSummary({
      establishmentName: slot.schedule.establishment.name,
      specialtyName: slot.specialty.name,
      physicianOrRoom: slot.physician?.displayName ?? slot.room?.name ?? null,
      startsAt: slot.startsAt,
      modality: params.modality,
    });

    const normalizedParams = {
      slotId: slot.id,
      modality: params.modality,
    };

    const created = await this.deps.draftRepo.createDraft({
      session: params.session,
      actorAccountId: params.session.accountId,
      sessionId: params.session.sessionId,
      expectedEpoch: params.sessionEpoch,
      operationType: 'CONFIRM_APPOINTMENT',
      normalizedParams,
      visibleSummary: summary,
    });
    if (!created) {
      return null;
    }

    return {
      draftId: created.draftId,
      operationType: 'CONFIRM_APPOINTMENT',
      paramsSha256: created.paramsSha256,
      summarySha256: created.summarySha256,
      summary,
      expiresAt: created.expiresAt.toISOString(),
      doesNotReserveSlotNotice:
        'Este borrador NO crea la cita, NO retiene el cupo ni garantiza disponibilidad hasta su confirmación humana explícita.',
    };
  }

  async createCancellationDraft(params: {
    session: ValidatedSessionContext;
    appointmentOpaqueHandle: string;
    correlationId: string;
  }): Promise<{ status: number; body: unknown }> {
    const resolved = await this.deps.epochHandleRepo.resolveHandle({
      handleToken: params.appointmentOpaqueHandle,
      actorAccountId: params.session.accountId,
      sessionId: params.session.sessionId,
      resourceType: 'APPOINTMENT',
    });
    if (!resolved) {
      return {
        status: 404,
        body: {
          code: 'HANDLE_INVALID_OR_EXPIRED',
          message: 'Referencia opaca de cita inválida o expirada.',
          correlationId: params.correlationId,
        },
      };
    }

    const link = await this.deps.prisma.accountHospitalLink.findUnique({
      where: { accountId: params.session.accountId },
      select: { hospitalRecordId: true },
    });
    if (!link) {
      return {
        status: 403,
        body: {
          code: 'FORBIDDEN',
          message: 'Se requiere registro de paciente vinculado.',
          correlationId: params.correlationId,
        },
      };
    }

    const appt = await this.deps.prisma.appointment.findFirst({
      where: { id: resolved.resourceId, patientId: link.hospitalRecordId },
      include: {
        assignments: {
          orderBy: { ordinal: 'desc' },
          take: 1,
          include: { slot: { include: { specialty: { select: { name: true } } } } },
        },
      },
    });
    if (!appt || !appt.assignments[0]) {
      return {
        status: 404,
        body: {
          code: 'DRAFT_NOT_FOUND',
          message: 'Cita propia no encontrada.',
          correlationId: params.correlationId,
        },
      };
    }
    if (appt.state !== 'CONFIRMED') {
      return {
        status: 409,
        body: {
          code: 'DRAFT_STALE_REQUIRES_NEW_SUMMARY',
          message: 'La cita ya no se encuentra en estado CONFIRMED.',
          correlationId: params.correlationId,
        },
      };
    }

    const current = appt.assignments[0];
    const summary = {
      appointmentId: appt.id,
      specialtyName: current.slot.specialty.name,
      startsAt: current.startsAt.toISOString(),
      modality: appt.modality,
    };
    const normalizedParams = {
      appointmentId: appt.id,
      expectedVersion: appt.version,
    };

    const epoch = resolved.sessionEpoch;
    const created = await this.deps.draftRepo.createDraft({
      session: params.session,
      actorAccountId: params.session.accountId,
      sessionId: params.session.sessionId,
      expectedEpoch: epoch,
      operationType: 'CANCEL_MY_APPOINTMENT',
      normalizedParams,
      visibleSummary: summary,
    });
    if (!created) {
      return {
        status: 409,
        body: {
          code: 'DRAFT_INVALIDATED',
          message: 'La sesión del asistente fue limpiada concurrentemente.',
          correlationId: params.correlationId,
        },
      };
    }

    return {
      status: 201,
      body: {
        draftId: created.draftId,
        operationType: 'CANCEL_MY_APPOINTMENT',
        paramsSha256: created.paramsSha256,
        summarySha256: created.summarySha256,
        summary,
        expiresAt: created.expiresAt.toISOString(),
      },
    };
  }

  async confirmDraft(params: {
    session: ValidatedSessionContext;
    draftId: string;
    idempotencyKey: string;
    body: { humanConfirmed: true; paramsSha256: string; summarySha256: string };
    ipAddress?: string | null;
    correlationId: string;
  }): Promise<{ status: number; body: unknown; idempotencyReplayed?: boolean }> {
    try {
      if (params.body.humanConfirmed !== true)
        throw new HttpError(400, 'VALIDATION_ERROR', 'Se requiere confirmación humana.');
      const initial = await this.deps.prisma.chatbotActionDraft.findUnique({
        where: { id: params.draftId },
        select: { operationType: true },
      });
      if (!initial) throw new HttpError(404, 'DRAFT_NOT_FOUND', 'Borrador no encontrado.');
      const booking = initial.operationType === 'CONFIRM_APPOINTMENT';
      const permission = booking ? appointmentPermission.bookOwn : appointmentPermission.cancelOwn;
      const result = await runAppointmentTransaction({
        prisma: this.deps.prisma,
        audit: this.deps.auditRepository,
        actor: { session: params.session, ipAddress: params.ipAddress ?? undefined },
        permission,
        requireMfa: false,
        operation: 'confirmChatbotDraft',
        action: AuditAction.CHATBOT_ACTION_CONFIRMED,
        suppliedKey: params.idempotencyKey,
        intent: { draftId: params.draftId, ...params.body },
        sourceCapture: this.deps.notificationSource,
        authorizeObject: async (context) => {
          const { tx } = context;
          const currentEpoch = await this.deps.epochHandleRepo.lockAndGetEpoch(
            tx,
            params.session.sessionId,
          );
          const draft = await this.deps.draftRepo.lockDraftForConfirmation(tx, params.draftId);
          if (!draft) throw new HttpError(404, 'DRAFT_NOT_FOUND', 'Borrador no encontrado.');
          if (
            draft.actor_account_id !== params.session.accountId ||
            draft.session_id !== params.session.sessionId
          )
            throw new HttpError(403, 'FORBIDDEN', 'El borrador pertenece a otro actor o sesión.');
          if (draft.status === 'INVALIDATED' || draft.session_epoch !== currentEpoch)
            throw new HttpError(409, 'DRAFT_INVALIDATED', 'El borrador fue invalidado.');
          // Acquire live link/object locks before sampling the final authorization clock.
          await tx.$queryRaw`SELECT l.account_id FROM account_hospital_links l JOIN hospital_records h ON h.id=l.hospital_record_id WHERE l.account_id=${params.session.accountId}::uuid FOR SHARE OF l,h`;
          const patientId = await linkedPatient(tx, params.session.accountId);
          if (draft.params_json?.slotId)
            await tx.$queryRaw`SELECT id FROM availability_slots WHERE id=${String(draft.params_json.slotId)}::uuid FOR SHARE`;
          if (draft.params_json?.appointmentId)
            await tx.$queryRaw`SELECT id FROM appointments WHERE id=${String(draft.params_json.appointmentId)}::uuid FOR UPDATE`;
          const now =
            this.deps.clock?.() ??
            (await tx.$queryRaw<[{ now: Date }]>`SELECT clock_timestamp() AS now`)[0].now;
          context.now = now;
          await authorizeInTransaction(tx, { session: params.session }, permission, () => now, {
            requireMfa: false,
          });
          if (
            draft.params_sha256 !== params.body.paramsSha256 ||
            draft.summary_sha256 !== params.body.summarySha256
          )
            throw new HttpError(409, 'DRAFT_PARAMS_MISMATCH', 'El resumen no coincide.');
          if (draft.status === 'CONSUMED') {
            if (draft.idempotency_key !== params.idempotencyKey || !draft.resulting_appointment_id)
              throw new HttpError(409, 'DRAFT_ALREADY_CONSUMED', 'El borrador ya fue consumido.');
            await ownedAppointment(tx, patientId, draft.resulting_appointment_id);
          } else {
            if (draft.status === 'EXPIRED' || draft.expires_at <= now)
              throw new HttpError(
                409,
                'DRAFT_EXPIRED',
                'El borrador expiró. Genere un nuevo resumen.',
              );
            if (!draft.params_json)
              throw new HttpError(409, 'DRAFT_INVALIDATED', 'El borrador no está vigente.');
          }
          return { draft, patientId };
        },
        mutate: async (context, { draft, patientId }) => {
          const { tx } = context;
          if (draft.status !== 'PENDING' || !draft.params_json)
            throw new HttpError(
              409,
              'DRAFT_ALREADY_CONSUMED',
              'Falta evidencia de la respuesta original.',
            );
          let appointmentId: string;
          let ticketCode: string | undefined;
          if (booking) {
            const slotId = String(draft.params_json.slotId ?? '');
            const modality = String(draft.params_json.modality ?? '') as AppointmentModality;
            if (modality !== 'SIS' && modality !== 'PARTICULAR')
              throw new HttpError(
                422,
                'UNSUPPORTED_SELF_SERVICE_MODALITY',
                'La modalidad requiere atención presencial.',
              );
            const slot = await tx.availabilitySlot.findUnique({
              where: { id: slotId },
              include: {
                specialty: { select: { name: true } },
                physician: { select: { displayName: true } },
                room: { select: { name: true } },
                schedule: { include: { establishment: { select: { name: true } } } },
              },
            });
            if (!slot) throw new HttpError(409, 'SLOT_UNAVAILABLE', 'El cupo no está disponible.');
            const summary = buildBookingSummary({
              establishmentName: slot.schedule.establishment.name,
              specialtyName: slot.specialty.name,
              physicianOrRoom: slot.physician?.displayName ?? slot.room?.name ?? null,
              startsAt: slot.startsAt,
              modality,
            });
            if (sha256CanonicalJson(summary) !== draft.summary_sha256)
              throw new HttpError(
                409,
                'DRAFT_STALE_REQUIRES_NEW_SUMMARY',
                'El resumen cambió. Genere un nuevo borrador.',
              );
            const booked = await confirmAppointment(context, {
              patientId,
              slotId,
              modality,
              channel: 'OWN',
              actorAccountId: params.session.accountId,
            });
            appointmentId = booked.appointmentId;
            ticketCode = booked.ticketId;
          } else {
            appointmentId = String(draft.params_json.appointmentId ?? '');
            const owned = await ownedAppointment(tx, patientId, appointmentId);
            await changeOwnAppointment(
              context,
              owned,
              params.session.accountId,
              Number(draft.params_json.expectedVersion),
              undefined,
            );
          }
          await this.deps.draftRepo.markDraftConsumed(tx, {
            draftId: draft.id,
            idempotencyKey: params.idempotencyKey,
            resultingAppointmentId: appointmentId,
          });
          return {
            status: booking ? 201 : 200,
            targetId: appointmentId,
            reasonCode: initial.operationType,
            body: {
              operationType: initial.operationType,
              authoritativeStatus: booking ? 'CONFIRMED' : 'CANCELLED',
              appointmentId,
              ...(ticketCode ? { ticketCode } : {}),
              occurredAt: context.now.toISOString(),
            },
          };
        },
      });
      return { status: result.status, body: result.body, idempotencyReplayed: result.replayed };
    } catch (err) {
      if (err instanceof HttpError) {
        const known = new Set([
          'UNAUTHENTICATED',
          'MFA_REQUIRED',
          'FORBIDDEN',
          'DRAFT_NOT_FOUND',
          'DRAFT_INVALIDATED',
          'DRAFT_EXPIRED',
          'DRAFT_PARAMS_MISMATCH',
          'DRAFT_ALREADY_CONSUMED',
          'DRAFT_STALE_REQUIRES_NEW_SUMMARY',
          'SLOT_UNAVAILABLE',
          'IDEMPOTENCY_CONFLICT',
          'UNSUPPORTED_SELF_SERVICE_MODALITY',
          'VALIDATION_ERROR',
        ]);
        const code = known.has(err.code)
          ? err.code
          : err.statusCode === 403
            ? 'FORBIDDEN'
            : err.statusCode === 404
              ? 'DRAFT_NOT_FOUND'
              : err.statusCode === 409
                ? 'SLOT_UNAVAILABLE'
                : 'VALIDATION_ERROR';
        return {
          status: err.statusCode,
          body: { code, message: err.message, correlationId: params.correlationId },
        };
      }
      throw err;
    }
  }
}

export function generateIdempotencyKeyForTest(): string {
  return `chatbot-confirm-${randomUUID()}`;
}
