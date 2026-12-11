import { createHmac } from 'node:crypto';
import type { Pool } from 'pg';
import { RateLimiterPostgres, RateLimiterRes } from 'rate-limiter-flexible';
import type { AppEnv } from '../../config/env.js';
import { AuditAction, AuditOutcome, type Prisma } from '../../generated/prisma/client.js';
import type { AuditRepository } from '../../modules/audit/audit.repository.js';
import { resolveCorrelationId } from '../observability/correlation.js';
import { admissionForPool } from '../db/prisma.js';
import type { ResourceAdmission } from '../db/resource-admission.js';

export type AbusePolicyName =
  | 'login'
  | 'register'
  | 'verify_contact'
  | 'mfa'
  | 'recovery_request'
  | 'recovery_confirm'
  | 'referral'
  | 'hospital_record_lookup'
  | 'dni_adapter_lookup'
  | 'chatbot_turn'
  | 'notifications';

export type AbuseAuditScope =
  | 'login'
  | 'register'
  | 'verify_contact'
  | 'mfa'
  | 'recovery'
  | 'referrals'
  | 'patient_portal'
  | 'notifications';

export interface AbusePolicyConfig {
  threshold: number;
  windowMinutes: number;
  blockMinutes: number;
  auditScope: AbuseAuditScope;
  targetResource: string;
}

export interface AbuseCheckInput {
  policy: AbusePolicyName;
  subjectKey: string;
  actorAccountId?: string | null;
  ipAddress?: string | null;
  correlationId?: string;
}

export interface AbuseCheckResult {
  allowed: boolean;
  attempts: number;
  threshold: number;
  retryAfterSeconds?: number;
}

export interface AbuseBlockStatus {
  blocked: boolean;
  retryAfterSeconds?: number;
}

export interface AbuseProtectionStore {
  isBlocked(
    policy: AbusePolicyName,
    subjectKey: string,
    tx?: Prisma.TransactionClient,
  ): Promise<AbuseBlockStatus>;
  // For transactional calls, the caller records non-success evidence after the transaction ends.
  consumeAttempt(input: AbuseCheckInput, tx?: Prisma.TransactionClient): Promise<AbuseCheckResult>;
  reset(policy: AbusePolicyName, subjectKey: string): Promise<void>;
}

export function buildAbusePoliciesFromEnv(env: AppEnv): Record<AbusePolicyName, AbusePolicyConfig> {
  return {
    login: {
      threshold: env.ABUSE_LOGIN_THRESHOLD,
      windowMinutes: env.ABUSE_LOGIN_WINDOW_MINUTES,
      blockMinutes: env.ABUSE_LOGIN_BLOCK_MINUTES,
      auditScope: 'login',
      targetResource: 'session',
    },
    register: {
      threshold: env.ABUSE_REGISTER_THRESHOLD,
      windowMinutes: env.ABUSE_REGISTER_WINDOW_MINUTES,
      blockMinutes: env.ABUSE_REGISTER_BLOCK_MINUTES,
      auditScope: 'register',
      targetResource: 'digital_account',
    },
    verify_contact: {
      threshold: env.ABUSE_REGISTER_THRESHOLD,
      windowMinutes: env.ABUSE_REGISTER_WINDOW_MINUTES,
      blockMinutes: env.ABUSE_REGISTER_BLOCK_MINUTES,
      auditScope: 'verify_contact',
      targetResource: 'digital_account',
    },
    mfa: {
      threshold: env.ABUSE_MFA_THRESHOLD,
      windowMinutes: env.ABUSE_MFA_WINDOW_MINUTES,
      blockMinutes: env.ABUSE_MFA_BLOCK_MINUTES,
      auditScope: 'mfa',
      targetResource: 'mfa',
    },
    recovery_request: {
      threshold: env.ABUSE_RECOVERY_REQUEST_THRESHOLD,
      windowMinutes: env.ABUSE_RECOVERY_WINDOW_MINUTES,
      blockMinutes: env.ABUSE_RECOVERY_BLOCK_MINUTES,
      auditScope: 'recovery',
      targetResource: 'digital_account',
    },
    recovery_confirm: {
      threshold: env.ABUSE_RECOVERY_CONFIRM_THRESHOLD,
      windowMinutes: env.ABUSE_RECOVERY_WINDOW_MINUTES,
      blockMinutes: env.ABUSE_RECOVERY_BLOCK_MINUTES,
      auditScope: 'recovery',
      targetResource: 'digital_account',
    },
    referral: {
      threshold: env.ABUSE_REGISTER_THRESHOLD,
      windowMinutes: env.ABUSE_REGISTER_WINDOW_MINUTES,
      blockMinutes: env.ABUSE_REGISTER_BLOCK_MINUTES,
      auditScope: 'referrals',
      targetResource: 'referral',
    },
    hospital_record_lookup: {
      threshold: env.ABUSE_REGISTER_THRESHOLD,
      windowMinutes: env.ABUSE_REGISTER_WINDOW_MINUTES,
      blockMinutes: env.ABUSE_REGISTER_BLOCK_MINUTES,
      auditScope: 'patient_portal',
      targetResource: 'hospital_record',
    },
    dni_adapter_lookup: {
      threshold: env.DNI_ADAPTER_ABUSE_THRESHOLD,
      windowMinutes: 15,
      blockMinutes: 15,
      auditScope: 'patient_portal',
      targetResource: 'dni_adapter_lookup',
    },
    chatbot_turn: {
      threshold: 6,
      windowMinutes: 5,
      blockMinutes: 5,
      auditScope: 'patient_portal',
      targetResource: 'chatbot_turn',
    },
    notifications: {
      threshold: env.ABUSE_REGISTER_THRESHOLD * 4,
      windowMinutes: env.ABUSE_REGISTER_WINDOW_MINUTES,
      blockMinutes: env.ABUSE_REGISTER_BLOCK_MINUTES,
      auditScope: 'notifications',
      targetResource: 'administrative_notification',
    },
  };
}

