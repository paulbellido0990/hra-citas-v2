import { expect, it } from 'vitest';
import {
  inspectReferralScheduling,
  loadReportSchedulingFacts,
} from '../../src/modules/referrals/referral-scheduling.service.js';
import { createReportTransaction } from '../../src/modules/reports/report-transaction.js';
import { createReferredBookingFixture } from './referrals-scheduling-fixture.js';

it('matches the SPEC-005 inspector for canonical committed and empty histories', async () => {
  const f = await createReferredBookingFixture();
  try {
    const booked = await f.book('REPORT-EQUIV-BOOKED');
    const empty = await f.accepted('REPORT-EQUIV-EMPTY', f.other.account.id);
    const ids = [booked.id, empty.id];
    const existing = await f.db.prisma.$transaction((tx) =>
      Promise.all(ids.map((id) => inspectReferralScheduling(tx, id))),
    );
    const report = await createReportTransaction(f.db.pool).run(
      'report-equivalence',
      new AbortController().signal,
      (sql) => loadReportSchedulingFacts(sql, ids, 50_000),
    );
    for (const [i, id] of ids.entries()) {
      const one = report.histories.get(id)!;
      expect(one.inconsistent).toBe(existing[i]!.inconsistent);
      expect([...one.projections.values()]).toEqual([...existing[i]!.projections.values()]);
      expect(one.appointments.map(({ id, state }) => ({ id, state }))).toEqual(
        existing[i]!.appointments.map(({ id, state }) => ({ id, state })),
      );
    }
    expect(report.histories.get(booked.id)!.projections.size).toBe(1);
    expect(report.histories.get(empty.id)!.projections.size).toBe(0);
    await expect(
      createReportTransaction(f.db.pool).run('report-limit', new AbortController().signal, (sql) =>
        loadReportSchedulingFacts(sql, ids, 1),
      ),
    ).rejects.toMatchObject({
      statusCode: 422,
      code: 'REPORT_LIMIT_EXCEEDED',
    });
  } finally {
    await f.dispose();
  }
}, 60_000);
