import type { PrismaClient } from '../../generated/prisma/client.js';
import { hasHraPermission, CATALOG_READ_ACTIVE } from '../access-control/rbac-policy.js';
import type { ValidatedSessionContext } from '../auth/session.service.js';
import type { ChatbotEpochHandleRepository } from './chatbot-epoch-handle.repository.js';
import type { FaqCatalogService, FaqCategory, FaqLocale } from './faq-catalog.service.js';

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
  ) {}

  private async loadPermissionGrants(roles: ValidatedSessionContext['roles']) {
    const rows = await this.prisma.rolePermission.findMany({
      where: { role: { code: { in: roles } } },
      select: { permission: { select: { resource: true, action: true } } },
    });
    return rows.map((r) => r.permission);
  }

  async loadActiveSpecialtyMap(): Promise<Map<string, string>> {
    const rows = await this.prisma.specialty.findMany({
      where: { isActive: true },
      select: { code: true, name: true },
      take: 100,
    });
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
      const grants = await this.loadPermissionGrants(session.roles);
      if (!hasHraPermission(grants, CATALOG_READ_ACTIVE.resource, CATALOG_READ_ACTIVE.action)) {
        return {
          allowed: false,
          deniedCode: 'FORBIDDEN',
          authoritativeResult: null,
          procedureSource: null,
        };
      }
      const queryTerm = typeof args.queryTerm === 'string' ? args.queryTerm.toLowerCase() : '';
      const allActive = await this.prisma.specialty.findMany({
        where: { isActive: true },
        orderBy: { name: 'asc' },
        take: 30,
        select: { id: true, code: true, name: true },
      });
      const filtered = queryTerm
        ? allActive.filter(
            (s) =>
              s.name
                .normalize('NFD')
                .replace(/[\u0300-\u036f]/g, '')
                .toLowerCase()
                .includes(queryTerm) || s.code.toLowerCase().includes(queryTerm),
          )
        : allActive;
      const items = (filtered.length > 0 ? filtered : allActive).slice(0, 30);
      return {
        allowed: true,
        authoritativeResult: {
          kind: 'SPECIALTIES',
          items,
        },
        procedureSource: 'Catálogo Oficial de Especialidades Activas (Express / SPEC-002)',
      };
    }

    if (toolName === 'search_available_slots') {
      const grants = await this.loadPermissionGrants(session.roles);
      if (
        !hasHraPermission(grants, 'scheduling', 'read') &&
        !hasHraPermission(grants, 'medical_schedules', 'read') &&
        !hasHraPermission(grants, CATALOG_READ_ACTIVE.resource, CATALOG_READ_ACTIVE.action)
      ) {
        return {
          allowed: false,
          deniedCode: 'FORBIDDEN',
          authoritativeResult: null,
          procedureSource: null,
        };
      }
      const specialtyCode =
        typeof args.specialtyCode === 'string' ? args.specialtyCode.toUpperCase() : '';
      const fromDateRaw = typeof args.fromDate === 'string' ? args.fromDate : '';
      const modality: AppointmentModality =
        args.modality === 'PARTICULAR' || args.modality === 'REFERRED' ? args.modality : 'SIS';

      const establishment = await this.prisma.hraEstablishment.findFirst({
        select: { name: true },
      });
      const specialty = await this.prisma.specialty.findFirst({
        where: { isActive: true, code: { equals: specialtyCode, mode: 'insensitive' } },
        select: { id: true, name: true },
      });
      if (!specialty) {
        return {
          allowed: true,
          authoritativeResult: {
            kind: 'AVAILABLE_SLOTS',
            establishmentName: establishment?.name ?? 'Hospital Regional de Ayacucho',
            items: [],
          },
          procedureSource: 'API Autoritativa de Disponibilidad (Express / SPEC-003)',
        };
      }

      const startFrom = /^\d{4}-\d{2}-\d{2}$/.test(fromDateRaw)
        ? new Date(`${fromDateRaw}T00:00:00.000Z`)
        : new Date();
      const endTo = new Date(startFrom.getTime() + 14 * 24 * 60 * 60 * 1000);

      const slots = await this.prisma.availabilitySlot.findMany({
        where: {
          specialtyId: specialty.id,
          startsAt: { gte: startFrom, lte: endTo },
          suppression: null,
          schedule: { state: 'PUBLISHED' },
          appointmentAssignments: {
            none: { appointment: { state: 'CONFIRMED' } },
          },
        },
        orderBy: { startsAt: 'asc' },
        take: 20,
        include: {
          physician: { select: { displayName: true } },
          room: { select: { name: true } },
        },
      });

      const items = [];
      for (const s of slots) {
        const handle = await this.epochHandleRepo.issueHandle({
          actorAccountId: session.accountId,
          sessionId: session.sessionId,
          expectedEpoch: sessionEpoch,
          resourceType: 'SLOT',
          resourceId: s.id,
        });
        if (!handle) break;
        items.push({
          opaqueHandle: handle,
          slotId: s.id,
          specialtyName: specialty.name,
          physicianOrRoom: s.physician?.displayName ?? s.room?.name ?? null,
          startsAt: s.startsAt.toISOString(),
          endsAt: s.endsAt.toISOString(),
          modality,
        });
      }

      return {
        allowed: true,
        authoritativeResult: {
          kind: 'AVAILABLE_SLOTS',
          establishmentName: establishment?.name ?? 'Hospital Regional de Ayacucho',
          items,
        },
        procedureSource: 'API Autoritativa de Disponibilidad (Express / SPEC-003)',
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
      const limit = typeof args.limit === 'number' ? Math.min(10, Math.max(1, args.limit)) : 10;
      const link = await this.prisma.accountHospitalLink.findUnique({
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
      const rows = await this.prisma.appointment.findMany({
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
          ticketCode: current.ticket?.id
            ? `HRA-${current.ticket.id.slice(0, 8).toUpperCase()}`
            : null,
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
      const limit = typeof args.limit === 'number' ? Math.min(10, Math.max(1, args.limit)) : 10;
      const link = await this.prisma.accountHospitalLink.findUnique({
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
      const rows = await this.prisma.referral.findMany({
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
