import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { reconcileSpec009LedgerAgainstSql } from './spec009-load-oracle.js';
import type { LedgerEvent } from '../load/spec009-ledger.js';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';
import {
  publishSpec009Offer,
  seedSpec009Actors,
  spec009Exchange,
  startSpec009TwoApis,
} from '../support/spec009-two-api-fixture.js';

describe('T076/T078/T079 independent SQL reconciliation oracle (A2/I4)', () => {
  it('reconciles durable receipts, appointments, occupancies, events, referrals, notifications and audit independently of app evaluators and appends RECONCILE without erasing T/S', async () => {
    await withSpec009GenerationDatabase(
      async (f) => {
        let actors!: Awaited<ReturnType<typeof seedSpec009Actors>>;
        const apis = await startSpec009TwoApis(f, {
          cacheMode: 'shared',
          prepare: async () => {
            actors = await seedSpec009Actors(f, 2);
          },
        });
        try {
          const offer = await publishSpec009Offer(f, apis, actors);
          const slotId = offer.slots[0]!.id;
          const booked = await spec009Exchange(
            apis.instances[0]!,
            actors.patient.cookie,
            '/appointments',
            'POST',
            { targetSlotId: slotId, modality: 'SIS', confirmed: true },
          );
          expect(booked.status).toBe(201);
          const appointmentId = booked.body.appointmentId as string;

          // Fetch receipt key_digest via raw SQL (test setup)
          const receiptRow = (
            await f.client.query<{ key_digest: string }>(
              `SELECT key_digest FROM appointment_receipts
               WHERE result_projection->>'appointmentId' = $1 LIMIT 1`,
              [appointmentId],
            )
          ).rows[0]!;

          // Ledger contains:
          // (1) confirmed booking reported as TIMEOUT (observed T) -> oracle marks CONFIRMED, preserves T!
          // (2) phantom SUCCESS booking claiming a non-existent receipt -> oracle detects INTEGRITY_VIOLATION!
          const events: LedgerEvent[] = [
            {
              type: 'EMIT',
              attemptId: { runId: f.runId, actorOpaque: 'patient-1', ordinal: 1 },
              operationId: 'confirmOwnAppointment',
              category: 'M',
              instanceId: apis.instances[0]!.instanceId,
              emittedAtUtc: '2026-12-04T12:00:05.000Z',
              legitimacy: { legitimate: true, source: 'LEGITIMATE' },
              correlationId: randomUUID(),
            },
            {
              type: 'FIN',
              attemptId: { runId: f.runId, actorOpaque: 'patient-1', ordinal: 1 },
              finishedAtUtc: '2026-12-04T12:00:10.000Z',
              elapsedObservedMs: 5000,
              operationalOutcome: 'TIMEOUT',
              httpOutcome: { status: null, complete: false },
              acceptanceClass: 'T',
              receiptRef: receiptRow.key_digest,
            },
            {
              type: 'EMIT',
              attemptId: { runId: f.runId, actorOpaque: 'patient-2', ordinal: 1 },
              operationId: 'confirmOwnAppointment',
              category: 'M',
              instanceId: apis.instances[1]!.instanceId,
              emittedAtUtc: '2026-12-04T12:00:06.000Z',
              legitimacy: { legitimate: true, source: 'LEGITIMATE' },
              correlationId: randomUUID(),
            },
            {
              type: 'FIN',
              attemptId: { runId: f.runId, actorOpaque: 'patient-2', ordinal: 1 },
              finishedAtUtc: '2026-12-04T12:00:06.100Z',
              elapsedObservedMs: 100,
              operationalOutcome: 'SUCCESS',
              httpOutcome: { status: 201, complete: true },
              acceptanceClass: 'SUCCESS',
              receiptRef: randomUUID(), // non-existent!
            },
          ];

          const report = await reconcileSpec009LedgerAgainstSql(f.connection, f.runId, events);
          expect(report.integrity.appointments).toBe(1);
          expect(report.integrity.occupancies).toBe(1);
          expect(report.integrity.receipts).toBe(1);
          expect(report.integrity.duplicateOccupancies).toBe(0);
          expect(report.integrity.duplicateReceipts).toBe(0);
          expect(report.integrity.events).toBeGreaterThanOrEqual(1);
          expect(report.integrity.auditLogs).toBeGreaterThanOrEqual(1);

          // Append-only RECONCILE events emitted
          const rec1 = report.reconcileEvents.find((e) => e.attemptId.actorOpaque === 'patient-1')!;
          const rec2 = report.reconcileEvents.find((e) => e.attemptId.actorOpaque === 'patient-2')!;
          expect(rec1.durableOutcome).toBe('CONFIRMED');
          expect(rec2.durableOutcome).toBe('INTEGRITY_VIOLATION');
          expect(report.integrityOutcome).toBe('VIOLATION');
          // Original T preserved in merged view
          const merged1 = report.mergedAttempts.find((a) => a.actorOpaque === 'patient-1')!;
          expect(merged1.acceptanceClass).toBe('T');
          expect(merged1.durableOutcome).toBe('CONFIRMED');
        } finally {
          await apis.close();
        }
      },
      { redis: true, twoApis: true },
    );
  }, 120_000);
});
