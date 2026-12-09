import { createHash, createHmac, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import {
  AuditAction,
  AuthLevel,
  MfaStatus,
  RoleCode,
  SessionStatus,
} from '../../src/generated/prisma/client.js';
import { AuditRepository } from '../../src/modules/audit/audit.repository.js';
import { DniAdapterClient } from '../../src/modules/hospital-records/dni-adapter.client.js';
import { DniAttestationRepository } from '../../src/modules/hospital-records/dni-attestation.repository.js';
import { DniLookupService } from '../../src/modules/hospital-records/dni-lookup.service.js';
import { DniProvenanceService } from '../../src/modules/hospital-records/dni-provenance.service.js';
import {
  DniQuotaControlUnavailableError,
  DniQuotaRepository,
} from '../../src/modules/hospital-records/dni-quota.repository.js';
import { HttpError } from '../../src/shared/http/errors.js';
import { createLogger } from '../../src/shared/observability/logger.js';
import { createPostgresAbuseProtectionStore } from '../../src/shared/security/abuse-protection.js';
import {
  LAB_INTERNAL_SECRET,
  LAB_ORIGIN,
  LAB_PROVENANCE_KEY,
  Spec011DniLab,
  newSyntheticAttestationId,
  type AuthenticatedActor,
} from '../support/spec011-dni-lab.js';

function makeLookupBody(syntheticDni: string, purposeCode = 'ADMISSION_NEW_RECORD') {
  return {
    syntheticDni,
    purposeCode,
    consentAttestation: {
      attested: true,
      attestationId: newSyntheticAttestationId(),
      basisType: 'SYNTHETIC_EXPLICIT_CONSENT',
      targetScope: 'SINGLE_DNI_LOOKUP',
    },
  };
}

async function postLookup(actor: AuthenticatedActor, body: unknown, apiUrl: string) {
  return fetch(`${apiUrl}/api/v1/admin/hospital-records/dni-lookup`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: LAB_ORIGIN,
      Cookie: actor.cookieHeader,
      'X-CSRF-Token': actor.csrfToken,
    },
    body: JSON.stringify(body),
  });
}