export function deriveOpaqueLimiterKey(
  policy: AbusePolicyName,
  rawSubject: string,
  hmacSecret: string,
): string {
  const normalized = rawSubject.trim().toLowerCase();
  const digest = createHmac('sha256', hmacSecret)
    .update(`${policy}:${normalized}`, 'utf8')
    .digest('hex');
  return `${policy}:${digest}`;
}

function transactionQueryClient(tx: Prisma.TransactionClient) {
  return {
    async query({ text, values = [] }: { text: string; values?: (number | string | null)[] }) {
      // RateLimiterPostgres supplies fixed SQL and separate parameters.
      const rows = await tx.$queryRawUnsafe<{ points: number; expire: bigint | null }[]>(
        text,
        ...values,
      );
      // Match pg's millisecond value as consumed by RateLimiterPostgres arithmetic.
      return {
        rowCount: rows.length,
        rows: rows.map((row) => ({
          ...row,
          expire: row.expire === null ? null : Number(row.expire),
        })),
      };
    },
  };
}

function createLimiter(
  config: AbusePolicyConfig,
  storeClient: Pool | ReturnType<typeof transactionQueryClient>,
  clearExpiredByTimeout: boolean,
): RateLimiterPostgres {
  return new RateLimiterPostgres({
    storeClient,
    storeType: 'pool',
    tableName: 'rate_limits',
    tableCreated: true,
    clearExpiredByTimeout,
    keyPrefix: '',
    // The threshold itself crosses the limit, starting blockDuration.
    points: config.threshold - 1,
    duration: config.windowMinutes * 60,
    blockDuration: config.blockMinutes * 60,
  });
}

export interface PostgresAbuseProtectionOptions {
  pool: Pool;
  auditRepository: AuditRepository;
  hmacSecret: string;
  policies: Record<AbusePolicyName, AbusePolicyConfig>;
}

export class PostgresAbuseProtectionStore implements AbuseProtectionStore {
  private readonly resources?: ResourceAdmission;
  private foreground<T>(work: () => Promise<T>): Promise<T> {
    return this.resources ? this.resources.scope('foreground', work) : work();
  }
  private readonly limiters: Record<AbusePolicyName, RateLimiterPostgres>;
  private readonly policies: Record<AbusePolicyName, AbusePolicyConfig>;
  private readonly auditRepository: AuditRepository;
  private readonly hmacSecret: string;

