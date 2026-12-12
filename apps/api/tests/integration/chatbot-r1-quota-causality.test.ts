import { setTimeout as delay } from 'node:timers/promises';
import { expect, it } from 'vitest';
import {
  LAB_ORIGIN,
  startSpec012AiLab,
  type LabSession,
  type Spec012AiLab,
} from '../support/spec012-ai-lab.js';

async function send(lab: Spec012AiLab, replica: 1 | 2, label: string, existing?: LabSession) {
  const patient = existing ?? (await lab.createPatientSession(label));
  return fetch(`${replica === 1 ? lab.api1Url : lab.api2Url}/api/v1/chatbot/turns`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: LAB_ORIGIN,
      cookie: patient.cookieHeader,
      'x-csrf-token': patient.csrfToken,
    },
    body: JSON.stringify({ message: 'Ver requisitos de citas' }),
  });
}
async function captures(lab: Spec012AiLab): Promise<unknown[]> {
  const response = await fetch(`${lab.fastApiUrl}/__harness/control`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  return (await response.json()).fault_state.request_captures ?? [];
}
async function until(work: () => Promise<boolean>) {
  const deadline = performance.now() + 5000;
  while (performance.now() < deadline) {
    if (await work()) return;
    await delay(10);
  }
  throw new Error('Causal barrier was not reached');
}

it('R1 real two-process RPD denominator: 20 admitted turns, actual rolling-window wait, and the 21st denied without dispatch', async () => {
  const lab = await startSpec012AiLab({ rpmLimit: 15, tpmLimit: 100000 });
  try {
    // Fixed PT day with real monotonic progression avoids a midnight-dependent fixture.
    await lab.setQuotaTime('2027-06-10T20:00:00.000Z', true);
    for (let index = 0; index < 21; index++) {
      if (index === 15) await delay(73_000); // Real elapsed time, including the conservative permit.
      const response = await send(lab, index % 2 ? 2 : 1, `rpd_${index}`);
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.outcomeCode, `RPD index=${index}: ${body.message}`).toBe(
        index < 20 ? 'SUCCESS' : 'FALLBACK_QUOTA',
      );
    }
    expect(await captures(lab)).toHaveLength(20);
    const rows = await lab.db.prisma.chatbotQuotaDaily.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.usedCount).toBe(20);
    expect(await lab.db.prisma.chatbotQuotaDispatchLog.count()).toBe(20);
  } finally {
    await lab.cleanup();
  }
}, 180_000);

it('R1 actual HTTP admission respects PT midnight and DST with independently injected quota clocks', async () => {
  const lab = await startSpec012AiLab();
  try {
    await lab.setQuotaTime('2026-11-01T06:59:55.000Z');
    expect((await (await send(lab, 1, 'midnight_blocked')).json()).outcomeCode).toBe(
      'FALLBACK_QUOTA',
    );
    expect(await captures(lab)).toHaveLength(0);
    for (const [index, instant] of [
      '2026-11-01T07:00:15.000Z',
      '2026-11-01T08:59:59.000Z',
      '2026-11-01T09:00:01.000Z',
    ].entries()) {
      await lab.setQuotaTime(instant);
      expect((await (await send(lab, index % 2 ? 2 : 1, `dst_${index}`)).json()).outcomeCode).toBe(
        'SUCCESS',
      );
    }
    const rows = await lab.db.prisma.chatbotQuotaDaily.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.quotaDatePt.toISOString().slice(0, 10)).toBe('2026-11-01');
    expect(rows[0]!.usedCount).toBe(3);
    expect(await captures(lab)).toHaveLength(3);
  } finally {
    await lab.cleanup();
  }
}, 60_000);

it('R1 delayed real reservation samples time after the SQL lock and holds no transaction during adapter I/O', async () => {
  const lab = await startSpec012AiLab();
  const blocker = await lab.db.pool.connect();
  let pending: Promise<Response> | undefined;
  try {
    await lab.setQuotaTime('2026-11-01T12:00:00.000Z');
    await lab.configureFault({ delay_ms: 1800 });
    await blocker.query('BEGIN');
    await blocker.query('SELECT pg_advisory_xact_lock(901201)');
    pending = send(lab, 1, 'delayed_reservation');
    await until(async () =>
      Boolean(
        (
          await blocker.query(
            "SELECT 1 FROM pg_locks WHERE database=(SELECT oid FROM pg_database WHERE datname=current_database()) AND locktype='advisory' AND classid=0 AND objid=901201 AND NOT granted",
          )
        ).rowCount,
      ),
    );
    await lab.setQuotaTime('2026-11-01T12:00:20.000Z');
    await blocker.query('COMMIT');
    await until(async () => (await captures(lab)).length === 1);
    const rows = await lab.db.prisma.chatbotQuotaDispatchLog.findMany();
    expect(rows).toHaveLength(1);
    expect(rows[0]!.reservedAt.toISOString()).toBe('2026-11-01T12:00:20.000Z');
    expect(rows[0]!.dispatchedAt).toBeNull();
    expect(rows[0]!.authorizedUntil!.getTime() - rows[0]!.reservedAt.getTime()).toBe(12000);
    const open = await blocker.query(
      "SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND application_name=$1 AND state='idle in transaction'",
      [`spec012-express-${new URL(lab.api1Url).port}`],
    );
    expect(open.rowCount).toBe(0);
    expect((await (await pending).json()).outcomeCode).toBe('SUCCESS');
  } finally {
    await blocker.query('ROLLBACK');
    blocker.release();
    await pending?.catch(() => undefined);
    await lab.cleanup();
  }
}, 60_000);

