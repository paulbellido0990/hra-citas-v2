import type { PrismaClient } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';

export interface DniQuotaReservation {
  quotaDateUtc: string;
  consumedCount: number;
  dailyLimit: number;
}

export class DniQuotaConfigMismatchError extends HttpError {
  constructor() {
    super(
      503,
      'DNI_QUOTA_CONFIG_MISMATCH',
      'Discrepancia de configuración en el presupuesto diario del adaptador DNI; operación detenida por seguridad.',
    );
  }
}

export class DniGlobalQuotaExceededError extends HttpError {
  constructor(retryAfterSeconds: number) {
    super(
      429,
      'DNI_GLOBAL_QUOTA_EXCEEDED',
      'Se alcanzó el presupuesto diario institucional para consultas al adaptador DNI.',
      Math.max(1, retryAfterSeconds),
    );
  }
}

export class DniQuotaControlUnavailableError extends HttpError {
  constructor() {
    super(
      503,
      'DNI_QUOTA_CONTROL_UNAVAILABLE',
      'No es posible verificar el presupuesto diario del adaptador DNI; continúe con el registro manual.',
    );
  }
}

function secondsUntilNextUtcMidnight(nowUtc: Date): number {
  const nextMidnight = Date.UTC(
    nowUtc.getUTCFullYear(),
    nowUtc.getUTCMonth(),
    nowUtc.getUTCDate() + 1,
    0,
    0,
    0,
    0,
  );
  return Math.max(1, Math.ceil((nextMidnight - nowUtc.getTime()) / 1000));
}

export class DniQuotaRepository {
  constructor(private readonly prisma: PrismaClient) {}

  /**
   * Reserves 1 unit of the authoritative UTC daily quota in PostgreSQL BEFORE dispatching to FastAPI.
   * Uses a single UTC clock evaluation per transaction to remain coherent across UTC midnight rollover
   * (OBS-011-10, OBS-011-17) and fails closed if another replica configured a different daily_limit.
   */
  async reserveInvocation(
    dailyLimit: number,
    options?: { nowOverride?: Date },
  ): Promise<DniQuotaReservation> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const nowRows = options?.nowOverride
          ? await tx.$queryRaw<Array<{ quota_date_utc: string; now_utc: Date }>>`
              SELECT
                ((${options.nowOverride}::timestamptz) AT TIME ZONE 'UTC')::date::text AS quota_date_utc,
                (${options.nowOverride}::timestamptz) AS now_utc
            `
          : await tx.$queryRaw<Array<{ quota_date_utc: string; now_utc: Date }>>`
              SELECT
                (clock_timestamp() AT TIME ZONE 'UTC')::date::text AS quota_date_utc,
                clock_timestamp() AS now_utc
            `;

        const quotaDateUtc = nowRows[0]?.quota_date_utc;
        const nowUtc = nowRows[0]?.now_utc;
        if (!quotaDateUtc || !nowUtc) {
          throw new DniQuotaControlUnavailableError();
        }

        await tx.$executeRaw`
          INSERT INTO dni_adapter_daily_quota (quota_date_utc, consumed_count, daily_limit, updated_at)
          VALUES (${quotaDateUtc}::date, 0, ${dailyLimit}, clock_timestamp())
          ON CONFLICT (quota_date_utc) DO NOTHING
        `;

        const lockedRows = await tx.$queryRaw<
          Array<{ daily_limit: number; consumed_count: number }>
        >`
          SELECT daily_limit, consumed_count
          FROM dni_adapter_daily_quota
          WHERE quota_date_utc = ${quotaDateUtc}::date
          FOR UPDATE
        `;

        const row = lockedRows[0];
        if (!row) {
          throw new DniQuotaControlUnavailableError();
        }

        if (row.daily_limit !== dailyLimit) {
          throw new DniQuotaConfigMismatchError();
        }

        if (row.consumed_count >= row.daily_limit) {
          throw new DniGlobalQuotaExceededError(secondsUntilNextUtcMidnight(new Date(nowUtc)));
        }

        const updatedRows = await tx.$queryRaw<Array<{ consumed_count: number }>>`
          UPDATE dni_adapter_daily_quota
          SET consumed_count = consumed_count + 1,
              updated_at = clock_timestamp()
          WHERE quota_date_utc = ${quotaDateUtc}::date
          RETURNING consumed_count
        `;

        const consumedCount = updatedRows[0]?.consumed_count;
        if (consumedCount === undefined) {
          throw new DniQuotaControlUnavailableError();
        }

        return {
          quotaDateUtc,
          consumedCount,
          dailyLimit: row.daily_limit,
        };
      });
    } catch (error) {
      if (error instanceof HttpError) {
        throw error;
      }
      throw new DniQuotaControlUnavailableError();
    }
  }
}