describe('SPEC-011 US2: Multi-replica anti-abuse, atomic UTC global quota, and minimized audit', () => {
  it('admits attempts 1..10 across api1/api2, blocks attempt 11 for 15m without blocking SPEC-006/RF-009, rejects batches, and leaks zero PII', async () => {
    const logLines: string[] = [];
    const sink = new Writable({
      write(chunk, _enc, cb) {
        logLines.push(String(chunk));
        cb();
      },
    });
    const logger = createLogger({ destination: sink });

    const lab = await Spec011DniLab.start({ label: 'us2abuse', logger });
    try {
      const actor = await lab.createActor({
        localName: 'adm-abuse',
        role: RoleCode.ADMISION_HRA,
        scopes: ['dni_adapter_lookup', 'create_manual', 'lookup', 'correct'],
      });

      // Batch / wildcard rejection does not consume abuse or quota
      for (const badBody of [
        { dnis: ['91000001', '91000002'] },
        { ...makeLookupBody('91000001'), extra: 'forbidden' },
        makeLookupBody('910000*'),
      ]) {
        const res = await postLookup(actor, badBody, lab.api1Url);
        expect(res.status).toBe(400);
        expect(res.headers.get('cache-control')).toBe('no-store');
      }

      // Attempts 1..10 alternating api1 and api2 -> all admitted (200)
      let sampleReceipt = '';
      for (let i = 1; i <= 10; i++) {
        const targetApi = i % 2 === 1 ? lab.api1Url : lab.api2Url;
        const res = await postLookup(actor, makeLookupBody('91000001'), targetApi);
        expect(res.status).toBe(200);
        const body = (await res.json()) as { provenanceReceipt?: string };
        if (i === 1 && body.provenanceReceipt) sampleReceipt = body.provenanceReceipt;
      }

      // Attempt 11 on api2 -> 429 DNI_ABUSE_BLOCKED with Retry-After (~15 min)
      const blocked = await postLookup(actor, makeLookupBody('91000001'), lab.api2Url);
      expect(blocked.status).toBe(429);
      expect(blocked.headers.get('cache-control')).toBe('no-store');
      expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
      const blockedBody = (await blocked.json()) as { code: string };
      expect(blockedBody.code).toBe('DNI_ABUSE_BLOCKED');

      // SPEC-006 lookup and RF-009 manual creation remain completely unblocked
      const manualRes = await fetch(`${lab.api1Url}/api/v1/admin/hospital-records`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: LAB_ORIGIN,
          Cookie: actor.cookieHeader,
          'X-CSRF-Token': actor.csrfToken,
          'Idempotency-Key': `manual-after-abuse-${randomUUID()}`,
        },
        body: JSON.stringify({
          syntheticDni: '91000077',
          hraHistoryCode: 'HRA-SYN-9177',
          fullName: 'PACIENTE MANUAL CONTINUIDAD',
          sisCoverageStatus: 'SIS_UNVERIFIED',
        }),
      });
      expect(manualRes.status).toBe(201);

      // Verify zero PII/secret/receipt leakage in security_audit_logs and HTTP logs
      const auditRows = await lab.db.prisma.securityAuditLog.findMany({
        where: {
          action: {
            in: [
              AuditAction.DNI_LOOKUP_SUCCEEDED,
              AuditAction.DNI_LOOKUP_NOT_FOUND,
              AuditAction.DNI_LOOKUP_FAILED,
              AuditAction.DNI_LOOKUP_QUOTA_EXCEEDED,
              AuditAction.ABUSE_LIMIT_TRIGGERED,
            ],
          },
        },
      });
      expect(auditRows.length).toBeGreaterThanOrEqual(10);
      const serializedAudit = JSON.stringify(auditRows);
      expect(serializedAudit).not.toContain('91000001');
      expect(serializedAudit).not.toContain('ANA MARIA QUISPE');
      expect(serializedAudit).not.toContain(LAB_INTERNAL_SECRET);
      if (sampleReceipt) {
        expect(serializedAudit).not.toContain(sampleReceipt);
      }

      const combinedLogs = logLines.join('\n');
      expect(combinedLogs).not.toContain('91000001');
      expect(combinedLogs).not.toContain('ANA MARIA QUISPE');
      expect(combinedLogs).not.toContain(LAB_INTERNAL_SECRET);
      if (sampleReceipt) {
        expect(combinedLogs).not.toContain(sampleReceipt);
      }
    } finally {
      await lab.stop();
    }
  }, 45_000);

  it('enforces atomic global daily quota under 2-replica contention, counts misses/errors, handles UTC midnight rollover, and fails closed on daily_limit mismatch', async () => {
    const lab = await Spec011DniLab.start({
      label: 'us2quota',
      dailyQuotaReplica1: 4,
      dailyQuotaReplica2: 4,
    });
    try {
      const actors = await Promise.all(
        Array.from({ length: 6 }, (_, idx) =>
          lab.createActor({
            localName: `adm-q${idx}`,
            role: RoleCode.ADMISION_HRA,
            scopes: ['dni_adapter_lookup'],
          }),
        ),
      );

      // Fire 6 concurrent requests across api1 and api2 (mix of MATCHED, NOT_FOUND, and 503 error)
      const responses = await Promise.all([
        postLookup(actors[0]!, makeLookupBody('91000001'), lab.api1Url),
        postLookup(actors[1]!, makeLookupBody('91999901'), lab.api2Url),
        postLookup(actors[2]!, makeLookupBody('91999951'), lab.api1Url),
        postLookup(actors[3]!, makeLookupBody('91000002'), lab.api2Url),
        postLookup(actors[4]!, makeLookupBody('91000003'), lab.api1Url),
        postLookup(actors[5]!, makeLookupBody('91000004'), lab.api2Url),
      ]);

      const quotaExceeded = [];
      for (const r of responses) {
        if (r.status === 429) {
          const b = (await r.json()) as { code: string };
          if (b.code === 'DNI_GLOBAL_QUOTA_EXCEEDED') quotaExceeded.push(r);
        }
      }
      expect(quotaExceeded.length).toBe(2);

      const quotaRows = await lab.db.prisma.dniAdapterDailyQuota.findMany();
      expect(quotaRows.length).toBe(1);
      expect(quotaRows[0]!.consumedCount).toBe(4);
      expect(quotaRows[0]!.dailyLimit).toBe(4);

      // Deterministic UTC midnight rollover creates next UTC date row cleanly
      const quotaRepo = new DniQuotaRepository(lab.db.prisma);
      const tomorrowUtc = new Date(Date.now() + 25 * 60 * 60 * 1000);
      const nextDayReservation = await quotaRepo.reserveInvocation(4, { nowOverride: tomorrowUtc });
      expect(nextDayReservation.consumedCount).toBe(1);
      expect(nextDayReservation.dailyLimit).toBe(4);

      // Replica daily_limit mismatch fails closed with 503 DNI_QUOTA_CONFIG_MISMATCH
      await expect(
        quotaRepo.reserveInvocation(99, { nowOverride: tomorrowUtc }),
      ).rejects.toMatchObject({ statusCode: 503, code: 'DNI_QUOTA_CONFIG_MISMATCH' });
    } finally {
      await lab.stop();
    }
  }, 45_000);

  it('VAL-011-01: enforces 100/day UTC global quota under 2-replica contention across 12 actors, fails closed on quota repo outage (0 FastAPI calls), and handles uncertain commit with 0 retry/dispatch/refund', async () => {
    const lab = await Spec011DniLab.start({
      label: 'val01101',
      dailyQuotaReplica1: 100,
      dailyQuotaReplica2: 100,
    });
    try {
      // Create 12 ADMISION_HRA actors (each performs <= 9 requests < 10 individual threshold)
      const actors: AuthenticatedActor[] = [];
      for (let i = 0; i < 12; i++) {
        actors.push(
          await lab.createActor({
            localName: `adm-q100-${i}`,
            role: RoleCode.ADMISION_HRA,
            scopes: ['dni_adapter_lookup'],
            apiUrl: i % 2 === 0 ? lab.api1Url : lab.api2Url,
          }),
        );
      }

      // Send 106 total requests in bounded batches across both replicas (100 admitted, 6 rejected 429 DNI_GLOBAL_QUOTA_EXCEEDED)
      let admitted = 0;
      let globalQuotaBlocked = 0;
      let abuseBlocked = 0;

      const totalRequests = 106;
      const batchSize = 8;
      for (let start = 0; start < totalRequests; start += batchSize) {
        const batch = [];
        for (let idx = start; idx < Math.min(start + batchSize, totalRequests); idx++) {
          const actor = actors[idx % actors.length]!;
          const targetApi = idx % 2 === 0 ? lab.api1Url : lab.api2Url;
          batch.push(postLookup(actor, makeLookupBody('91000001'), targetApi));
        }
        const results = await Promise.all(batch);
        for (const r of results) {
          if (r.status === 200) {
            admitted += 1;
          } else if (r.status === 429) {
            const b = (await r.json()) as { code: string };
            if (b.code === 'DNI_GLOBAL_QUOTA_EXCEEDED') globalQuotaBlocked += 1;
            if (b.code === 'DNI_ABUSE_BLOCKED') abuseBlocked += 1;
          }
        }
      }

      expect(abuseBlocked).toBe(0);
      expect(admitted).toBe(100);
      expect(globalQuotaBlocked).toBe(6);

      const quotaRow = await lab.db.prisma.dniAdapterDailyQuota.findFirstOrThrow();
      expect(quotaRow.dailyLimit).toBe(100);
      expect(quotaRow.consumedCount).toBe(100);

      // Forced quota repository failure -> 503 DNI_QUOTA_CONTROL_UNAVAILABLE with 0 calls to FastAPI
      const freshActor = await lab.createActor({
        localName: 'adm-qfault',
        role: RoleCode.ADMISION_HRA,
        scopes: ['dni_adapter_lookup'],
      });
      const activeSession = await lab.db.prisma.session.findUniqueOrThrow({
        where: { id: freshActor.sessionId },
      });
      const sessionCtx = {
        sessionId: activeSession.id,
        accountId: freshActor.accountId,
        email: freshActor.email,
        accountStatus: 'ACTIVE' as const,
        mfaStatus: 'ENABLED' as const,
        isPrivileged: true,
        roles: [RoleCode.ADMISION_HRA],
        permissions: [{ resource: 'hospital_record', action: 'dni_adapter_lookup' }],
        authLevel: activeSession.authLevel,
        createdAt: activeSession.createdAt,
        lastActivityAt: activeSession.lastActivityAt,
        idleExpiresAt: activeSession.idleExpiresAt,
        absoluteExpiresAt: activeSession.absoluteExpiresAt,
      };
      const auditRepo = new AuditRepository(lab.db.prisma);
      const abuse = createPostgresAbuseProtectionStore(lab.env1, lab.db.pool, auditRepo);

      let fastApiCalls = 0;
      const spiedClient = new DniAdapterClient({
        baseUrl: lab.fastApiUrl,
        internalSecret: LAB_INTERNAL_SECRET,
        timeoutMs: 3500,
        maxConcurrency: 8,
      });
      const origLookup = spiedClient.lookup.bind(spiedClient);
      spiedClient.lookup = async (...args) => {
        fastApiCalls += 1;
        return origLookup(...args);
      };

      const failingQuotaRepo = new DniQuotaRepository(lab.db.prisma);
      failingQuotaRepo.reserveInvocation = async () => {
        throw new DniQuotaControlUnavailableError();
      };

      const svcQuotaDown = new DniLookupService({
        prisma: lab.db.prisma,
        env: lab.env1,
        auditRepository: auditRepo,
        abuseProtection: abuse,
        quotaRepository: failingQuotaRepo,
        attestationRepository: new DniAttestationRepository(lab.db.prisma),
        provenanceService: new DniProvenanceService(LAB_PROVENANCE_KEY),
        adapterClient: spiedClient,
      });

      await expect(
        svcQuotaDown.lookup(
          { session: sessionCtx, ipAddress: '127.0.0.1' },
          makeLookupBody('91000001'),
          randomUUID(),
        ),
      ).rejects.toMatchObject({ statusCode: 503, code: 'DNI_QUOTA_CONTROL_UNAVAILABLE' });
      expect(fastApiCalls).toBe(0);

      // Uncertain DB commit: commit succeeds in PostgreSQL on next UTC day, then throws post-commit uncertainty -> 503, 0 retry, 0 FastAPI dispatch, 0 refund
      const realQuotaRepo = new DniQuotaRepository(lab.db.prisma);
      const nextUtcDay = new Date(Date.now() + 30 * 60 * 60 * 1000);
      let reserveAttempts = 0;
      const uncertainQuotaRepo = new DniQuotaRepository(lab.db.prisma);
      uncertainQuotaRepo.reserveInvocation = async (limit) => {
        reserveAttempts += 1;
        await realQuotaRepo.reserveInvocation(limit, { nowOverride: nextUtcDay });
        throw new DniQuotaControlUnavailableError();
      };

      const svcUncertain = new DniLookupService({
        prisma: lab.db.prisma,
        env: lab.env1,
        auditRepository: auditRepo,
        abuseProtection: abuse,
        quotaRepository: uncertainQuotaRepo,
        attestationRepository: new DniAttestationRepository(lab.db.prisma),
        provenanceService: new DniProvenanceService(LAB_PROVENANCE_KEY),
        adapterClient: spiedClient,
      });

      await expect(
        svcUncertain.lookup(
          { session: sessionCtx, ipAddress: '127.0.0.1' },
          makeLookupBody('91000001'),
          randomUUID(),
        ),
      ).rejects.toMatchObject({ statusCode: 503, code: 'DNI_QUOTA_CONTROL_UNAVAILABLE' });
      expect(reserveAttempts).toBe(1);
      expect(fastApiCalls).toBe(0);

      const allQuotaRows = await lab.db.prisma.dniAdapterDailyQuota.findMany({
        orderBy: { quotaDateUtc: 'asc' },
      });
      expect(allQuotaRows.length).toBe(2);
      expect(allQuotaRows[1]!.consumedCount).toBe(1);
    } finally {
      await lab.stop();
    }
  }, 60_000);
});