it('R1 durable quota commit with lost acknowledgment causes no adapter dispatch, no retry and no refund across midnight', async () => {
  const lab = await startSpec012AiLab();
  try {
    await lab.setQuotaTime('2026-11-01T06:00:00.000Z');
    await lab.loseNextQuotaCommitAck(1);
    expect((await (await send(lab, 1, 'commit_uncertain')).json()).outcomeCode).toBe(
      'FALLBACK_ERROR',
    );
    expect(await captures(lab)).toHaveLength(0);
    const original = await lab.db.prisma.chatbotQuotaDispatchLog.findFirstOrThrow();
    expect(original.dispatchStatus).toBe('DISPATCH_UNCERTAIN');
    await lab.setQuotaTime('2026-11-01T07:00:20.000Z');
    expect((await (await send(lab, 2, 'next_day')).json()).outcomeCode).toBe('SUCCESS');
    const oldDay = await lab.db.prisma.chatbotQuotaDaily.findUniqueOrThrow({
      where: { quotaDatePt: new Date('2026-10-31T00:00:00.000Z') },
    });
    expect(oldDay.usedCount).toBe(1);
    expect(oldDay.uncertainCount).toBe(1);
    expect(
      await lab.db.prisma.chatbotConcurrencyLease.count({
        where: { leaseId: original.leaseId, state: 'UNCERTAIN' },
      }),
    ).toBe(1);
    await lab.setQuotaTime('2026-11-02T12:00:00.000Z');
    expect((await (await send(lab, 2, 'another_day')).json()).outcomeCode).toBe('SUCCESS');
    expect(
      await lab.db.prisma.chatbotConcurrencyLease.count({
        where: { leaseId: original.leaseId, state: 'UNCERTAIN' },
      }),
    ).toBe(1);
    expect(await captures(lab)).toHaveLength(2);
  } finally {
    await lab.cleanup();
  }
}, 60_000);

it.each(['express', 'fastapi'] as const)(
  'R1 real %s process crash preserves uncertainty and the original charge',
  async (target) => {
    const lab = await startSpec012AiLab();
    let pending: Promise<Response | undefined> | undefined;
    try {
      await lab.setQuotaTime('2026-11-01T12:00:00.000Z');
      await lab.configureFault({ delay_ms: 1800 });
      pending = send(lab, 1, `crash_${target}`).catch(() => undefined);
      await until(async () => (await captures(lab)).length === 1);
      const original = await lab.db.prisma.chatbotQuotaDispatchLog.findFirstOrThrow();
      const survivor = await lab.createPatientSession('survivor');
      if (target === 'express') await lab.crashApi(1);
      else await lab.crashFastApi();
      const response = await pending;
      if (response) expect((await response.json()).outcomeCode).toBe('FALLBACK_TIMEOUT');
      await lab.setQuotaTime('2026-11-01T12:02:00.000Z');
      await send(lab, 2, `after_crash_${target}`, survivor);
      expect(
        await lab.db.prisma.chatbotConcurrencyLease.count({
          where: { leaseId: original.leaseId, state: 'UNCERTAIN' },
        }),
      ).toBe(1);
      expect((await lab.db.prisma.chatbotQuotaDaily.findFirstOrThrow()).usedCount).toBe(2);
    } finally {
      await pending?.catch(() => undefined);
      await lab.cleanup();
    }
  },
  60_000,
);

it('R1 a real duplicate/replay rejection cannot release the original invocation while it is still running', async () => {
  const lab = await startSpec012AiLab();
  try {
    await lab.configureFault({ delay_ms: 1800 });
    await lab.duplicateNextInternalTurn(1);
    expect((await (await send(lab, 1, 'transport_replay')).json()).outcomeCode).toBe(
      'FALLBACK_ERROR',
    );
    expect(await captures(lab)).toHaveLength(1);
    expect(
      await lab.db.prisma.chatbotConcurrencyLease.count({ where: { state: 'UNCERTAIN' } }),
    ).toBe(1);
    await delay(2000);
    expect(
      await lab.db.prisma.chatbotConcurrencyLease.count({ where: { state: 'UNCERTAIN' } }),
    ).toBe(1);
    expect(await lab.db.prisma.chatbotQuotaDispatchLog.count()).toBe(1);
  } finally {
    await lab.cleanup();
  }
}, 60_000);

it('R1 an actual HTTP timeout and later adapter completion do not release uncertainty after quarantine', async () => {
  const lab = await startSpec012AiLab({ httpTimeoutMs: 2500, turnTimeoutMs: 3500 });
  try {
    await lab.setQuotaTime('2026-11-01T12:00:00.000Z');
    await lab.configureFault({ delay_ms: 4000 });
    expect((await (await send(lab, 1, 'late_timeout')).json()).outcomeCode).toBe(
      'FALLBACK_TIMEOUT',
    );
    const original = await lab.db.prisma.chatbotQuotaDispatchLog.findFirstOrThrow();
    await delay(4500);
    await lab.configureFault({ delay_ms: 0 });
    await lab.setQuotaTime('2026-11-01T12:02:00.000Z');
    expect((await (await send(lab, 2, 'after_late_response')).json()).outcomeCode).toBe('SUCCESS');
    expect(
      await lab.db.prisma.chatbotConcurrencyLease.count({
        where: { leaseId: original.leaseId, state: 'UNCERTAIN' },
      }),
    ).toBe(1);
  } finally {
    await lab.cleanup();
  }
}, 60_000);