  constructor(options: PostgresAbuseProtectionOptions) {
    this.resources = admissionForPool(options.pool)?.resources;
    this.policies = options.policies;
    this.auditRepository = options.auditRepository;
    this.hmacSecret = options.hmacSecret;

    const entries = (
      Object.entries(options.policies) as Array<[AbusePolicyName, AbusePolicyConfig]>
    ).map(([name, config]) => {
      if (config.threshold < 2) {
        throw new Error(`El umbral antiabuso de ${name} debe ser >= 2.`);
      }
      return [name, createLimiter(config, options.pool, true)] as const;
    });

    this.limiters = Object.fromEntries(entries) as Record<AbusePolicyName, RateLimiterPostgres>;
  }

  private limiterFor(policy: AbusePolicyName, tx?: Prisma.TransactionClient): RateLimiterPostgres {
    return tx
      ? createLimiter(this.policies[policy], transactionQueryClient(tx), false)
      : this.limiters[policy];
  }

  async isBlocked(
    policy: AbusePolicyName,
    subjectKey: string,
    tx?: Prisma.TransactionClient,
  ): Promise<AbuseBlockStatus> {
    return this.foreground(async () => {
      const config = this.policies[policy];
      const limiter = this.limiterFor(policy, tx);
      const opaqueKey = deriveOpaqueLimiterKey(policy, subjectKey, this.hmacSecret);
      const current = await limiter.get(opaqueKey);

      if (current && current.consumedPoints >= config.threshold && current.msBeforeNext > 0) {
        return {
          blocked: true,
          retryAfterSeconds: Math.max(1, Math.ceil(current.msBeforeNext / 1000)),
        };
      }

      return { blocked: false };
    });
  }

  async consumeAttempt(
    input: AbuseCheckInput,
    tx?: Prisma.TransactionClient,
  ): Promise<AbuseCheckResult> {
    return this.foreground(async () => {
      const config = this.policies[input.policy];
      const limiter = this.limiterFor(input.policy, tx);
      const opaqueKey = deriveOpaqueLimiterKey(input.policy, input.subjectKey, this.hmacSecret);

      try {
        const res = await limiter.consume(opaqueKey, 1);
        return {
          allowed: true,
          attempts: res.consumedPoints,
          threshold: config.threshold,
        };
      } catch (rejected) {
        if (rejected instanceof RateLimiterRes) {
          const retryAfterSeconds = Math.max(1, Math.ceil(rejected.msBeforeNext / 1000));
          const attempts = Math.min(1000, Math.max(config.threshold, rejected.consumedPoints));

          if (!tx)
            await this.auditRepository.recordNonSuccessForDecision({
              action: AuditAction.ABUSE_LIMIT_TRIGGERED,
              targetResource: config.targetResource,
              outcome: AuditOutcome.BLOCKED,
              reasonCode: 'ABUSE_THRESHOLD_REACHED',
              actorAccountId: input.actorAccountId ?? null,
              ipAddress: input.ipAddress ?? null,
              correlationId: resolveCorrelationId(input.correlationId),
              metadata: {
                scope: config.auditScope,
                attempt: attempts,
                threshold: config.threshold,
                windowMinutes: config.windowMinutes,
                blockMinutes: config.blockMinutes,
              },
            });

          return {
            allowed: false,
            attempts,
            threshold: config.threshold,
            retryAfterSeconds,
          };
        }
        throw rejected;
      }
    });
  }

  async reset(policy: AbusePolicyName, subjectKey: string): Promise<void> {
    return this.foreground(async () => {
      const limiter = this.limiters[policy];
      const opaqueKey = deriveOpaqueLimiterKey(policy, subjectKey, this.hmacSecret);
      await limiter.delete(opaqueKey);
    });
  }
}

export function createPostgresAbuseProtectionStore(
  env: AppEnv,
  pool: Pool,
  auditRepository: AuditRepository,
): PostgresAbuseProtectionStore {
  return new PostgresAbuseProtectionStore({
    pool,
    auditRepository,
    hmacSecret: env.CSRF_SECRET,
    policies: buildAbusePoliciesFromEnv(env),
  });
}
