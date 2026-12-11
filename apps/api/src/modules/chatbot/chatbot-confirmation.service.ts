import { randomUUID } from 'node:crypto';
import {
  AuditAction,
  type AppointmentModality,
  type PrismaClient,
} from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import { withHraWriteGate } from '../appointments/appointment-transaction.js';
import { confirmAppointment, linkedPatient } from '../appointments/booking.service.js';
import { changeOwnAppointment, ownedAppointment } from '../appointments/lifecycle.service.js';
import { acquireEligibilityBarrier } from '../../shared/notifications/eligibility-barrier.js';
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
  private readonly clock: () => Date;

  constructor(private readonly deps: ChatbotConfirmationServiceDeps) {
    this.clock = deps.clock ?? (() => new Date());
  }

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

    const slot = await this.deps.prisma.availabilitySlot.findFirst({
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

    const epoch = await this.deps.epochHandleRepo.getCurrentEpoch(params.session.sessionId);
    const created = await this.deps.draftRepo.createDraft({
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
    const now = this.clock();

    try {
      return await withHraWriteGate(this.deps.prisma, async () => {
        return this.deps.prisma.$transaction(async (tx) => {
          const currentEpoch = await this.deps.epochHandleRepo.lockAndGetEpoch(
            tx,
            params.session.sessionId,
          );
          const draft = await this.deps.draftRepo.lockDraftForConfirmation(tx, params.draftId);
          if (!draft) {
            return {
              status: 404,
              body: {
                code: 'DRAFT_NOT_FOUND',
                message: 'Borrador no encontrado.',
                correlationId: params.correlationId,
              },
            };
          }

          if (
            draft.actor_account_id !== params.session.accountId ||
            draft.session_id !== params.session.sessionId
          ) {
            return {
              status: 403,
              body: {
                code: 'FORBIDDEN',
                message: 'El borrador pertenece a otro actor o sesión.',
                correlationId: params.correlationId,
              },
            };
          }

          // Authorized idempotent replay for already CONSUMED draft
          if (draft.status === 'CONSUMED') {
            if (
              draft.idempotency_key === params.idempotencyKey &&
              draft.params_sha256 === params.body.paramsSha256 &&
              draft.summary_sha256 === params.body.summarySha256 &&
              draft.resulting_appointment_id
            ) {
              const existingAppt = await tx.appointment.findUnique({
                where: { id: draft.resulting_appointment_id },
                include: {
                  assignments: {
                    orderBy: { ordinal: 'desc' },
                    take: 1,
                    include: { ticket: true },
                  },
                },
              });
              if (draft.operation_type === 'CONFIRM_APPOINTMENT') {
                return {
                  status: 201,
                  idempotencyReplayed: true,
                  body: {
                    operationType: 'CONFIRM_APPOINTMENT',
                    authoritativeStatus: 'CONFIRMED',
                    appointmentId: draft.resulting_appointment_id,
                    ticketCode: existingAppt?.assignments[0]?.ticket?.id
                      ? `HRA-${existingAppt.assignments[0].ticket.id.slice(0, 8).toUpperCase()}`
                      : 'HRA-REPLAY',
                    occurredAt: (draft.consumed_at ?? now).toISOString(),
                  },
                };
              }
              return {
                status: 200,
                idempotencyReplayed: true,
                body: {
                  operationType: 'CANCEL_MY_APPOINTMENT',
                  authoritativeStatus: 'CANCELLED',
                  appointmentId: draft.resulting_appointment_id,
                  occurredAt: (draft.consumed_at ?? now).toISOString(),
                },
              };
            }
            return {
              status: 409,
              body: {
                code: 'DRAFT_ALREADY_CONSUMED',
                message: 'El borrador ya fue consumido.',
                correlationId: params.correlationId,
              },
            };
          }

          if (draft.status === 'INVALIDATED' || draft.session_epoch !== currentEpoch) {
            return {
              status: 409,
              body: {
                code: 'DRAFT_INVALIDATED',
                message: 'El borrador fue invalidado por limpieza o cambio de sesión.',
                correlationId: params.correlationId,
              },
            };
          }

          if (draft.status === 'EXPIRED' || draft.expires_at.getTime() <= now.getTime()) {
            await this.deps.draftRepo.markDraftExpired(tx, draft.id);
            return {
              status: 409,
              body: {
                code: 'DRAFT_EXPIRED',
                message: 'El borrador expiró (TTL 300 s). Genere un nuevo resumen.',
                correlationId: params.correlationId,
              },
            };
          }

          if (
            draft.params_sha256 !== params.body.paramsSha256 ||
            draft.summary_sha256 !== params.body.summarySha256 ||
            !draft.params_json
          ) {
            return {
              status: 409,
              body: {
                code: 'DRAFT_PARAMS_MISMATCH',
                message: 'Los parámetros o resumen del borrador no coinciden.',
                correlationId: params.correlationId,
              },
            };
          }

          const patientId = await linkedPatient(tx, params.session.accountId);
          const est = await tx.hraEstablishment.findFirstOrThrow({ select: { id: true } });
          const barrier = await acquireEligibilityBarrier(tx, 'SHARED');
          const txContext = {
            tx,
            barrier,
            now,
            establishmentId: est.id,
            sourceCapture: this.deps.notificationSource,
          };

          if (draft.operation_type === 'CONFIRM_APPOINTMENT') {
            const slotId = String(draft.params_json.slotId ?? '');
            const modality = String(draft.params_json.modality ?? 'SIS') as AppointmentModality;

            // Recompute live material summary to detect schedule/slot changes
            const liveSlot = await tx.availabilitySlot.findUnique({
              where: { id: slotId },
              include: {
                specialty: { select: { name: true } },
                physician: { select: { displayName: true } },
                room: { select: { name: true } },
                schedule: { include: { establishment: { select: { name: true } } } },
              },
            });
            if (!liveSlot) {
              return {
                status: 409,
                body: {
                  code: 'SLOT_UNAVAILABLE',
                  message: 'El cupo ya no se encuentra disponible.',
                  correlationId: params.correlationId,
                },
              };
            }
            const liveSummaryHash = sha256CanonicalJson(
              buildBookingSummary({
                establishmentName: liveSlot.schedule.establishment.name,
                specialtyName: liveSlot.specialty.name,
                physicianOrRoom: liveSlot.physician?.displayName ?? liveSlot.room?.name ?? null,
                startsAt: liveSlot.startsAt,
                modality,
              }),
            );
            if (liveSummaryHash !== draft.summary_sha256) {
              return {
                status: 409,
                body: {
                  code: 'DRAFT_STALE_REQUIRES_NEW_SUMMARY',
                  message: 'El resumen del cupo cambió; solicite un nuevo borrador.',
                  correlationId: params.correlationId,
                },
              };
            }

            if (modality !== 'SIS' && modality !== 'PARTICULAR') {
              return {
                status: 422,
                body: {
                  code: 'UNSUPPORTED_SELF_SERVICE_MODALITY',
                  message: 'La modalidad indicada requiere atención presencial asistida.',
                  correlationId: params.correlationId,
                },
              };
            }

            const booked = await confirmAppointment(txContext, {
              patientId,
              slotId,
              modality,
              channel: 'OWN',
              actorAccountId: params.session.accountId,
            });
            const ticketCode = `HRA-${booked.ticketId.slice(0, 8).toUpperCase()}`;

            await this.deps.draftRepo.markDraftConsumed(tx, {
              draftId: draft.id,
              idempotencyKey: params.idempotencyKey,
              resultingAppointmentId: booked.appointmentId,
            });

            await this.deps.auditRepository.recordSuccessInTransaction(tx, {
              action: AuditAction.CHATBOT_ACTION_CONFIRMED,
              targetResource: 'appointment',
              targetId: booked.appointmentId,
              actorAccountId: params.session.accountId,
              reasonCode: 'CONFIRM_APPOINTMENT',
              ipAddress: params.ipAddress,
              correlationId: params.correlationId,
              metadata: { scope: 'appointments' },
            });

            return {
              status: 201,
              body: {
                operationType: 'CONFIRM_APPOINTMENT',
                authoritativeStatus: 'CONFIRMED',
                appointmentId: booked.appointmentId,
                ticketCode,
                occurredAt: now.toISOString(),
              },
            };
          }

          // CANCEL_MY_APPOINTMENT
          const appointmentId = String(draft.params_json.appointmentId ?? '');
          const expectedVersion = Number(draft.params_json.expectedVersion ?? 0);
          const owned = await ownedAppointment(tx, patientId, appointmentId);
          await changeOwnAppointment(
            txContext,
            owned,
            params.session.accountId,
            expectedVersion,
            undefined,
          );

          await this.deps.draftRepo.markDraftConsumed(tx, {
            draftId: draft.id,
            idempotencyKey: params.idempotencyKey,
            resultingAppointmentId: appointmentId,
          });

          await this.deps.auditRepository.recordSuccessInTransaction(tx, {
            action: AuditAction.CHATBOT_ACTION_CONFIRMED,
            targetResource: 'appointment',
            targetId: appointmentId,
            actorAccountId: params.session.accountId,
            reasonCode: 'CANCEL_MY_APPOINTMENT',
            ipAddress: params.ipAddress,
            correlationId: params.correlationId,
            metadata: { scope: 'appointments' },
          });

          return {
            status: 200,
            body: {
              operationType: 'CANCEL_MY_APPOINTMENT',
              authoritativeStatus: 'CANCELLED',
              appointmentId,
              occurredAt: now.toISOString(),
            },
          };
        });
      });
    } catch (err) {
      if (err instanceof HttpError) {
        const mappedCode =
          err.statusCode === 409
            ? 'SLOT_UNAVAILABLE'
            : err.statusCode === 404
              ? 'DRAFT_NOT_FOUND'
              : err.statusCode === 403
                ? 'FORBIDDEN'
                : 'VALIDATION_ERROR';
        return {
          status: err.statusCode,
          body: {
            code: mappedCode,
            message: err.message,
            correlationId: params.correlationId,
          },
        };
      }
      throw err;
    }
  }
}

export function generateIdempotencyKeyForTest(): string {
  return `chatbot-confirm-${randomUUID()}`;
}
