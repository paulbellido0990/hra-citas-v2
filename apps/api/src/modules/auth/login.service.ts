import { isIP, SocketAddress } from 'node:net';
import type { AccountStatus, PrismaClient, RoleCode } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import { resolveCorrelationId } from '../../shared/observability/correlation.js';
import type { AbuseProtectionStore } from '../../shared/security/abuse-protection.js';
import {
  getDummyHash,
  verifyAgainstDummyHash,
  verifyPassword,
} from '../../shared/security/password.js';
import { hashOpaqueToken } from '../../shared/security/tokens.js';
import type { AuditRepository } from '../audit/audit.repository.js';
import type { SessionService } from './session.service.js';

interface PrimaryCredential {
  status: AccountStatus;
  contactVerifiedAt: Date | null;
  passwordHash: string;
}

interface LoginRequestContext {
  ip?: string;
  userAgent?: string;
  previousSessionToken?: string;
}

export function invalidCredentials() {
  return new HttpError(401, 'UNAUTHENTICATED', 'Correo o contraseña no válidos.');
}

function canAuthenticate(account: PrimaryCredential | null): account is PrimaryCredential {
  return account?.status === 'ACTIVE' && account.contactVerifiedAt !== null;
}

export async function verifyPrimaryPassword(account: PrimaryCredential | null, password: string) {
  // Both paths share the one-time initialization cost on a cold process.
  await getDummyHash();
  if (!canAuthenticate(account) || !account.passwordHash.startsWith('$argon2id$')) {
    return verifyAgainstDummyHash(password);
  }
  return verifyPassword(account.passwordHash, password);
}

