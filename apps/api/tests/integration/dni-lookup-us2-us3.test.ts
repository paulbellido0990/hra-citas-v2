import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { AuditAction, RoleCode } from '../../src/generated/prisma/client.js';
import { AuditRepository } from '../../src/modules/audit/audit.repository.js';
import { DniAdapterClient } from '../../src/modules/hospital-records/dni-adapter.client.js';
import { DniAttestationRepository } from '../../src/modules/hospital-records/dni-attestation.repository.js';
import { DniLookupService } from '../../src/modules/hospital-records/dni-lookup.service.js';
import { DniProvenanceService } from '../../src/modules/hospital-records/dni-provenance.service.js';
import { DniQuotaRepository } from '../../src/modules/hospital-records/dni-quota.repository.js';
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
      const actor1 = await lab.createActor({
        localName: 'adm-q1',
        role: RoleCode.ADMISION_HRA,
        scopes: ['dni_adapter_lookup'],
      });
      const actor2 = await lab.createActor({
        localName: 'adm-q2',
        role: RoleCode.ADMISION_HRA,
        scopes: ['dni_adapter_lookup'],
      });

      // Fire 6 concurrent requests across api1 and api2 (mix of MATCHED, NOT_FOUND, and 503 error)
      const responses = await Promise.all([
        postLookup(actor1, makeLookupBody('91000001'), lab.api1Url),
        postLookup(actor2, makeLookupBody('91999901'), lab.api2Url),
        postLookup(actor1, makeLookupBody('91999951'), lab.api1Url),
        postLookup(actor2, makeLookupBody('91000002'), lab.api2Url),
        postLookup(actor1, makeLookupBody('91000003'), lab.api1Url),
        postLookup(actor2, makeLookupBody('91000004'), lab.api2Url),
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

      // Sample pg_stat_activity while 91999954 (450ms delay) is actively in FastAPI I/O
      await delay(150);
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
      ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });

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
    } finally {
      await lab.stop();
    }
  }, 45_000);
});
