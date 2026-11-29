import { createHmac } from 'node:crypto';
import type { Pool } from 'pg';
import { RateLimiterPostgres, RateLimiterRes } from 'rate-limiter-flexible';
import type { AppEnv } from '../../config/env.js';
import { AuditAction, AuditOutcome } from '../../generated/prisma/client.js';
import type { AuditRepository } from '../../modules/audit/audit.repository.js';
import { resolveCorrelationId } from '../observability/correlation.js';

export type AbusePolicyName =
  'login' | 'register' | 'verify_contact' | 'mfa' | 'recovery_request' | 'recovery_confirm';

export type AbuseAuditScope = 'login' | 'register' | 'verify_contact' | 'mfa' | 'recovery';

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
  isBlocked(policy: AbusePolicyName, subjectKey: string): Promise<AbuseBlockStatus>;
  consumeAttempt(input: AbuseCheckInput): Promise<AbuseCheckResult>;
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

export interface PostgresAbuseProtectionOptions {
  pool: Pool;
  auditRepository: AuditRepository;
  hmacSecret: string;
  policies: Record<AbusePolicyName, AbusePolicyConfig>;
}

export class PostgresAbuseProtectionStore implements AbuseProtectionStore {
  private readonly limiters: Record<AbusePolicyName, RateLimiterPostgres>;
  private readonly policies: Record<AbusePolicyName, AbusePolicyConfig>;
  private readonly auditRepository: AuditRepository;
  private readonly hmacSecret: string;

  constructor(options: PostgresAbuseProtectionOptions) {
    this.policies = options.policies;
    this.auditRepository = options.auditRepository;
    this.hmacSecret = options.hmacSecret;

    const entries = (
      Object.entries(options.policies) as Array<[AbusePolicyName, AbusePolicyConfig]>
    ).map(([name, config]) => {
      if (config.threshold < 2) {
        throw new Error(`El umbral antiabuso de ${name} debe ser >= 2.`);
      }
      // En rate-limiter-flexible, points = threshold - 1 garantiza de forma atómica
      // que el intento que ALCANZA el umbral (intento #threshold) activa blockDuration
      // y es bloqueado de inmediato conforme a SPEC-001 (FR-006, SC-007).
      const limiter = new RateLimiterPostgres({
        storeClient: options.pool,
        tableName: 'rate_limits',
        tableCreated: true,
        keyPrefix: '',
        points: config.threshold - 1,
        duration: config.windowMinutes * 60,
        blockDuration: config.blockMinutes * 60,
      });
      return [name, limiter] as const;
    });

    this.limiters = Object.fromEntries(entries) as Record<AbusePolicyName, RateLimiterPostgres>;
  }

  async isBlocked(policy: AbusePolicyName, subjectKey: string): Promise<AbuseBlockStatus> {
    const config = this.policies[policy];
    const limiter = this.limiters[policy];
    const opaqueKey = deriveOpaqueLimiterKey(policy, subjectKey, this.hmacSecret);
    const current = await limiter.get(opaqueKey);

    if (current && current.consumedPoints >= config.threshold && current.msBeforeNext > 0) {
      return {
        blocked: true,
        retryAfterSeconds: Math.max(1, Math.ceil(current.msBeforeNext / 1000)),
      };
    }

    return { blocked: false };
  }

  async consumeAttempt(input: AbuseCheckInput): Promise<AbuseCheckResult> {
    const config = this.policies[input.policy];
    const limiter = this.limiters[input.policy];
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

        await this.auditRepository.recordNonSuccessIndependent({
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
  }

  async reset(policy: AbusePolicyName, subjectKey: string): Promise<void> {
    const limiter = this.limiters[policy];
    const opaqueKey = deriveOpaqueLimiterKey(policy, subjectKey, this.hmacSecret);
    await limiter.delete(opaqueKey);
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