export class LoginService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly sessions: SessionService,
    private readonly audit: AuditRepository,
    private readonly abuse: AbuseProtectionStore,
  ) {}

  private auditContext(rawIp?: string) {
    const address = rawIp && isIP(rawIp) ? rawIp : null;
    const normalized =
      address && isIP(address) === 6
        ? new SocketAddress({ address, family: 'ipv6' }).address
        : address;
    // Treat IPv4-mapped socket addresses as the corresponding IPv4 origin.
    const ipAddress =
      normalized?.startsWith('::ffff:') && isIP(normalized.slice(7)) === 4
        ? normalized.slice(7)
        : normalized;
    return {
      ipAddress,
      correlationId: resolveCorrelationId(),
      metadata: { scope: 'login', channel: 'api' },
    };
  }

  private async checkBlocks(keys: string[], context: ReturnType<LoginService['auditContext']>) {
    const blocks = await Promise.all(keys.map((key) => this.abuse.isBlocked('login', key)));
    if (!blocks.some((result) => result.blocked)) return;
    await this.audit.recordNonSuccessForDecision({
      ...context,
      action: 'ABUSE_LIMIT_TRIGGERED',
      targetResource: 'session',
      outcome: 'BLOCKED',
      reasonCode: 'ABUSE_THRESHOLD_REACHED',
    });
    throw this.rateLimit(Math.max(...blocks.map((result) => result.retryAfterSeconds ?? 1)));
  }

  private rateLimit(retryAfterSeconds: number) {
    return new HttpError(
      429,
      'ABUSE_LIMIT_TRIGGERED',
      'Demasiados intentos. Intenta más tarde.',
      retryAfterSeconds,
    );
  }

  private async rejectAttempt(
    keys: string[],
    context: ReturnType<LoginService['auditContext']>,
    reasonCode: string,
  ) {
    await this.audit.recordNonSuccessForDecision({
      ...context,
      action: 'LOGIN_FAILED',
      targetResource: 'session',
      outcome: 'DENIED',
      reasonCode,
    });
    // Complete both writes even when one fails, so the other scope is accounted for.
    // Each subject's limiter may perform a second SQL statement when the
    // threshold is reached. Finish that scope before the next subject starts,
    // preserving the prohibition on nested checkout/control while holding SQL.
    const results: PromiseSettledResult<
      Awaited<ReturnType<AbuseProtectionStore['consumeAttempt']>>
    >[] = [];
    for (const subjectKey of keys) {
      try {
        results.push({
          status: 'fulfilled',
          value: await this.abuse.consumeAttempt({
            policy: 'login',
            subjectKey,
            ipAddress: context.ipAddress,
            correlationId: context.correlationId,
          }),
        });
      } catch (reason) {
        results.push({ status: 'rejected', reason });
      }
    }
    let retryAfter = 0;
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason;
      if (!result.value.allowed)
        retryAfter = Math.max(retryAfter, result.value.retryAfterSeconds ?? 1);
    }
    if (retryAfter) throw this.rateLimit(retryAfter);
  }

  async rejectInvalidInput(ip?: string) {
    const context = this.auditContext(ip);
    const keys = ['ip:' + (context.ipAddress ?? 'unknown')];
    await this.checkBlocks(keys, context);
    await this.rejectAttempt(keys, context, 'INVALID_LOGIN_INPUT');
  }

  async login(email: string, password: string, request: LoginRequestContext) {
    const context = this.auditContext(request.ip);
    const keys = ['account:' + email, 'ip:' + (context.ipAddress ?? 'unknown')];
    await this.checkBlocks(keys, context);
    const candidate = await this.prisma.digitalAccount.findUnique({
      where: { email },
      select: { id: true, status: true, contactVerifiedAt: true, passwordHash: true },
    });
    if (!(await verifyPrimaryPassword(candidate, password)) || !candidate) {
      await this.rejectAttempt(keys, context, 'INVALID_CREDENTIALS');
      throw invalidCredentials();
    }

    await this.checkBlocks(keys, context);
    const result = await this.prisma
      .$transaction(async (tx) => {
        const previousToken = request.previousSessionToken?.trim();
        const previous = previousToken
          ? await tx.session.findUnique({
              where: { tokenHash: hashOpaqueToken(previousToken) },
              select: { id: true, accountId: true },
            })
          : null;
        // Lock both parents in UUID order before touching sessions or their audit FKs.
        // data-model.md §2.1, §2.3, §2.5 and §3: re-read credentials and privileges under the locks.
        await tx.$queryRaw`SELECT id FROM digital_accounts
          WHERE id IN (${candidate.id}::uuid, ${previous?.accountId ?? candidate.id}::uuid)
          ORDER BY id FOR UPDATE`;
        const account = await tx.digitalAccount.findUnique({
          where: { id: candidate.id },
          select: {
            id: true,
            email: true,
            status: true,
            contactVerifiedAt: true,
            passwordHash: true,
            mfaStatus: true,
            hospitalLink: { select: { id: true } },
          },
        });
        if (
          !canAuthenticate(account) ||
          account.email !== email ||
          account.passwordHash !== candidate.passwordHash
        )
          return null;

        const roles = await tx.$queryRaw<{ code: RoleCode; is_privileged: boolean }[]>`
        SELECT r.code, r.is_privileged FROM account_roles ar
        JOIN roles r ON r.id = ar.role_id
        WHERE ar.account_id = ${account.id}::uuid
        ORDER BY r.id FOR SHARE OF ar, r
      `;
        const mfaRequired = roles.some((role) => role.is_privileged);
        const authLevel = mfaRequired ? 'MFA_PENDING' : 'STANDARD';
        const [previousSession] = previous
          ? await tx.$queryRaw<{ id: string }[]>`
              SELECT id FROM sessions
              WHERE id = ${previous.id}::uuid AND account_id = ${previous.accountId}::uuid
              FOR UPDATE
            `
          : [];
        if (previousSession) {
          await this.sessions.revokeSessionById(
            {
              sessionId: previousSession.id,
              reason: 'USER_LOGOUT',
              ipAddress: context.ipAddress,
              correlationId: context.correlationId,
            },
            tx,
          );
        }
        const created = await this.sessions.createSession(
          {
            accountId: account.id,
            authLevel,
            ipAddress: context.ipAddress,
            userAgent: request.userAgent,
          },
          tx,
        );
        await this.audit.recordSuccessInTransaction(tx, {
          ...context,
          action: 'LOGIN_SUCCEEDED',
          targetResource: 'session',
          targetId: created.session.id,
          actorAccountId: account.id,
          metadata: { ...context.metadata, authLevel },
        });
        return {
          ...created,
          identity: {
            authLevel,
            mfaRequired,
            mfaStatus: account.mfaStatus,
            account: {
              id: account.id,
              email: account.email,
              roles: roles.map((role) => role.code),
              hasLinkedHospitalRecord: account.hospitalLink !== null,
            },
          },
        };
      })
      .catch(async () => {
        await this.audit.recordNonSuccessForDecision({
          ...context,
          action: 'LOGIN_FAILED',
          targetResource: 'session',
          outcome: 'FAILED',
          reasonCode: 'LOGIN_TRANSACTION_FAILED',
        });
        throw new HttpError(500, 'INTERNAL_SERVER_ERROR', 'No fue posible iniciar sesión.');
      });

    if (!result) {
      await this.rejectAttempt(keys, context, 'INVALID_CREDENTIALS');
      throw invalidCredentials();
    }
    return result;
  }
}
