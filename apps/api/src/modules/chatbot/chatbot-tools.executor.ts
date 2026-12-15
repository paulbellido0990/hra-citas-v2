import { chatbotDb, chatbotTransaction } from './chatbot-sql-deadline.js';
import { appointmentPermission } from '../appointments/appointment-authz.js';
import { referralPermission } from '../referrals/referral-permissions.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import type { ValidatedSessionContext } from '../auth/session.service.js';
import type { ChatbotEpochHandleRepository } from './chatbot-epoch-handle.repository.js';
import type { FaqCatalogService, FaqCategory, FaqLocale } from './faq-catalog.service.js';
import type { SpecialtyService } from '../catalogs/specialty.service.js';
import { authorizeInTransaction } from '../access-control/transactional-authz.js';
import { listAvailability } from '../medical-schedules/availability.service.js';
import { schedulingPermission } from '../medical-schedules/scheduling-authz.js';
import { z } from 'zod';

export type AppointmentModality = 'SIS' | 'PARTICULAR' | 'REFERRED';

export interface ToolExecutionResult {
  allowed: boolean;
  deniedCode?: 'FORBIDDEN' | 'UNAUTHENTICATED';
  authoritativeResult: Record<string, unknown> | null;
  procedureSource: string | null;
  pendingDraft?: Record<string, unknown> | null;
}

/**
 * Authoritative Express tool executor for SPEC-012 (D4 §18.2).
 * Enforces existing Express RBAC permissions, owner-only scoping, and issues
 * non-authorizing multi-replica opaque handles via `chatbot_opaque_handles`.
 */
