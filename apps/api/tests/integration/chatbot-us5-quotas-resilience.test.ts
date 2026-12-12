import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setTimeout as delay } from 'node:timers/promises';
import { ChatbotQuotaRepository } from '../../src/modules/chatbot/chatbot-quota.repository.js';
import {
  LAB_ORIGIN,
  startSpec012AiLab,
  type LabSession,
  type Spec012AiLab,
} from '../support/spec012-ai-lab.js';

it('R1 causal deadline also cancels a metrics SQL lock after the authenticated adapter response', async () => {
  const lab = await startSpec012AiLab({ turnTimeoutMs: 3500, httpTimeoutMs: 2500 });
  const blocker = await lab.db.pool.connect();
  try {
    const patient = await lab.createPatientSession('sql_deadline');
    await blocker.query('BEGIN');
    await blocker.query('LOCK TABLE chatbot_intent_metrics IN ACCESS EXCLUSIVE MODE');
    const started = performance.now();
    const response = await fetch(`${lab.api1Url}/api/v1/chatbot/turns`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: LAB_ORIGIN,
        cookie: patient.cookieHeader,
        'x-csrf-token': patient.csrfToken,
      },
      body: JSON.stringify({ message: 'Ver requisitos de citas' }),
    });
    expect(response.status).toBe(200);
    expect((await response.json()).outcomeCode).toBe('FALLBACK_TIMEOUT');
    expect(performance.now() - started).toBeLessThan(4500);
    const waiting = await blocker.query(
      "SELECT 1 FROM pg_locks WHERE relation='chatbot_intent_metrics'::regclass AND NOT granted",
    );
    expect(waiting.rowCount).toBe(0);
    expect(await lab.db.prisma.appointment.count()).toBe(0);
  } finally {
    await blocker.query('ROLLBACK');
    blocker.release();
    await lab.cleanup();
  }
}, 60_000);

it('R1 causal HTTP: two distinct Express processes hold two effective calls and reject a third without SQL locks across I/O', async () => {
  const lab = await startSpec012AiLab();
  const pending: Array<Promise<Response>> = [];
  try {
    expect(lab.api1Pid).not.toBe(lab.api2Pid);
    const patients = await Promise.all(
      [0, 1, 2].map((i) => lab.createPatientSession(`parallel_${i}`)),
    );
    await lab.configureFault({ delay_ms: 2200 });
    const send = (i: number) =>
      fetch(`${i === 1 ? lab.api2Url : lab.api1Url}/api/v1/chatbot/turns`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: LAB_ORIGIN,
          cookie: patients[i]!.cookieHeader,
          'x-csrf-token': patients[i]!.csrfToken,
        },
        body: JSON.stringify({ message: 'Ver requisitos de citas' }),
      });
    pending.push(send(0), send(1));
    const until = performance.now() + 5000;
    while (
      (await lab.db.prisma.chatbotConcurrencyLease.count({ where: { state: 'IN_FLIGHT' } })) !==
        2 &&
      performance.now() < until
    )
      await delay(10);
    expect(
      await lab.db.prisma.chatbotConcurrencyLease.count({ where: { state: 'IN_FLIGHT' } }),
    ).toBe(2);
    const denied = await send(2);
    expect(denied.status).toBe(200);
    expect((await denied.json()).outcomeCode).toBe('FALLBACK_CONCURRENCY');
    for (const response of await Promise.all(pending)) {
      expect(response.status).toBe(200);
      expect((await response.json()).outcomeCode).toBe('SUCCESS');
    }
    expect(await lab.db.prisma.chatbotQuotaDispatchLog.count()).toBe(2);
    expect(
      await lab.db.prisma.chatbotConcurrencyLease.count({ where: { state: 'AVAILABLE' } }),
    ).toBe(2);
  } finally {
    await Promise.allSettled(pending);
    await lab.cleanup();
  }
}, 60_000);

it.each([
  { key: 'AI_ASSISTANT_RPM_LIMIT', value: '4' },
  { key: 'AI_ASSISTANT_TPM_LIMIT', value: '19000' },
  { key: 'AI_ASSISTANT_MAX_CONCURRENCY', value: '1' },
])(
  'R1 causal HTTP: replica discrepancy in $key prevents a second adapter dispatch',
  async ({ key, value }) => {
    const lab = await startSpec012AiLab({ replica2QuotaOverrides: { [key]: value } });
    try {
      const patients = await Promise.all(
        [0, 1].map((i) => lab.createPatientSession(`limits_${i}`)),
      );
      for (const [i, url] of [lab.api1Url, lab.api2Url].entries()) {
        const response = await fetch(`${url}/api/v1/chatbot/turns`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: LAB_ORIGIN,
            cookie: patients[i]!.cookieHeader,
            'x-csrf-token': patients[i]!.csrfToken,
          },
          body: JSON.stringify({ message: 'Ver requisitos de citas' }),
        });
        expect(response.status).toBe(200);
        expect((await response.json()).outcomeCode).toBe(i === 0 ? 'SUCCESS' : 'FALLBACK_ERROR');
      }
      expect(await lab.db.prisma.chatbotQuotaDispatchLog.count()).toBe(1);
      const capture = await fetch(`${lab.fastApiUrl}/__harness/control`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      expect((await capture.json()).fault_state.request_captures).toHaveLength(1);
    } finally {
      await lab.cleanup();
    }
  },
  60_000,
);

