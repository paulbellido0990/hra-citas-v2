import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { reconcileSpec009LedgerAgainstSql } from './spec009-load-oracle.js';
import type { LedgerEvent } from '../load/spec009-ledger.js';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';
import {
  prepareSpec009Write,
  publishSpec009Offer,
  seedSpec009Actors,
  spec009Exchange,
  startSpec009TwoApis,
} from '../support/spec009-two-api-fixture.js';

const execFileAsync = promisify(execFile);
const repoRoot = resolve(import.meta.dirname, '../../../..');
const harnessScript = resolve(repoRoot, 'scripts/performance/spec009.ps1');

function pwshBinary() {
  if (process.platform === 'win32') return 'powershell.exe';
  return existsSync('/home/usuario/.local/pwsh/pwsh') ? '/home/usuario/.local/pwsh/pwsh' : 'pwsh';
}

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
          expect(report.integrity.duplicatePatientSpecialtyDay).toBe(0);
          expect(report.integrity.duplicateReferralActiveAppointments).toBe(0);
          expect(report.integrity.duplicateNotifications).toBe(0);
          expect(report.integrity.confirmedWithoutOccupancy).toBe(0);
          expect(report.integrity.confirmedWithoutAssignment).toBe(0);
          expect(report.integrity.confirmedWithoutEvent).toBe(0);
          expect(report.integrity.crossActorReceiptLeakage).toBe(0);
          expect(report.integrity.missingAuditForConfirmedReceipts).toBe(0);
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

          // Real HTTP report + CSV export reconciliation (positive + negative tamper/leak cases)
          const reportRes = await spec009Exchange(
            apis.instances[0]!,
            actors.admission.cookie,
            `/admin/reports/appointments?from=${offer.day}&to=${offer.day}`,
          );
          expect(reportRes.status).toBe(200);
          const seal = String(reportRes.body.exportSeal ?? '');
          expect(seal.length).toBeGreaterThan(10);
          const writeHeaders = await prepareSpec009Write(
            apis.instances[1]!,
            actors.admission.cookie,
          );
          const csvReply = await fetch(
            `${apis.instances[1]!.url}/api/v1/admin/reports/appointments/export`,
            {
              method: 'POST',
              headers: {
                ...writeHeaders,
                'x-correlation-id': randomUUID(),
              },
              body: JSON.stringify({ seal }),
              signal: AbortSignal.timeout(8000),
            },
          );
          expect(csvReply.status).toBe(200);
          const csvRawBytes = Buffer.from(await csvReply.arrayBuffer());
          const csvBody = csvRawBytes.toString('utf8');
          const csvDigest = csvReply.headers.get('content-digest') ?? '';
          expect(csvBody).toContain('total_visible');
          expect(csvDigest).toMatch(/^sha-256=:/);

          const cleanEvents = events.slice(0, 2); // only patient-1 (backed by real receipt)
          const cleanWithCsv = await reconcileSpec009LedgerAgainstSql(
            f.connection,
            f.runId,
            cleanEvents,
            {
              csvExports: [
                {
                  family: 'appointments',
                  csvBody: csvRawBytes,
                  contentDigest: csvDigest,
                  expectedVisibleTotal: 1,
                  forbiddenTokens: [actors.patient.email, '98000000'],
                },
              ],
            },
          );
          expect(cleanWithCsv.integrityOutcome).toBe('RESOLVED');
          expect(cleanWithCsv.integrity.csvExportsChecked).toBe(1);
          expect(cleanWithCsv.integrity.csvDigestMismatches).toBe(0);
          expect(cleanWithCsv.integrity.csvMalformedRows).toBe(0);
          expect(cleanWithCsv.integrity.csvDuplicateRows).toBe(0);
          expect(cleanWithCsv.integrity.csvCountMismatches).toBe(0);
          expect(cleanWithCsv.integrity.csvUnauthorizedLeaks).toBe(0);

          // Negative CSV tampering: altered digest + leaked PII + wrong count + duplicate indicator row
          const csvLines = csvBody.split('\r\n');
          const dupRow = csvLines.find((l) => l.includes('"total_visible"'))!;
          const tamperedCsv =
            csvLines
              .map((l) => (l.includes('"total_visible"') ? l.replace('"1"', '"99"') : l))
              .join('\r\n') +
            dupRow.replace('"conteo"', `"${actors.patient.email}"`) +
            '\r\n';
          const tamperedReport = await reconcileSpec009LedgerAgainstSql(
            f.connection,
            f.runId,
            cleanEvents,
            {
              csvExports: [
                {
                  family: 'appointments',
                  csvBody: tamperedCsv,
                  contentDigest: csvDigest, // no longer matches!
                  expectedVisibleTotal: 1,
                  forbiddenTokens: [actors.patient.email],
                },
              ],
            },
          );
          expect(tamperedReport.integrityOutcome).toBe('VIOLATION');
          expect(tamperedReport.integrity.csvDigestMismatches).toBe(1);
          expect(tamperedReport.integrity.csvDuplicateRows).toBeGreaterThanOrEqual(1);
          expect(tamperedReport.integrity.csvCountMismatches).toBeGreaterThanOrEqual(1);
          expect(tamperedReport.integrity.csvUnauthorizedLeaks).toBeGreaterThanOrEqual(1);

          // PowerShell harness Mode Reconcile end-to-end (SQL + CSV + EMIT-only mutation without FIN)
          const runDir = mkdtempSync(join(tmpdir(), 'spec009-reconcile-ps-'));
          try {
            const secretFile = join(runDir, 'credentials.json');
            writeFileSync(secretFile, '{}', 'utf8');
            const manifestObj = {
              manifestVersion: 1,
              runId: f.runId,
              owner: 'spec009-oracle-ps-test',
              codeSha: 'a'.repeat(40),
              configurationSha: 'b'.repeat(64),
              runDirectory: runDir,
              secretFile,
              environment: { NODE_ENV: 'test', source: 'explicit', loadDotEnv: false },
              topology: { instances: 2 },
              phases: { warmupSeconds: 1, effectiveSeconds: 10, drainMs: 1000 },
              windows: {
                startUtc: '2026-12-04T12:00:00.000Z',
                cutUtc: '2026-12-04T12:05:00.000Z',
              },
              clock: { accredited: true, maxDriftMs: 1, jumped: false, regressed: false },
              closure: {
                retentionDays: 7,
                stopIndependentOfAccept: true,
                preservePendingEvidence: true,
              },
              versions: {
                node: '24.23.0',
                postgres: '16.8',
                redis: '8.12.0',
                redisClient: '6.4.0',
                k6: '2.4.0',
              },
              resources: {
                postgres: {
                  runId: f.runId,
                  owner: 'spec009-oracle-ps-test',
                  exclusive: true,
                  incarnation: randomUUID(),
                  host: '127.0.0.1',
                  port: Number(new URL(f.connection).port),
                  database: `hra_test_spec009_${f.runId.replaceAll('-', '')}`,
                  container: `spec009-${f.runId}-pg`,
                },
                redis: {
                  runId: f.runId,
                  owner: 'spec009-oracle-ps-test',
                  exclusive: true,
                  incarnation: randomUUID(),
                  host: '127.0.0.1',
                  port: 54719,
                  database: 0,
                  namespace: `hra:spec009:${f.runId}:v1`,
                  container: `spec009-${f.runId}-redis`,
                },
                apis: apis.instances.map((inst) => ({
                  runId: f.runId,
                  owner: 'spec009-oracle-ps-test',
                  exclusive: true,
                  incarnation: inst.instanceId,
                  host: inst.host,
                  port: inst.port,
                })),
              },
            };
            const manifestPath = join(runDir, 'manifest.json');
            writeFileSync(manifestPath, JSON.stringify(manifestObj), 'utf8');
            const emitOnlyEvent: LedgerEvent = {
              type: 'EMIT',
              attemptId: { runId: f.runId, actorOpaque: 'crashed-actor', ordinal: 1 },
              operationId: 'confirmOwnAppointment',
              category: 'M',
              instanceId: apis.instances[0]!.instanceId,
              emittedAtUtc: '2026-12-04T12:00:08.000Z',
              legitimacy: { legitimate: true, source: 'LEGITIMATE' },
              correlationId: randomUUID(),
              idempotencyDigest: '0'.repeat(64),
            };
            writeFileSync(
              join(runDir, 'ledger.ndjson'),
              [...cleanEvents, emitOnlyEvent].map((e) => JSON.stringify(e)).join('\n') + '\n',
              'utf8',
            );
            mkdirSync(join(runDir, 'csv-exports'), { recursive: true });
            writeFileSync(
              join(runDir, 'csv-exports', 'appointments.json'),
              JSON.stringify({
                family: 'appointments',
                csvBodyBase64: csvRawBytes.toString('base64'),
                contentDigest: csvDigest,
                expectedVisibleTotal: 1,
                forbiddenTokens: [actors.patient.email],
              }),
              'utf8',
            );

            const { stdout: psOut } = await execFileAsync(
              pwshBinary(),
              [
                '-NoProfile',
                '-File',
                harnessScript,
                '-Mode',
                'Reconcile',
                '-Manifest',
                manifestPath,
              ],
              {
                env: {
                  ...process.env,
                  NODE_ENV: 'test',
                  SPEC009_RUN_ID: f.runId,
                  SPEC009_OWNER: 'spec009-oracle-ps-test',
                  SPEC009_RECONCILE_DB_URL: f.connection,
                },
                timeout: 30_000,
              },
            );
            const psSummary = JSON.parse(psOut.trim()) as {
              integrityOutcome: string;
              appended: number;
              integrity: {
                appointments: number;
                occupancies: number;
                csvExportsChecked: number;
                csvDigestMismatches: number;
                crossActorReceiptLeakage: number;
              };
            };
            expect(psSummary.integrityOutcome).toBe('RESOLVED');
            // Reconciled BOTH patient-1 (FIN with receipt) AND crashed-actor (EMIT-only mutation)
            expect(psSummary.appended).toBe(2);
            expect(psSummary.integrity.appointments).toBe(1);
            expect(psSummary.integrity.occupancies).toBe(1);
            expect(psSummary.integrity.csvExportsChecked).toBe(1);
            expect(psSummary.integrity.csvDigestMismatches).toBe(0);
            expect(psSummary.integrity.crossActorReceiptLeakage).toBe(0);
            const ledgerLines = readFileSync(join(runDir, 'ledger.ndjson'), 'utf8')
              .trim()
              .split(/\r?\n/)
              .map((l) => JSON.parse(l) as { type: string; attemptId?: { actorOpaque?: string } });
            expect(
              ledgerLines.some(
                (l) => l.type === 'RECONCILE' && l.attemptId?.actorOpaque === 'crashed-actor',
              ),
            ).toBe(true);
          } finally {
            rmSync(runDir, { recursive: true, force: true });
          }
        } finally {
          await apis.close();
        }
      },
      { redis: true, twoApis: true },
    );
  }, 120_000);

  it('I4 Reconcile uses EMIT idempotencyDigest without FIN (crash before/after commit) and enforces UNRESOLVED/PENDING + custody under durable uncertainty', async () => {
    const { Client } = await import('pg');
    const { evaluateRunLedger } = await import('../load/spec009-ledger.js');
    await withSpec009GenerationDatabase(
      async (f) => {
        let actors!: Awaited<ReturnType<typeof seedSpec009Actors>>;
        const apis = await startSpec009TwoApis(f, {
          cacheMode: 'shared',
          prepare: async () => {
            actors = await seedSpec009Actors(f, 2);
          },
        });
        const runDir = mkdtempSync(join(tmpdir(), 'spec009-i4-reconcile-'));
        try {
          const offer = await publishSpec009Offer(f, apis, actors);
          const booked = await spec009Exchange(
            apis.instances[0]!,
            actors.patient.cookie,
            '/appointments',
            'POST',
            { targetSlotId: offer.slots[0]!.id, modality: 'SIS', confirmed: true },
          );
          expect(booked.status).toBe(201);
          const appointmentId = booked.body.appointmentId as string;
          const receiptRow = (
            await f.client.query<{ key_digest: string }>(
              `SELECT key_digest FROM appointment_receipts
               WHERE result_projection->>'appointmentId' = $1 LIMIT 1`,
              [appointmentId],
            )
          ).rows[0]!;

          // 1) Crash AFTER real SQL commit (EMIT with real idempotencyDigest, NO FIN)
          // 2) Crash BEFORE real SQL commit (EMIT with uncommitted idempotencyDigest, NO FIN)
          const beforeAfterEvents: LedgerEvent[] = [
            {
              type: 'EMIT',
              attemptId: { runId: f.runId, actorOpaque: 'crash-after-commit', ordinal: 1 },
              operationId: 'confirmOwnAppointment',
              category: 'M',
              instanceId: apis.instances[0]!.instanceId,
              emittedAtUtc: '2026-12-04T12:00:05.000Z',
              legitimacy: { legitimate: true, source: 'LEGITIMATE' },
              idempotencyDigest: receiptRow.key_digest,
            },
            {
              type: 'EMIT',
              attemptId: { runId: f.runId, actorOpaque: 'crash-before-commit', ordinal: 1 },
              operationId: 'confirmOwnAppointment',
              category: 'M',
              instanceId: apis.instances[0]!.instanceId,
              emittedAtUtc: '2026-12-04T12:00:06.000Z',
              legitimacy: { legitimate: true, source: 'LEGITIMATE' },
              idempotencyDigest: 'f'.repeat(64),
            },
          ];

          const report = await reconcileSpec009LedgerAgainstSql(
            f.connection,
            f.runId,
            beforeAfterEvents,
          );
          expect(report.integrityOutcome).toBe('RESOLVED');
          const afterAttempt = report.mergedAttempts.find(
            (a) => a.actorOpaque === 'crash-after-commit',
          )!;
          const beforeAttempt = report.mergedAttempts.find(
            (a) => a.actorOpaque === 'crash-before-commit',
          )!;
          expect(afterAttempt.durableOutcome).toBe('CONFIRMED');
          expect(afterAttempt.censored).toBe(true);
          expect(afterAttempt.acceptanceClass).toBe('T');
          expect(beforeAttempt.durableOutcome).toBe('NOT_CONFIRMED');
          expect(beforeAttempt.censored).toBe(true);
          expect(beforeAttempt.acceptanceClass).toBe('T');

          // Confirm evaluateRunLedger preserves T even after favorable RECONCILE
          const evalAfter = evaluateRunLedger([...beforeAfterEvents, ...report.reconcileEvents], {
            windowStartUtc: '2026-12-04T12:00:00.000Z',
            windowCutUtc: '2026-12-04T12:01:00.000Z',
            clock: { accredited: true, maxDriftMs: 0, jumped: false, regressed: false },
            expectedRunId: f.runId,
          });
          expect(evalAfter.censoredCount).toBe(2);
          expect(evalAfter.counts.T).toBe(2);

          // 3) Durable uncertainty: active in-flight SQL transaction + missing FIN
          // Must NEVER declare NOT_CONFIRMED -> UNRESOLVED + PENDING + custody active!
          const inflightClient = new Client({ connectionString: f.connection });
          await inflightClient.connect();
          try {
            await inflightClient.query('BEGIN');
            await inflightClient.query('SELECT 1');

            const uncertainEvents: LedgerEvent[] = [
              {
                type: 'EMIT',
                attemptId: { runId: f.runId, actorOpaque: 'inflight-tx-actor', ordinal: 1 },
                operationId: 'confirmOwnAppointment',
                category: 'M',
                instanceId: apis.instances[0]!.instanceId,
                emittedAtUtc: '2026-12-04T12:00:07.000Z',
                legitimacy: { legitimate: true, source: 'LEGITIMATE' },
                idempotencyDigest: 'e'.repeat(64),
              },
              {
                type: 'EMIT',
                attemptId: { runId: f.runId, actorOpaque: 'missing-digest-actor', ordinal: 1 },
                operationId: 'confirmOwnAppointment',
                category: 'M',
                instanceId: apis.instances[0]!.instanceId,
                emittedAtUtc: '2026-12-04T12:00:08.000Z',
                legitimacy: { legitimate: true, source: 'LEGITIMATE' },
              },
            ];

            const pendingReport = await reconcileSpec009LedgerAgainstSql(
              f.connection,
              f.runId,
              uncertainEvents,
            );
            expect(pendingReport.integrityOutcome).toBe('PENDING');
            expect(pendingReport.integrity.activeTransactions).toBeGreaterThanOrEqual(1);
            expect(pendingReport.integrity.unresolvedAttempts).toBe(2);
            for (const rec of pendingReport.reconcileEvents) {
              expect(rec.durableOutcome).toBe('UNRESOLVED');
            }

            // Exercise real spec009.ps1 -Mode Reconcile -> custody active -> Stop ok -> Clean refused
            const owner = 'spec009-i4-uncertainty';
            const secretFile = join(runDir, 'credentials.json');
            writeFileSync(secretFile, '{}', 'utf8');
            const manifestObj = {
              manifestVersion: 1,
              runId: f.runId,
              owner,
              codeSha: 'a'.repeat(40),
              configurationSha: 'a'.repeat(64),
              origin: `http://${apis.instances[0]!.host}:${apis.instances[0]!.port}`,
              runDirectory: runDir,
              secretFile,
              environment: { NODE_ENV: 'test', source: 'explicit', loadDotEnv: false },
              topology: { instances: 2 },
              phases: { warmupSeconds: 1, effectiveSeconds: 10, drainMs: 1000 },
              windows: {
                startUtc: '2026-12-04T12:00:00.000Z',
                cutUtc: '2026-12-04T12:01:00.000Z',
              },
              clock: { accredited: true, maxDriftMs: 0, jumped: false, regressed: false },
              closure: {
                retentionDays: 7,
                stopIndependentOfAccept: true,
                preservePendingEvidence: true,
              },
              versions: {
                node: '24.23.0',
                postgres: '16.8',
                redis: '8.12.0',
                redisClient: '6.4.0',
                k6: '2.4.0',
              },
              resources: {
                postgres: {
                  runId: f.runId,
                  owner,
                  exclusive: true,
                  incarnation: randomUUID(),
                  host: '127.0.0.1',
                  port: Number(new URL(f.connection).port),
                  database: `hra_test_spec009_${f.runId.replaceAll('-', '')}`,
                  container: `spec009-${f.runId}-pg`,
                },
                redis: {
                  runId: f.runId,
                  owner,
                  exclusive: true,
                  incarnation: randomUUID(),
                  host: '127.0.0.1',
                  port: 54729,
                  database: 0,
                  namespace: `hra:spec009:${f.runId}:v1`,
                  container: `spec009-${f.runId}-redis`,
                },
                apis: apis.instances.map((inst) => ({
                  runId: f.runId,
                  owner,
                  exclusive: true,
                  incarnation: inst.instanceId,
                  host: inst.host,
                  port: inst.port,
                })),
              },
            };
            const manifestPath = join(runDir, 'manifest.json');
            writeFileSync(manifestPath, JSON.stringify(manifestObj), 'utf8');
            writeFileSync(
              join(runDir, 'ledger.ndjson'),
              uncertainEvents.map((e) => JSON.stringify(e)).join('\n') + '\n',
              'utf8',
            );

            const env = {
              ...process.env,
              NODE_ENV: 'test',
              SPEC009_RUN_ID: f.runId,
              SPEC009_OWNER: owner,
              SPEC009_RECONCILE_DB_URL: f.connection,
            };
            const { stdout: recOut } = await execFileAsync(
              pwshBinary(),
              [
                '-NoProfile',
                '-File',
                harnessScript,
                '-Mode',
                'Reconcile',
                '-Manifest',
                manifestPath,
              ],
              { env, timeout: 30_000 },
            );
            const recSummary = JSON.parse(recOut.trim()) as {
              integrityOutcome: string;
              unresolvedAttempts: number;
            };
            expect(recSummary.integrityOutcome).toBe('PENDING');
            expect(recSummary.unresolvedAttempts).toBe(2);
            expect(existsSync(join(runDir, 'custody.json'))).toBe(true);

            // Stop MUST succeed even while custody is active
            await execFileAsync(
              pwshBinary(),
              ['-NoProfile', '-File', harnessScript, '-Mode', 'Stop', '-Manifest', manifestPath],
              { env, timeout: 30_000 },
            );

            // Clean MUST refuse while custody is active
            let cleanErr = '';
            try {
              await execFileAsync(
                pwshBinary(),
                ['-NoProfile', '-File', harnessScript, '-Mode', 'Clean', '-Manifest', manifestPath],
                { env, timeout: 30_000 },
              );
            } catch (err) {
              const e = err as { stderr?: string; stdout?: string; message?: string };
              cleanErr = `${e.stderr ?? ''}${e.stdout ?? ''}${e.message ?? ''}`;
            }
            expect(cleanErr).toContain('SPEC009_CUSTODY_ACTIVE');
            expect(existsSync(join(runDir, 'ledger.ndjson'))).toBe(true);
          } finally {
            await inflightClient.query('ROLLBACK').catch(() => {});
            await inflightClient.end();
          }
        } finally {
          rmSync(runDir, { recursive: true, force: true });
          await apis.close();
        }
      },
      { redis: true, twoApis: true },
    );
  }, 120_000);

  // T095 runner execution is covered by spec009-runners-real.test.ts.
  // The former embedded-HTTP cycle did not execute the versioned runners.
});
