import { chatbotTransaction } from './chatbot-sql-deadline.js';
import { randomUUID } from 'node:crypto';
import type { PrismaClient } from '../../generated/prisma/client.js';
import type { DispatchStatus } from './ai-adapter.client.js';

export interface QuotaReservationInput {
  dailyLimit: number;
  rpmLimit: number;
  tpmLimit: number;
  maxConcurrency: number;
  reservedTokens: number;
  holderReplica: string;
  deadlineMs: number;
  now?: Date;
}

export type QuotaReservationResult =
  | {
      admitted: true;
      slotNo: number;
      leaseId: string;
      dispatchLogId: string;
    }
  | {
      admitted: false;
      reason: 'QUOTA_EXCEEDED' | 'CONCURRENCY_EXCEEDED' | 'CONFIG_MISMATCH' | 'UNAVAILABLE';
      message: string;
    };

/**
 * Atomic multi-replica quota and concurrency lease coordinator.
 * Cites `data-model.md`:
 * - `chatbot_quota_daily.{quota_date_pt,daily_limit,used_count,uncertain_count,updated_at}`
 * - `chatbot_quota_dispatch_log.{id,dispatched_at,reserved_tokens,actual_tokens,dispatch_status}`
 * - `chatbot_concurrency_leases.{slot_no,state,lease_id,holder_replica,acquired_at,deadline_at,last_dispatch_status,quarantine_until}`
 */