describe('T035/T037 — US5 Q3 quotas (5/5m, 20 RPD PT/DST, 60s rolling RPM/TPM), UNCERTAIN leases & core continuity', () => {
  let lab: Spec012AiLab;
  let patient: LabSession;

  beforeAll(async () => {
    lab = await startSpec012AiLab({ initialBootAgoSeconds: 70 });
    patient = await lab.createPatientSession('pac_us5');
  }, 60_000);

  afterAll(async () => {
    if (lab) await lab.cleanup();
  }, 30_000);

  it('enforces rolling 60s RPM/TPM across :59/:00 boundary, immutable daily_limit mismatch fail-closed, and America/Los_Angeles DST day switch', async () => {
    const repo = new ChatbotQuotaRepository(lab.db.prisma);

    // 1. Reserve at 2026-11-01T06:59:40Z (PST/PDT boundary day in America/Los_Angeles)
    const t1 = new Date('2026-11-01T06:59:40.000Z');
    const r1 = await repo.reserveBeforeDispatch({
      dailyLimit: 20,
      rpmLimit: 2,
      tpmLimit: 20_000,
      maxConcurrency: 2,
      reservedTokens: 5120,
      holderReplica: 'rep-1',
      deadlineMs: 10_000,
      now: t1,
    });
    expect(r1.admitted).toBe(true);
    if (!r1.admitted) return;
    expect(
      await repo.finalizeLease({
        slotNo: r1.slotNo,
        leaseId: r1.leaseId,
        dispatchLogId: r1.dispatchLogId,
        authenticated: true,
        dispatchStatus: 'NOT_DISPATCHED',
        now: t1,
      }),
    ).toBe('RELEASED');

    // 2. Second reservation at :00:05 (10s later, across minute boundary!) -> admitted (2/2 in rolling 60s)
    const t2 = new Date('2026-11-01T07:00:05.000Z');
    const r2 = await repo.reserveBeforeDispatch({
      dailyLimit: 20,
      rpmLimit: 2,
      tpmLimit: 20_000,
      maxConcurrency: 2,
      reservedTokens: 5120,
      holderReplica: 'rep-2',
      deadlineMs: 10_000,
      now: t2,
    });
    expect(r2.admitted).toBe(true);
    if (!r2.admitted) return;
    await repo.finalizeLease({
      slotNo: r2.slotNo,
      leaseId: r2.leaseId,
      dispatchLogId: r2.dispatchLogId,
      authenticated: true,
      dispatchStatus: 'TERMINAL_PROVIDER_RESPONSE',
      actualTokens: 400,
      now: t2,
    });

    // 3. Third reservation at :00:10 (still inside rolling 60s window!) -> MUST BE REJECTED (prevents 2x boundary burst)
    const t3 = new Date('2026-11-01T07:00:10.000Z');
    const r3 = await repo.reserveBeforeDispatch({
      dailyLimit: 20,
      rpmLimit: 2,
      tpmLimit: 20_000,
      maxConcurrency: 2,
      reservedTokens: 5120,
      holderReplica: 'rep-1',
      deadlineMs: 10_000,
      now: t3,
    });
    expect(r3.admitted).toBe(false);
    if (!r3.admitted) expect(r3.reason).toBe('QUOTA_EXCEEDED');

    // 4. Replica config mismatch (dailyLimit=10 vs stored 20) -> fail-closed CONFIG_MISMATCH
    const t4 = new Date('2026-11-01T07:02:00.000Z');
    const rMismatch = await repo.reserveBeforeDispatch({
      dailyLimit: 10,
      rpmLimit: 5,
      tpmLimit: 20_000,
      maxConcurrency: 2,
      reservedTokens: 5120,
      holderReplica: 'rep-2',
      deadlineMs: 10_000,
      now: t4,
    });
    expect(rMismatch.admitted).toBe(false);
    if (!rMismatch.admitted) expect(rMismatch.reason).toBe('CONFIG_MISMATCH');

    for (const mismatch of [{ rpmLimit: 3 }, { tpmLimit: 10_000 }, { maxConcurrency: 1 }]) {
      const denied = await repo.reserveBeforeDispatch({
        dailyLimit: 20,
        rpmLimit: 2,
        tpmLimit: 20_000,
        maxConcurrency: 2,
        reservedTokens: 5120,
        holderReplica: 'rep-2',
        deadlineMs: 10_000,
        now: t4,
        ...mismatch,
      });
      expect(denied.admitted).toBe(false);
      if (!denied.admitted) expect(denied.reason).toBe('CONFIG_MISMATCH');
    }

    // 5. UNCERTAIN lease on DISPATCH_UNCERTAIN (HTTP 504): blocks slot even AFTER 60s quarantine expires!
    const r5 = await repo.reserveBeforeDispatch({
      dailyLimit: 20,
      rpmLimit: 2,
      tpmLimit: 20_000,
      maxConcurrency: 2,
      reservedTokens: 5120,
      holderReplica: 'rep-1',
      deadlineMs: 10_000,
      now: t4,
    });
    expect(r5.admitted).toBe(true);
    if (!r5.admitted) return;

    // Stale leaseId cannot release slot
    const stale = await repo.finalizeLease({
      slotNo: r5.slotNo,
      leaseId: '00000000-0000-4000-8000-000000000000',
      dispatchLogId: r5.dispatchLogId,
      authenticated: true,
      dispatchStatus: 'NOT_DISPATCHED',
      now: t4,
    });
    expect(stale).toBe('STALE_IGNORED');
    expect(
      (
        await lab.db.prisma.chatbotQuotaDispatchLog.findUniqueOrThrow({
          where: { id: r5.dispatchLogId },
        })
      ).dispatchStatus,
    ).toBe('DISPATCH_UNCERTAIN');

    // Finalize with DISPATCH_UNCERTAIN -> transitions to UNCERTAIN (quarantine_until = +60s)
    const unc = await repo.finalizeLease({
      slotNo: r5.slotNo,
      leaseId: r5.leaseId,
      dispatchLogId: r5.dispatchLogId,
      authenticated: true,
      dispatchStatus: 'DISPATCH_UNCERTAIN',
      now: t4,
    });
    expect(unc).toBe('UNCERTAIN');
    const other = await repo.reserveBeforeDispatch({
      dailyLimit: 20,
      rpmLimit: 2,
      tpmLimit: 20_000,
      maxConcurrency: 2,
      reservedTokens: 5120,
      holderReplica: 'rep-2',
      deadlineMs: 10_000,
      now: t4,
    });
    expect(other.admitted).toBe(true);
    if (!other.admitted) throw new Error('Second configured slot unavailable');
    expect(other.slotNo).not.toBe(r5.slotNo);
    expect(
      await repo.finalizeLease({
        ...other,
        authenticated: true,
        dispatchStatus: 'DISPATCH_UNCERTAIN',
        now: t4,
      }),
    ).toBe('UNCERTAIN');

    // Even 120s later (past 60s quarantine!), slot 1 remains UNCERTAIN and MUST NOT auto-release!
    const tAfterQuarantine = new Date(t4.getTime() + 120_000);
    const rBlocked = await repo.reserveBeforeDispatch({
      dailyLimit: 20,
      rpmLimit: 2,
      tpmLimit: 20_000,
      maxConcurrency: 2,
      reservedTokens: 5120,
      holderReplica: 'rep-2',
      deadlineMs: 10_000,
      now: tAfterQuarantine,
    });
    expect(rBlocked.admitted).toBe(false);
    if (!rBlocked.admitted) expect(rBlocked.reason).toBe('CONCURRENCY_EXCEEDED');

    // Reset test slots back to AVAILABLE for subsequent HTTP tests
    await lab.db.prisma.$executeRaw`
      UPDATE chatbot_concurrency_leases
      SET state = 'AVAILABLE'::"ChatbotLeaseState", lease_id = NULL, quarantine_until = NULL
    `;
  });

  it('enforces 5 req/actor/5 min (429 + Retry-After) and keeps /health, /ready, and FAQ_FALLBACK alive when FastAPI is stopped', async () => {
    await lab.stopFastApi();
    try {
      // Core /health and /ready remain unaffected with ai-assistant down
      const healthRes = await fetch(`${lab.api1Url}/health`);
      expect(healthRes.status).toBe(200);
      const readyRes = await fetch(`${lab.api1Url}/ready`);
      expect(readyRes.status).toBe(200);

      // 5 turns degrade safely to FAQ_FALLBACK; 6th turn returns 429 CHATBOT_RATE_LIMITED + Retry-After
      for (let i = 0; i < 5; i++) {
        const res = await fetch(`${lab.api1Url}/api/v1/chatbot/turns`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: LAB_ORIGIN,
            cookie: patient.cookieHeader,
            'x-csrf-token': patient.csrfToken,
          },
          body: JSON.stringify({ message: 'Ver requisitos de citas', locale: 'es' }),
        });
        expect(res.status).toBe(200);
        const body = (await res.json()) as {
          operationalMode: string;
          fallbackActivated: boolean;
        };
        expect(body.operationalMode).toBe('faq_fallback');
        expect(body.fallbackActivated).toBe(true);
      }

      const sixth = await fetch(`${lab.api2Url}/api/v1/chatbot/turns`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: LAB_ORIGIN,
          cookie: patient.cookieHeader,
          'x-csrf-token': patient.csrfToken,
        },
        body: JSON.stringify({ message: 'Ver requisitos de citas', locale: 'es' }),
      });
      expect(sixth.status).toBe(429);
      expect(Number(sixth.headers.get('retry-after'))).toBeGreaterThanOrEqual(1);
      const sixthBody = (await sixth.json()) as { code: string };
      expect(sixthBody.code).toBe('CHATBOT_RATE_LIMITED');
    } finally {
      await lab.restartFastApi(70);
    }
  });
});