export class ChatbotToolsExecutor {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly faqService: FaqCatalogService,
    private readonly epochHandleRepo: ChatbotEpochHandleRepository,
    private readonly specialtyService: SpecialtyService,
  ) {}

  async loadActiveSpecialtyMap(): Promise<Map<string, string>> {
    const rows = await chatbotTransaction(this.prisma, (tx) =>
      tx.specialty.findMany({
        where: { isActive: true },
        select: { code: true, name: true },
        take: 100,
      }),
    );
    const map = new Map<string, string>();
    for (const r of rows) {
      const normName = r.name
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase();
      map.set(normName, r.code.toUpperCase());
      map.set(r.code.toLowerCase(), r.code.toUpperCase());
    }
    return map;
  }

  async executeTool(params: {
    toolName:
      | 'get_help_article'
      | 'search_specialties'
      | 'search_available_slots'
      | 'get_my_appointments'
      | 'get_my_referrals'
      | 'draft_appointment';
    args: Record<string, unknown>;
    session: ValidatedSessionContext;
    sessionEpoch: bigint;
    locale: FaqLocale;
    reauthorizeSession: () => Promise<ValidatedSessionContext | null>;
    createBookingDraft?: (input: {
      session: ValidatedSessionContext;
      sessionEpoch: bigint;
      slotOpaqueHandle: string;
      modality: AppointmentModality;
    }) => Promise<Record<string, unknown> | null>;
  }): Promise<ToolExecutionResult> {
    const { toolName, args, session, sessionEpoch, locale } = params;

    if (toolName === 'get_help_article') {
      const terms = Array.isArray(args.terms)
        ? args.terms.filter((t): t is string => typeof t === 'string')
        : [];
      const category =
        typeof args.category === 'string' ? (args.category as FaqCategory) : undefined;
      const list = this.faqService.listArticles({ locale, category, terms });
      return {
        allowed: true,
        authoritativeResult: {
          kind: 'FAQ_ARTICLES',
          items: list.items,
        },
        procedureSource: list.items[0]?.procedureSource ?? null,
      };
    }

    if (toolName === 'search_specialties') {
      const page = await chatbotTransaction(this.prisma, (tx) =>
        this.specialtyService.listActiveInTransaction(
          tx,
          { session },
          {
            search: typeof args.queryTerm === 'string' ? args.queryTerm : undefined,
            limit: 30,
          },
        ),
      );
      return {
        allowed: true,
        authoritativeResult: {
          kind: 'SPECIALTIES',
          items: page.items.map(({ id, code, name }) => ({ id, code, name })),
        },
        procedureSource: 'Catálogo de Especialidades Activas (Express / SPEC-002)',
      };
    }

    if (toolName === 'search_available_slots') {
      const query = z
        .strictObject({
          specialtyCode: z.string().regex(/^[A-Z0-9_-]{2,32}$/),
          fromDate: z.iso.date(),
          toDate: z.iso.date().optional(),
          modality: z.enum(['SIS', 'PARTICULAR', 'REFERRED']).default('SIS'),
        })
        .parse(args);
      const start = Date.parse(query.fromDate);
      const end = Date.parse(query.toDate ?? query.fromDate);
      if (end < start || end - start > 14 * 86_400_000) throw new Error('INVALID_DATE_RANGE');
      const result = await chatbotTransaction(this.prisma, async (tx) => {
        await authorizeInTransaction(tx, { session }, schedulingPermission.read, () => new Date(), {
          requireMfa: false,
        });
        const establishment = await tx.hraEstablishment.findUnique({
          where: { singletonKey: 1 },
          select: { id: true, name: true },
        });
        const specialty = establishment
          ? await tx.specialty.findFirst({
              where: {
                establishmentId: establishment.id,
                isActive: true,
                codeNormalized: query.specialtyCode,
              },
              select: { id: true },
            })
          : null;
        const items = [];
        if (specialty) {
          for (let day = start; day <= end && items.length < 20; day += 86_400_000) {
            const page = await listAvailability(tx, new Date(), {
              specialtyId: specialty.id,
              date: new Date(day).toISOString().slice(0, 10),
              limit: 20 - items.length,
            });
            items.push(...page.items);
          }
        }
        return { establishmentName: establishment?.name ?? 'Hospital Regional de Ayacucho', items };
      });
      const items = [];
      for (const slot of result.items) {
        const handle = await this.epochHandleRepo.issueHandle({
          actorAccountId: session.accountId,
          sessionId: session.sessionId,
          expectedEpoch: sessionEpoch,
          resourceType: 'SLOT',
          resourceId: slot.id,
        });
        if (!handle)
          return {
            allowed: false,
            deniedCode: 'UNAUTHENTICATED',
            authoritativeResult: null,
            procedureSource: null,
          };
        items.push({
          opaqueHandle: handle,
          slotId: slot.id,
          specialtyName: slot.specialtyName,
          physicianOrRoom: slot.physicianName,
          startsAt: slot.startsAt,
          endsAt: slot.endsAt,
          modality: query.modality,
        });
      }
      return {
        allowed: true,
        authoritativeResult: {
          kind: 'AVAILABLE_SLOTS',
          establishmentName: result.establishmentName,
          items,
        },
        procedureSource: 'API de Disponibilidad (Express / SPEC-003)',
      };
    }

    // Private owner-only reads & drafts MUST reauthorize live session after external I/O (RF-051)
    const freshSession = await params.reauthorizeSession();
    if (!freshSession) {
      return {
        allowed: false,
        deniedCode: 'UNAUTHENTICATED',
        authoritativeResult: null,
        procedureSource: null,
      };
    }

    if (toolName === 'get_my_appointments') {
      await chatbotTransaction(this.prisma, (tx) =>
        authorizeInTransaction(
          tx,
          { session: freshSession },
          appointmentPermission.readOwn,
          () => new Date(),
          { requireMfa: false },
        ),
      );
      const limit = typeof args.limit === 'number' ? Math.min(10, Math.max(1, args.limit)) : 10;
      const link = await chatbotDb(this.prisma).accountHospitalLink.findUnique({
        where: { accountId: freshSession.accountId },
        select: { hospitalRecordId: true },
      });
      if (!link) {
        return {
          allowed: true,
          authoritativeResult: { kind: 'MY_APPOINTMENTS', items: [] },
          procedureSource: 'Portal del Paciente — Citas Propias (Express / SPEC-004)',
        };
      }
      const rows = await chatbotDb(this.prisma).appointment.findMany({
        where: { patientId: link.hospitalRecordId },
        orderBy: { createdAt: 'desc' },
        take: limit,
        include: {
          assignments: {
            orderBy: { ordinal: 'desc' },
            take: 1,
            include: {
              ticket: true,
              slot: { include: { specialty: { select: { name: true } } } },
            },
          },
        },
      });

      const items = [];
      for (const a of rows) {
        const current = a.assignments[0];
        if (!current) continue;
        const handle = await this.epochHandleRepo.issueHandle({
          actorAccountId: freshSession.accountId,
          sessionId: freshSession.sessionId,
          expectedEpoch: sessionEpoch,
          resourceType: 'APPOINTMENT',
          resourceId: a.id,
        });
        if (!handle) break;
        items.push({
          opaqueHandle: handle,
          appointmentId: a.id,
          specialtyName: current.slot.specialty.name,
          startsAt: current.startsAt.toISOString(),
          modality: a.modality,
          status: a.state,
          ticketCode: current.ticket?.id ?? null,
          cancellable: a.state === 'CONFIRMED',
        });
      }
      return {
        allowed: true,
        authoritativeResult: { kind: 'MY_APPOINTMENTS', items },
        procedureSource: 'Portal del Paciente — Citas Propias (Express / SPEC-004)',
      };
    }

    if (toolName === 'get_my_referrals') {
      await chatbotTransaction(this.prisma, (tx) =>
        authorizeInTransaction(
          tx,
          { session: freshSession },
          referralPermission.readOwn,
          () => new Date(),
          { requireMfa: false },
        ),
      );
      const limit = typeof args.limit === 'number' ? Math.min(10, Math.max(1, args.limit)) : 10;
      const link = await chatbotDb(this.prisma).accountHospitalLink.findUnique({
        where: { accountId: freshSession.accountId },
        select: { hospitalRecordId: true },
      });
      if (!link) {
        return {
          allowed: true,
          authoritativeResult: { kind: 'MY_REFERRALS', items: [] },
          procedureSource: 'Portal del Paciente — Referencias Propias (Express / SPEC-005)',
        };
      }
      const rows = await chatbotDb(this.prisma).referral.findMany({
        where: { patientId: link.hospitalRecordId },
        orderBy: { receivedAt: 'desc' },
        take: limit,
        include: {
          revisions: {
            orderBy: { ordinal: 'desc' },
            take: 1,
            include: { requestedSpecialty: { select: { name: true } } },
          },
        },
      });

      const items = [];
      for (const r of rows) {
        const rev = r.revisions[0];
        const handle = await this.epochHandleRepo.issueHandle({
          actorAccountId: freshSession.accountId,
          sessionId: freshSession.sessionId,
          expectedEpoch: sessionEpoch,
          resourceType: 'REFERRAL',
          resourceId: r.id,
        });
        if (!handle) break;
        items.push({
          opaqueHandle: handle,
          referralId: r.id,
          specialtyName: rev?.requestedSpecialty.name ?? 'Especialidad HRA',
          status: r.state,
          validUntil: null,
        });
      }
      return {
        allowed: true,
        authoritativeResult: { kind: 'MY_REFERRALS', items },
        procedureSource: 'Portal del Paciente — Referencias Propias (Express / SPEC-005)',
      };
    }

    if (toolName === 'draft_appointment' && params.createBookingDraft) {
      const slotOpaqueHandle =
        typeof args.slotOpaqueHandle === 'string' ? args.slotOpaqueHandle : '';
      const modality: AppointmentModality =
        args.modality === 'PARTICULAR' || args.modality === 'REFERRED' ? args.modality : 'SIS';
      const draft = await params.createBookingDraft({
        session: freshSession,
        sessionEpoch,
        slotOpaqueHandle,
        modality,
      });
      return {
        allowed: true,
        authoritativeResult: null,
        pendingDraft: draft,
        procedureSource: 'Borrador de Cita sin Retención de Cupo (Express / RF-049)',
      };
    }

    return {
      allowed: true,
      authoritativeResult: null,
      procedureSource: null,
    };
  }
}