export class ChatbotQuotaRepository {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly clock?: () => Date | undefined,
  ) {}

  /**
   * Reserves daily RPD (America/Los_Angeles with immutable daily_limit), rolling 60s RPM/TPM,
   * and 1 of 2 concurrency slots atomically BEFORE external dispatch.
   * Expired IN_FLIGHT leases transition ONLY to UNCERTAIN (never auto-released to AVAILABLE).
   */
  async reserveBeforeDispatch(input: QuotaReservationInput): Promise<QuotaReservationResult> {
    if (input.reservedTokens <= 0 || input.reservedTokens > 5120) {
      return {
        admitted: false,
        reason: 'QUOTA_EXCEEDED',
        message: 'Reserva de tokens fuera de la cota máxima (<= 5120).',
      };
    }

    try {
      return await chatbotTransaction(this.prisma, async (tx) => {
        // Serialize global reservation across replicas using PostgreSQL transaction advisory lock
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(901201)`;

        const refNowSql =
          input.now ??
          this.clock?.() ??
          (await tx.$queryRaw<[{ now: Date }]>`SELECT clock_timestamp() AS now`)[0].now;

        // Count uncertainty once, against each expired lease's original quota day.
        await tx.$executeRaw`
          WITH expired AS (
            UPDATE chatbot_concurrency_leases
            SET state='UNCERTAIN'::"ChatbotLeaseState", last_dispatch_status='DISPATCH_UNCERTAIN'::"ChatbotDispatchStatus",
              quarantine_until=COALESCE(quarantine_until, ${refNowSql}::timestamptz + INTERVAL '60 seconds')
            WHERE state='IN_FLIGHT'::"ChatbotLeaseState" AND deadline_at < ${refNowSql}::timestamptz
            RETURNING lease_id
          ), counts AS (
            SELECT d.quota_date_pt,count(*)::int AS n FROM expired e
            JOIN chatbot_quota_dispatch_log d ON d.lease_id=e.lease_id GROUP BY d.quota_date_pt
          ) UPDATE chatbot_quota_daily q SET uncertain_count=q.uncertain_count+c.n,updated_at=clock_timestamp()
            FROM counts c WHERE q.quota_date_pt=c.quota_date_pt
        `;

        // 2. Check available concurrency slot (<= maxConcurrency; UNCERTAIN slots remain blocked!)
        const availRows = await tx.$queryRaw<Array<{ slot_no: number }>>`
          SELECT slot_no
          FROM chatbot_concurrency_leases
          WHERE state = 'AVAILABLE'::"ChatbotLeaseState"
            AND slot_no <= ${input.maxConcurrency}
          ORDER BY slot_no ASC
          LIMIT 1
          FOR UPDATE
        `;
        const chosenSlot = availRows[0]?.slot_no;
        if (!chosenSlot) {
          return {
            admitted: false,
            reason: 'CONCURRENCY_EXCEEDED',
            message: 'Capacidad de concurrencia global del asistente agotada o en cuarentena.',
          };
        }

        // 3. Enforce daily RPD in America/Los_Angeles with immutable daily_limit
        const dateRows = refNowSql
          ? await tx.$queryRaw<Array<{ qd: Date }>>`
              SELECT (${refNowSql}::timestamptz AT TIME ZONE 'America/Los_Angeles')::date AS qd
            `
          : await tx.$queryRaw<Array<{ qd: Date }>>`
              SELECT (now() AT TIME ZONE 'America/Los_Angeles')::date AS qd
            `;
        const quotaDatePt = dateRows[0]!.qd;
        const [boundary] = await tx.$queryRaw<{ safe: boolean }[]>`
          SELECT ${refNowSql}::timestamptz + INTERVAL '12 seconds' <
            ((${quotaDatePt}::date + 1)::timestamp AT TIME ZONE 'America/Los_Angeles') AS safe
        `;
        if (!boundary?.safe)
          return {
            admitted: false,
            reason: 'QUOTA_EXCEEDED',
            message: 'Ventana de despacho cruza medianoche PT.',
          };

        await tx.$executeRaw`
          INSERT INTO chatbot_quota_daily (quota_date_pt, daily_limit, used_count, uncertain_count, updated_at, rpm_limit, tpm_limit, concurrency_limit)
          VALUES (${quotaDatePt}::date, ${input.dailyLimit}, 0, 0, clock_timestamp(), ${input.rpmLimit}, ${input.tpmLimit}, ${input.maxConcurrency})
          ON CONFLICT (quota_date_pt) DO NOTHING
        `;

        const dailyRows = await tx.$queryRaw<
          Array<{
            daily_limit: number;
            used_count: number;
            rpm_limit: number;
            tpm_limit: number;
            concurrency_limit: number;
          }>
        >`
          SELECT daily_limit, used_count, rpm_limit, tpm_limit, concurrency_limit
          FROM chatbot_quota_daily
          WHERE quota_date_pt = ${quotaDatePt}::date
          FOR UPDATE
        `;
        const daily = dailyRows[0]!;
        if (
          daily.daily_limit !== input.dailyLimit ||
          daily.rpm_limit !== input.rpmLimit ||
          daily.tpm_limit !== input.tpmLimit ||
          daily.concurrency_limit !== input.maxConcurrency
        ) {
          return {
            admitted: false,
            reason: 'CONFIG_MISMATCH',
            message: 'Discrepancia de daily_limit entre réplicas (fail-closed).',
          };
        }
        if (daily.used_count >= daily.daily_limit) {
          return {
            admitted: false,
            reason: 'QUOTA_EXCEEDED',
            message: 'Cuota diaria global del asistente agotada.',
          };
        }

        // 4. Enforce true rolling 60-second RPM and TPM window (no :59/:00 2x boundary burst)
        const rollingRows = refNowSql
          ? await tx.$queryRaw<Array<{ req_count: bigint; tok_sum: bigint }>>`
              SELECT COUNT(*)::bigint AS req_count,
                     COALESCE(SUM(GREATEST(reserved_tokens, COALESCE(actual_tokens, 0))), 0)::bigint AS tok_sum
              FROM chatbot_quota_dispatch_log
              WHERE COALESCE(authorized_until, dispatched_at, reserved_at) > ${refNowSql}::timestamptz - INTERVAL '60 seconds'
            `
          : await tx.$queryRaw<Array<{ req_count: bigint; tok_sum: bigint }>>`
              SELECT COUNT(*)::bigint AS req_count,
                     COALESCE(SUM(GREATEST(reserved_tokens, COALESCE(actual_tokens, 0))), 0)::bigint AS tok_sum
              FROM chatbot_quota_dispatch_log
              WHERE COALESCE(authorized_until, dispatched_at, reserved_at) > now() - INTERVAL '60 seconds'
            `;
        const currentRpm = Number(rollingRows[0]?.req_count ?? 0n);
        const currentTpm = Number(rollingRows[0]?.tok_sum ?? 0n);
        if (currentRpm + 1 > input.rpmLimit || currentTpm + input.reservedTokens > input.tpmLimit) {
          return {
            admitted: false,
            reason: 'QUOTA_EXCEEDED',
            message: 'Límite rodante de 60 segundos (RPM/TPM) alcanzado.',
          };
        }

        // 5. Irreversibly reserve RPD, dispatch log, and IN_FLIGHT lease
        const leaseId = randomUUID();
        const dispatchLogId = randomUUID();

        await tx.$executeRaw`
          UPDATE chatbot_quota_daily
          SET used_count = used_count + 1, updated_at = now()
          WHERE quota_date_pt = ${quotaDatePt}::date
        `;

        if (refNowSql) {
          await tx.$executeRaw`
            INSERT INTO chatbot_quota_dispatch_log (id, dispatched_at, reserved_tokens, actual_tokens, dispatch_status, lease_id, quota_date_pt, reserved_at, authorized_until)
            VALUES (${dispatchLogId}::uuid, NULL, ${input.reservedTokens}, NULL, 'DISPATCH_UNCERTAIN'::"ChatbotDispatchStatus", ${leaseId}::uuid, ${quotaDatePt}::date, ${refNowSql}::timestamptz, ${refNowSql}::timestamptz + INTERVAL '12 seconds')
          `;
          await tx.$executeRaw`
            UPDATE chatbot_concurrency_leases
            SET state = 'IN_FLIGHT'::"ChatbotLeaseState",
                lease_id = ${leaseId}::uuid,
                holder_replica = ${input.holderReplica},
                acquired_at = ${refNowSql}::timestamptz,
                deadline_at = ${refNowSql}::timestamptz + (${input.deadlineMs} * INTERVAL '1 millisecond'),
                last_dispatch_status = NULL,
                quarantine_until = NULL
            WHERE slot_no = ${chosenSlot}
              AND state = 'AVAILABLE'::"ChatbotLeaseState"
          `;
        } else {
          await tx.$executeRaw`
            INSERT INTO chatbot_quota_dispatch_log (id, dispatched_at, reserved_tokens, actual_tokens, dispatch_status, lease_id, quota_date_pt, reserved_at, authorized_until)
            VALUES (${dispatchLogId}::uuid, NULL, ${input.reservedTokens}, NULL, 'DISPATCH_UNCERTAIN'::"ChatbotDispatchStatus", ${leaseId}::uuid, ${quotaDatePt}::date, ${refNowSql}::timestamptz, ${refNowSql}::timestamptz + INTERVAL '12 seconds')
          `;
          await tx.$executeRaw`
            UPDATE chatbot_concurrency_leases
            SET state = 'IN_FLIGHT'::"ChatbotLeaseState",
                lease_id = ${leaseId}::uuid,
                holder_replica = ${input.holderReplica},
                acquired_at = now(),
                deadline_at = now() + (${input.deadlineMs} * INTERVAL '1 millisecond'),
                last_dispatch_status = NULL,
                quarantine_until = NULL
            WHERE slot_no = ${chosenSlot}
              AND state = 'AVAILABLE'::"ChatbotLeaseState"
          `;
        }

        return {
          admitted: true,
          slotNo: chosenSlot,
          leaseId,
          dispatchLogId,
        };
      });
    } catch {
      return {
        admitted: false,
        reason: 'UNAVAILABLE',
        message: 'Control de cuota y concurrencia temporalmente no disponible (fail-closed).',
      };
    }
  }

  /**
   * Finalizes a lease and dispatch log strictly based on authenticated `dispatchStatus`:
   * - ONLY authenticated `NOT_DISPATCHED` or `TERMINAL_PROVIDER_RESPONSE` with matching
   *   `(slot_no, lease_id, state='IN_FLIGHT')` releases the slot back to `AVAILABLE`.
   * - `DISPATCH_UNCERTAIN` or unauthenticated responses transition to `UNCERTAIN` with
   *   `quarantine_until = now() + 60s` (minimum wait, NEVER auto-released).
   * - Never refunds `chatbot_quota_daily.used_count`.
   */
  async finalizeLease(params: {
    slotNo: number;
    leaseId: string;
    dispatchLogId: string;
    authenticated: boolean;
    dispatchStatus: DispatchStatus;
    actualTokens?: number | null;
    now?: Date;
  }): Promise<'RELEASED' | 'UNCERTAIN' | 'STALE_IGNORED'> {
    const canRelease =
      params.authenticated &&
      (params.dispatchStatus === 'NOT_DISPATCHED' ||
        params.dispatchStatus === 'TERMINAL_PROVIDER_RESPONSE');

    const effectiveStatus: DispatchStatus = canRelease
      ? params.dispatchStatus
      : 'DISPATCH_UNCERTAIN';

    return chatbotTransaction(this.prisma, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(901201)`;
      const [evidence] = await tx.$queryRaw<{ quota_date_pt: Date }[]>`
        SELECT d.quota_date_pt FROM chatbot_quota_dispatch_log d
        JOIN chatbot_concurrency_leases l ON l.lease_id=d.lease_id
        WHERE d.id=${params.dispatchLogId}::uuid AND d.lease_id=${params.leaseId}::uuid
          AND l.slot_no=${params.slotNo} AND l.state='IN_FLIGHT'::"ChatbotLeaseState"
        FOR UPDATE OF d,l
      `;
      if (!evidence) return 'STALE_IGNORED';
      await tx.$executeRaw`
        UPDATE chatbot_quota_dispatch_log
        SET dispatch_status = ${effectiveStatus}::"ChatbotDispatchStatus", actual_tokens = ${params.actualTokens ?? null}
        WHERE id = ${params.dispatchLogId}::uuid
      `;

      if (canRelease) {
        const updated = await tx.$executeRaw`
          UPDATE chatbot_concurrency_leases
          SET state = 'AVAILABLE'::"ChatbotLeaseState",
              lease_id = NULL,
              holder_replica = NULL,
              acquired_at = NULL,
              deadline_at = NULL,
              last_dispatch_status = ${effectiveStatus}::"ChatbotDispatchStatus",
              quarantine_until = NULL
          WHERE slot_no = ${params.slotNo}
            AND lease_id = ${params.leaseId}::uuid
            AND state = 'IN_FLIGHT'::"ChatbotLeaseState"
        `;
        return updated === 1 ? 'RELEASED' : 'STALE_IGNORED';
      }

      const refNow = params.now ?? this.clock?.() ?? null;
      const updated = refNow
        ? await tx.$executeRaw`
            UPDATE chatbot_concurrency_leases
            SET state = 'UNCERTAIN'::"ChatbotLeaseState",
                last_dispatch_status = 'DISPATCH_UNCERTAIN'::"ChatbotDispatchStatus",
                quarantine_until = ${refNow}::timestamptz + INTERVAL '60 seconds'
            WHERE slot_no = ${params.slotNo}
              AND lease_id = ${params.leaseId}::uuid
              AND state = 'IN_FLIGHT'::"ChatbotLeaseState"
          `
        : await tx.$executeRaw`
            UPDATE chatbot_concurrency_leases
            SET state = 'UNCERTAIN'::"ChatbotLeaseState",
                last_dispatch_status = 'DISPATCH_UNCERTAIN'::"ChatbotDispatchStatus",
                quarantine_until = now() + INTERVAL '60 seconds'
            WHERE slot_no = ${params.slotNo}
              AND lease_id = ${params.leaseId}::uuid
              AND state = 'IN_FLIGHT'::"ChatbotLeaseState"
          `;

      if (updated === 1) {
        await tx.$executeRaw`
          UPDATE chatbot_quota_daily
          SET uncertain_count = uncertain_count + 1, updated_at = now()
          WHERE quota_date_pt = ${evidence.quota_date_pt}::date
        `;
        return 'UNCERTAIN';
      }
      return 'STALE_IGNORED';
    });
  }
}