describe('SPEC-011 US3: Resilience, zero SQL tx during I/O, causal revocation, fail-closed audit, and manual continuity', () => {
  it('maps timeout (504), unavailable (503), provider quota (429), invalid (502), startup quarantine (503), and concurrency saturation (503 RESOURCE_BUSY) with permit release', async () => {
    const lab = await Spec011DniLab.start({
      label: 'us3faults',
      initialQuarantineElapsed: false,
      timeoutMs: 900,
      maxConcurrency: 2,
    });
    try {
      const actor = await lab.createActor({
        localName: 'adm-us3',
        role: RoleCode.ADMISION_HRA,
        scopes: ['dni_adapter_lookup', 'create_manual'],
      });

      // 1. During startup quarantine: lookup returns 503 + Retry-After, while manual RF-009 still works!
      const quarantined = await postLookup(actor, makeLookupBody('91000001'), lab.api1Url);
      expect(quarantined.status).toBe(503);
      expect(Number(quarantined.headers.get('retry-after'))).toBeGreaterThan(0);

      const manualDuringQuarantine = await fetch(`${lab.api1Url}/api/v1/admin/hospital-records`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: LAB_ORIGIN,
          Cookie: actor.cookieHeader,
          'X-CSRF-Token': actor.csrfToken,
          'Idempotency-Key': `manual-quarantine-${randomUUID()}`,
        },
        body: JSON.stringify({
          syntheticDni: '91000088',
          hraHistoryCode: 'HRA-SYN-9188',
          fullName: 'PACIENTE CONTINUIDAD CUARENTENA',
          sisCoverageStatus: 'SIS_UNVERIFIED',
        }),
      });
      expect(manualDuringQuarantine.status).toBe(201);

      // Advance harness clock past 65s quarantine
      await lab.advanceFastApiClock(70);

      // 2. Controlled provider error mappings
      const timeoutRes = await postLookup(actor, makeLookupBody('91999950'), lab.api1Url);
      expect(timeoutRes.status).toBe(504);
      expect(((await timeoutRes.json()) as { code: string }).code).toBe('DNI_ADAPTER_TIMEOUT');

      const unavailRes = await postLookup(actor, makeLookupBody('91999951'), lab.api1Url);
      expect(unavailRes.status).toBe(503);
      expect(((await unavailRes.json()) as { code: string }).code).toBe('DNI_ADAPTER_UNAVAILABLE');

      const provQuotaRes = await postLookup(actor, makeLookupBody('91999952'), lab.api1Url);
      expect(provQuotaRes.status).toBe(429);
      expect(((await provQuotaRes.json()) as { code: string }).code).toBe(
        'DNI_PROVIDER_QUOTA_EXCEEDED',
      );
      expect(Number(provQuotaRes.headers.get('retry-after'))).toBeGreaterThan(0);

      const invalidRes = await postLookup(actor, makeLookupBody('91999953'), lab.api1Url);
      expect(invalidRes.status).toBe(502);
      expect(((await invalidRes.json()) as { code: string }).code).toBe(
        'DNI_ADAPTER_INVALID_RESPONSE',
      );

      // 3. Concurrency saturation (maxConcurrency=2) + pg_stat_activity check (0 open SQL tx during I/O)
      const actorC = await lab.createActor({
        localName: 'adm-conc',
        role: RoleCode.ADMISION_HRA,
        scopes: ['dni_adapter_lookup'],
      });
      const inFlightPromises = [
        postLookup(actorC, makeLookupBody('91999954'), lab.api1Url),
        postLookup(actorC, makeLookupBody('91999954'), lab.api1Url),
        postLookup(actorC, makeLookupBody('91999954'), lab.api1Url),
        postLookup(actorC, makeLookupBody('91999954'), lab.api1Url),
      ];

      // Sample pg_stat_activity while 91999954 (450ms delay) is actively in FastAPI I/O (after Phase 1 finishes)
      await delay(280);
      const openTxRows = await lab.db.prisma.$queryRaw<Array<{ cnt: bigint }>>`
        SELECT COUNT(*)::bigint AS cnt
        FROM pg_stat_activity
        WHERE datname = current_database()
          AND pid <> pg_backend_pid()
          AND state IN ('idle in transaction', 'idle in transaction (aborted)')
      `;
      expect(Number(openTxRows[0]?.cnt ?? 0)).toBe(0);

      const concResponses = await Promise.all(inFlightPromises);
      const statuses = concResponses.map((r) => r.status).sort();
      // 2 accepted (200 or 403 if concurrent same-session invalidation), 2 rejected 503 RESOURCE_BUSY
      const busyResponses = [];
      for (const r of concResponses) {
        if (r.status === 503) {
          const b = (await r.json()) as { code: string };
          if (b.code === 'RESOURCE_BUSY') busyResponses.push(b);
        }
      }
      expect(busyResponses.length).toBeGreaterThanOrEqual(2);
      expect(statuses.length).toBe(4);

      // Permits must be released in finally: subsequent call succeeds 200
      const afterSat = await postLookup(actorC, makeLookupBody('91000001'), lab.api1Url);
      expect(afterSat.status).toBe(200);
    } finally {
      await lab.stop();
    }
  }, 45_000);

  it('denies delivery causally on concurrent scope/session revocation before Phase 3 and fails closed (503 DNI_AUDIT_UNAVAILABLE) if audit persistence fails', async () => {
    const lab = await Spec011DniLab.start({ label: 'us3causal' });
    try {
      const actor = await lab.createActor({
        localName: 'adm-revoke',
        role: RoleCode.ADMISION_HRA,
        scopes: ['dni_adapter_lookup'],
      });
      const est = await lab.db.prisma.hraEstablishment.findFirstOrThrow();
      const auditRepo = new AuditRepository(lab.db.prisma);
      const abuse = createPostgresAbuseProtectionStore(lab.env1, lab.db.pool, auditRepo);

      // 1. Causal barrier: revoke hospital_record_scopes AFTER FastAPI returns MATCHED, BEFORE Phase 3
      const serviceWithRevokeBarrier = new DniLookupService({
        prisma: lab.db.prisma,
        env: lab.env1,
        auditRepository: auditRepo,
        abuseProtection: abuse,
        quotaRepository: new DniQuotaRepository(lab.db.prisma),
        attestationRepository: new DniAttestationRepository(lab.db.prisma),
        provenanceService: new DniProvenanceService(LAB_PROVENANCE_KEY),
        adapterClient: new DniAdapterClient({
          baseUrl: lab.fastApiUrl,
          internalSecret: LAB_INTERNAL_SECRET,
          timeoutMs: 3500,
          maxConcurrency: 8,
        }),
        onBeforePhase3Reauth: async () => {
          await lab.db.prisma.hospitalRecordScope.update({
            where: {
              accountId_establishmentId_action: {
                accountId: actor.accountId,
                establishmentId: est.id,
                action: 'dni_adapter_lookup',
              },
            },
            data: { revokedAt: new Date() },
          });
        },
      });

      const activeSession = await lab.db.prisma.session.findUniqueOrThrow({
        where: { id: actor.sessionId },
      });
      const sessionCtx = {
        sessionId: activeSession.id,
        accountId: actor.accountId,
        email: actor.email,
        accountStatus: 'ACTIVE' as const,
        mfaStatus: 'ENABLED' as const,
        isPrivileged: true,
        roles: [RoleCode.ADMISION_HRA],
        permissions: [{ resource: 'hospital_record', action: 'dni_adapter_lookup' }],
        authLevel: activeSession.authLevel,
        createdAt: activeSession.createdAt,
        lastActivityAt: activeSession.lastActivityAt,
        idleExpiresAt: activeSession.idleExpiresAt,
        absoluteExpiresAt: activeSession.absoluteExpiresAt,
      };

      await expect(
        serviceWithRevokeBarrier.lookup(
          { session: sessionCtx, ipAddress: '127.0.0.1' },
          makeLookupBody('91000001'),
          randomUUID(),
        ),
      ).rejects.toMatchObject({ statusCode: 403, code: 'HOSPITAL_RECORD_SCOPE_REQUIRED' });

      // Restore scope and test forced audit persistence failure -> 503 DNI_AUDIT_UNAVAILABLE
      await lab.db.prisma.hospitalRecordScope.update({
        where: {
          accountId_establishmentId_action: {
            accountId: actor.accountId,
            establishmentId: est.id,
            action: 'dni_adapter_lookup',
          },
        },
        data: { revokedAt: null },
      });

      const failingAuditRepo = Object.create(auditRepo) as AuditRepository;
      failingAuditRepo.recordSuccessInTransaction = async () => {
        throw new Error('simulated audit write outage');
      };

      const serviceWithFailingAudit = new DniLookupService({
        prisma: lab.db.prisma,
        env: lab.env1,
        auditRepository: failingAuditRepo,
        abuseProtection: abuse,
        quotaRepository: new DniQuotaRepository(lab.db.prisma),
        attestationRepository: new DniAttestationRepository(lab.db.prisma),
        provenanceService: new DniProvenanceService(LAB_PROVENANCE_KEY),
        adapterClient: new DniAdapterClient({
          baseUrl: lab.fastApiUrl,
          internalSecret: LAB_INTERNAL_SECRET,
          timeoutMs: 3500,
          maxConcurrency: 8,
        }),
      });

      try {
        await serviceWithFailingAudit.lookup(
          { session: sessionCtx, ipAddress: '127.0.0.1' },
          makeLookupBody('91000001'),
          randomUUID(),
        );
        expect.unreachable('should fail closed on audit outage');
      } catch (err) {
        expect(err).toBeInstanceOf(HttpError);
        expect((err as HttpError).statusCode).toBe(503);
        expect((err as HttpError).code).toBe('DNI_AUDIT_UNAVAILABLE');
      }

      // VAL-011-02: Independent causal barriers for session revocation (401), MFA loss (403), and permission revocation (403)
      const makeBarrierService = (barrier: () => Promise<void>) =>
        new DniLookupService({
          prisma: lab.db.prisma,
          env: lab.env1,
          auditRepository: auditRepo,
          abuseProtection: abuse,
          quotaRepository: new DniQuotaRepository(lab.db.prisma),
          attestationRepository: new DniAttestationRepository(lab.db.prisma),
          provenanceService: new DniProvenanceService(LAB_PROVENANCE_KEY),
          adapterClient: new DniAdapterClient({
            baseUrl: lab.fastApiUrl,
            internalSecret: LAB_INTERNAL_SECRET,
            timeoutMs: 3500,
            maxConcurrency: 8,
          }),
          onBeforePhase3Reauth: barrier,
        });

      // (a) Session revoked during FastAPI I/O -> 401 UNAUTHORIZED
      await expect(
        makeBarrierService(async () => {
          await lab.db.prisma.session.update({
            where: { id: actor.sessionId },
            data: { status: SessionStatus.REVOKED, revokedAt: new Date() },
          });
        }).lookup(
          { session: sessionCtx, ipAddress: '127.0.0.1' },
          makeLookupBody('91000001'),
          randomUUID(),
        ),
      ).rejects.toMatchObject({ statusCode: 401, code: 'UNAUTHENTICATED' });

      // Restore session -> (a2) AUD-011-02: session.authLevel downgraded to MFA_PENDING while mfaStatus stays ENABLED -> 401
      await lab.db.prisma.session.update({
        where: { id: actor.sessionId },
        data: { status: SessionStatus.ACTIVE, revokedAt: null },
      });
      await expect(
        makeBarrierService(async () => {
          await lab.db.prisma.session.update({
            where: { id: actor.sessionId },
            data: { authLevel: AuthLevel.MFA_PENDING },
          });
        }).lookup(
          { session: sessionCtx, ipAddress: '127.0.0.1' },
          makeLookupBody('91000001'),
          randomUUID(),
        ),
      ).rejects.toMatchObject({ statusCode: 401 });

      // Restore authLevel -> (b) MFA lost during FastAPI I/O -> 401 MFA_REQUIRED
      await lab.db.prisma.session.update({
        where: { id: actor.sessionId },
        data: { authLevel: AuthLevel.MFA_VERIFIED },
      });
      await expect(
        makeBarrierService(async () => {
          await lab.db.prisma.digitalAccount.update({
            where: { id: actor.accountId },
            data: { mfaStatus: MfaStatus.REQUIRED_UNCONFIGURED },
          });
        }).lookup(
          { session: sessionCtx, ipAddress: '127.0.0.1' },
          makeLookupBody('91000001'),
          randomUUID(),
        ),
      ).rejects.toMatchObject({ statusCode: 401 });

      // Restore MFA -> (c) Permission hospital_record:dni_adapter_lookup revoked during FastAPI I/O -> 403
      await lab.db.prisma.digitalAccount.update({
        where: { id: actor.accountId },
        data: { mfaStatus: MfaStatus.ENABLED },
      });
      const admRole = await lab.db.prisma.role.findUniqueOrThrow({
        where: { code: RoleCode.ADMISION_HRA },
      });
      const dniPerm = await lab.db.prisma.permission.findUniqueOrThrow({
        where: { resource_action: { resource: 'hospital_record', action: 'dni_adapter_lookup' } },
      });
      await expect(
        makeBarrierService(async () => {
          await lab.db.prisma.rolePermission.delete({
            where: { roleId_permissionId: { roleId: admRole.id, permissionId: dniPerm.id } },
          });
        }).lookup(
          { session: sessionCtx, ipAddress: '127.0.0.1' },
          makeLookupBody('91000001'),
          randomUUID(),
        ),
      ).rejects.toMatchObject({ statusCode: 403 });

      // Restore permission for AUD-011-03 lifecycle tests
      await lab.db.prisma.rolePermission.create({
        data: { roleId: admRole.id, permissionId: dniPerm.id },
      });

      // AUD-011-03 (1): NOT_FOUND invalidated while PENDING must be rejected 403, NOT return 200 NOT_FOUND
      const nfAttId = newSyntheticAttestationId();
      await expect(
        makeBarrierService(async () => {
          await lab.db.prisma.dniLookupAttestation.update({
            where: { attestationId: nfAttId },
            data: { status: 'INVALIDATED', invalidatedAt: new Date() },
          });
        }).lookup(
          { session: sessionCtx, ipAddress: '127.0.0.1' },
          {
            syntheticDni: '91999901',
            purposeCode: 'ADMISSION_NEW_RECORD',
            consentAttestation: {
              attested: true,
              attestationId: nfAttId,
              basisType: 'SYNTHETIC_EXPLICIT_CONSENT',
              targetScope: 'SINGLE_DNI_LOOKUP',
            },
          },
          randomUUID(),
        ),
      ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });

      // AUD-011-03 (2): Audit failure rolls back PENDING->ACTIVE atomically (attestation is NOT left ACTIVE!)
      const auditRollbackAttId = newSyntheticAttestationId();
      await expect(
        serviceWithFailingAudit.lookup(
          { session: sessionCtx, ipAddress: '127.0.0.1' },
          {
            syntheticDni: '91000001',
            purposeCode: 'ADMISSION_NEW_RECORD',
            consentAttestation: {
              attested: true,
              attestationId: auditRollbackAttId,
              basisType: 'SYNTHETIC_EXPLICIT_CONSENT',
              targetScope: 'SINGLE_DNI_LOOKUP',
            },
          },
          randomUUID(),
        ),
      ).rejects.toMatchObject({ statusCode: 503, code: 'DNI_AUDIT_UNAVAILABLE' });
      const attAfterAuditFail = await lab.db.prisma.dniLookupAttestation.findUniqueOrThrow({
        where: { attestationId: auditRollbackAttId },
      });
      expect(attAfterAuditFail.status).toBe('PENDING');
      expect(attAfterAuditFail.receiptJti).toBeNull();

      // AUD-011-03 (3): Session logout invalidates open ACTIVE attestation in server
      const freshActor = await lab.createActor({
        localName: 'adm-logout-inv',
        role: RoleCode.ADMISION_HRA,
        scopes: ['dni_adapter_lookup'],
      });
      const logoutAttId = newSyntheticAttestationId();
      const okLookup = await postLookup(
        freshActor,
        {
          syntheticDni: '91000001',
          purposeCode: 'ADMISSION_NEW_RECORD',
          consentAttestation: {
            attested: true,
            attestationId: logoutAttId,
            basisType: 'SYNTHETIC_EXPLICIT_CONSENT',
            targetScope: 'SINGLE_DNI_LOOKUP',
          },
        },
        lab.api1Url,
      );
      expect(okLookup.status).toBe(200);
      const logoutRes = await fetch(`${lab.api1Url}/api/v1/auth/logout`, {
        method: 'POST',
        headers: {
          Origin: LAB_ORIGIN,
          Cookie: freshActor.cookieHeader,
          'X-CSRF-Token': freshActor.csrfToken,
        },
      });
      expect(logoutRes.status).toBe(204);
      const attAfterLogout = await lab.db.prisma.dniLookupAttestation.findUniqueOrThrow({
        where: { attestationId: logoutAttId },
      });
      expect(attAfterLogout.status).toBe('INVALIDATED');
    } finally {
      await lab.stop();
    }
  }, 45_000);

  it('VAL-011-03: rejects a previously signed captured request after a real FastAPI process restart (65s quarantine -> 503, then >30s window -> 401)', async () => {
    const rawBody = JSON.stringify({ dni: '91000001' });
    const ts = String(Math.floor(Date.now() / 1000));
    const nonce = randomUUID();
    const correlationId = randomUUID();
    const bodyHash = createHash('sha256').update(rawBody, 'utf8').digest('hex');
    const canonical = [
      'HRA_DNI_INTERNAL_V1',
      'POST',
      '/internal/v1/dni/lookup',
      ts,
      nonce,
      correlationId,
      bodyHash,
    ].join('\n');
    const signature = createHmac('sha256', LAB_INTERNAL_SECRET)
      .update(canonical, 'utf8')
      .digest('hex');
    const capturedHeaders = {
      'Content-Type': 'application/json',
      'X-Hra-Internal-Ts': ts,
      'X-Hra-Internal-Nonce': nonce,
      'X-Correlation-Id': correlationId,
      'X-Hra-Internal-Signature': signature,
    };

    // Process 1 (quarantine elapsed): accepts the signed request once
    const lab1 = await Spec011DniLab.start({ label: 'val03p1', initialQuarantineElapsed: true });
    try {
      const okRes = await fetch(`${lab1.fastApiUrl}/internal/v1/dni/lookup`, {
        method: 'POST',
        headers: capturedHeaders,
        body: rawBody,
      });
      expect(okRes.status).toBe(200);
    } finally {
      await lab1.stop();
    }

    // Process 2 (fresh real FastAPI process restart at t=0, real 65s quarantine active):
    // Replaying the EXACT previously captured signed request MUST be rejected 503 INTERNAL_STARTUP_QUARANTINE
    const lab2 = await Spec011DniLab.start({ label: 'val03p2', initialQuarantineElapsed: false });
    try {
      const replayDuringQuarantine = await fetch(`${lab2.fastApiUrl}/internal/v1/dni/lookup`, {
        method: 'POST',
        headers: capturedHeaders,
        body: rawBody,
      });
      expect(replayDuringQuarantine.status).toBe(503);
      expect(Number(replayDuringQuarantine.headers.get('retry-after'))).toBeGreaterThanOrEqual(60);
      expect(((await replayDuringQuarantine.json()) as { code: string }).code).toBe(
        'INTERNAL_STARTUP_QUARANTINE',
      );

      // Even after 65s monotonic + wall time elapse on Process 2, the captured request's ts is >30s stale -> 401
      await fetch(`${lab2.fastApiUrl}/__harness/clock`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ advance_seconds: 70 }),
      });
      const replayAfterQuarantine = await fetch(`${lab2.fastApiUrl}/internal/v1/dni/lookup`, {
        method: 'POST',
        headers: capturedHeaders,
        body: rawBody,
      });
      expect(replayAfterQuarantine.status).toBe(401);
      expect(((await replayAfterQuarantine.json()) as { code: string }).code).toBe(
        'INTERNAL_TIMESTAMP_OUT_OF_WINDOW',
      );
    } finally {
      await lab2.stop();
    }
  }, 45_000);
});
