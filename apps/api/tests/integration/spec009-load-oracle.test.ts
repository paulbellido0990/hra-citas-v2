import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { reconcileSpec009LedgerAgainstSql } from './spec009-load-oracle.js';
import type { LedgerEvent } from '../load/spec009-ledger.js';
import { seedSpec009BoundedPerformanceFixture } from '../../prisma/seeds/spec009-performance.seed.js';
import { preauthenticateSpec009Actors } from '../load/spec009-auth.js';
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

  it('T095 executes real bounded Mode Run 21/6/3 macrocycle (confirm->reschedule->cancel) against 2 APIs, Collect, Reconcile and controlled ACCEPT failure independently', async () => {
    await withSpec009GenerationDatabase(
      async (f) => {
        const outerDir = mkdtempSync(join(tmpdir(), 'spec009-t095-bounded-'));
        const runDir = join(outerDir, 'run');
        const lockDir = join(outerDir, 'locks');
        mkdirSync(runDir, { recursive: true });
        mkdirSync(lockDir, { recursive: true });
        const owner = 'spec009-t095-bounded-test';
        const apis = await startSpec009TwoApis(f, {
          cacheMode: 'shared',
          prepare: async () => {
            await seedSpec009Actors(f, 2);
          },
        });
        try {
          // 1. Seed legal offer (42 slots, AM=12/PM=9) + 2 patients + 2 privileged actors (real Argon2id)
          const seeded = await seedSpec009BoundedPerformanceFixture(f.connection, f.runId, {
            patientCount: 2,
            chunkSize: 2,
            privilegedActors: true,
            legalOfferSlotsTarget: 42,
          });
          // 2. Authenticate via real public HTTP login/CSRF + real TOTP MFA for privileged actors
          const sessionFile = join(runDir, 'sessions.json');
          const authed = await preauthenticateSpec009Actors({
            apiBaseUrls: apis.instances.map((i) => i.url),
            origin: apis.instances[0]!.origin ?? apis.instances[0]!.url,
            actors: [
              ...seeded.patients.map((p) => ({
                actorOpaque: p.actorOpaque,
                email: p.email,
                password: p.password,
                privileged: false,
              })),
              ...seeded.privileged.map((a) => ({
                actorOpaque: a.actorOpaque,
                email: a.email,
                password: a.password,
                privileged: true,
              })),
            ],
            outputPath: sessionFile,
            repoRoot,
          });
          // Attach disjoint slot partitions to external session file (0o600)
          writeFileSync(
            sessionFile,
            JSON.stringify({
              generatedAtUtc: new Date().toISOString(),
              count: authed.sessions.length,
              sessions: authed.sessions,
              partitions: seeded.partitions,
            }),
            { encoding: 'utf8', mode: 0o600 },
          );

          const secretFile = join(runDir, 'credentials.json');
          writeFileSync(secretFile, '{}', 'utf8');
          const windowStart = new Date(Date.now() - 5_000).toISOString();
          const windowCut = new Date(Date.now() + 120_000).toISOString();
          const manifestObj = {
            manifestVersion: 1,
            runId: f.runId,
            owner,
            codeSha: 'a'.repeat(40),
            configurationSha: 'b'.repeat(64),
            runDirectory: runDir,
            secretFile,
            sessionFile,
            origin: apis.instances[0]!.origin ?? apis.instances[0]!.url,
            environment: { NODE_ENV: 'test', source: 'explicit', loadDotEnv: false },
            topology: { instances: 2 },
            phases: { warmupSeconds: 1, effectiveSeconds: 60, drainMs: 2000 },
            windows: { startUtc: windowStart, cutUtc: windowCut },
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
            basicFacts: {
              cpuCount: 16,
              memoryBytes: 32 * 1024 ** 3,
              requiredDiskBytes: 20 * 1024 ** 3,
              freeDiskBytes: 100 * 1024 ** 3,
              occupiedPorts: [],
            },
            readyFacts: {
              profile: 'C',
              activeSessionsCount: 4,
              expiredSessionsCount: 0,
              availableOfferSlots: seeded.legalOffer.totalSlots,
              requiredOfferSlots: 10,
              bootstrapGenerations: 67,
              bootstrapGuardSlots: 4,
              guardsClean: true,
              clockAccredited: true,
              manifestImmutable: true,
              fictitiousHashesDetected: 0,
            },
          };
          const manifestPath = join(outerDir, 'input-manifest.json');
          writeFileSync(manifestPath, JSON.stringify(manifestObj), 'utf8');
          const psEnv = {
            ...process.env,
            NODE_ENV: 'test',
            SPEC009_RUN_ID: f.runId,
            SPEC009_OWNER: owner,
            SPEC009_LOCK_DIR: lockDir,
            SPEC009_RECONCILE_DB_URL: f.connection,
          };

          // 3a. Freeze manifest via Mode Provision before Mode Run (I4 immutability contract)
          await execFileAsync(
            pwshBinary(),
            ['-NoProfile', '-File', harnessScript, '-Mode', 'Provision', '-Manifest', manifestPath],
            { env: psEnv, timeout: 30_000 },
          );
          const frozenManifestPath = join(runDir, 'manifest.json');

          // 3b. Execute real bounded Mode Run (full 30-step 21/6/3 macrocycle over real HTTP on 2 APIs)
          const { stdout: runOut } = await execFileAsync(
            pwshBinary(),
            [
              '-NoProfile',
              '-File',
              harnessScript,
              '-Mode',
              'Run',
              '-Profile',
              'C',
              '-BoundedIterations',
              '30',
              '-Manifest',
              frozenManifestPath,
            ],
            { env: psEnv, timeout: 60_000 },
          );
          const runResult = JSON.parse(runOut.trim()) as {
            status: string;
            boundedValidation: boolean;
            claimsTargetCapacity: boolean;
            eventsWritten: number;
          };
          expect(runResult).toMatchObject({
            status: 'BOUNDED_RUN_COMPLETED',
            boundedValidation: true,
            claimsTargetCapacity: false,
            eventsWritten: 60,
          });
          // Mutual exclusion lock MUST be released cleanly after Mode Run exits
          expect(existsSync(join(lockDir, 'spec009-lab.lock'))).toBe(false);

          // 4. Collect on real ledger -> exact 21/6/3 mix, 30/30 SUCCESS, APPROVED
          const { stdout: collectOut } = await execFileAsync(
            pwshBinary(),
            [
              '-NoProfile',
              '-File',
              harnessScript,
              '-Mode',
              'Collect',
              '-Manifest',
              frozenManifestPath,
            ],
            { env: psEnv, timeout: 30_000 },
          );
          const collectSummary = JSON.parse(collectOut.trim()) as {
            executionOutcome: string;
            cohortCount: number;
            mix: { valid: boolean; F: string; P: string; M: string; N: string };
            counts: { SUCCESS: number; T: number; S: number };
          };
          expect(collectSummary.executionOutcome).toBe('APPROVED');
          expect(collectSummary.cohortCount).toBe(30);
          expect(collectSummary.mix).toEqual({ valid: true, F: '21', P: '6', M: '3', N: '30' });
          expect(collectSummary.counts).toMatchObject({ SUCCESS: 30, T: 0, S: 0 });

          // 5. Independent SQL Reconcile on live DB -> all 3 real mutations (confirm->reschedule->cancel) backed & RESOLVED
          const { stdout: recOut } = await execFileAsync(
            pwshBinary(),
            [
              '-NoProfile',
              '-File',
              harnessScript,
              '-Mode',
              'Reconcile',
              '-Manifest',
              frozenManifestPath,
            ],
            { env: psEnv, timeout: 30_000 },
          );
          const recSummary = JSON.parse(recOut.trim()) as {
            integrityOutcome: string;
            appended: number;
            violations: number;
            integrity: {
              appointments: number;
              occupancies: number;
              assignments: number;
              receipts: number;
              events: number;
            };
          };
          expect(recSummary.integrityOutcome).toBe('RESOLVED');
          expect(recSummary.appended).toBe(3);
          expect(recSummary.violations).toBe(0);
          expect(recSummary.integrity.appointments).toBe(1);
          expect(recSummary.integrity.occupancies).toBe(0); // cancelled cleanly!
          expect(recSummary.integrity.assignments).toBe(2); // original + rescheduled!
          expect(recSummary.integrity.receipts).toBe(3); // confirm + reschedule + cancel!
          expect(recSummary.integrity.events).toBeGreaterThanOrEqual(3);

          // 6. Controlled ACCEPT failure (append-only 21/6/3 cycle with 1 technical failure -> mix valid 42/12/6, 1/60 = 1.67% >= 1% -> FAILED)
          // Proves Collect & Reconcile stay 100% independent of ACCEPT!
          const ledgerFile = join(runDir, 'ledger.ndjson');
          const cycleCategories = [
            ...Array.from({ length: 21 }, () => 'F' as const),
            ...Array.from({ length: 6 }, () => 'P' as const),
            ...Array.from({ length: 3 }, () => 'M' as const),
          ];
          const injectedFailEvents: LedgerEvent[] = [];
          const nowIso = new Date().toISOString();
          for (let i = 0; i < cycleCategories.length; i++) {
            const cat = cycleCategories[i]!;
            const attemptId = {
              runId: f.runId,
              actorOpaque: authed.sessions[0]!.actorOpaque,
              ordinal: 31 + i,
            };
            const isInjectedFailure = i === 0;
            injectedFailEvents.push(
              {
                type: 'EMIT',
                attemptId,
                operationId:
                  cat === 'F'
                    ? 'listActiveSpecialties'
                    : cat === 'P'
                      ? 'listOwnAppointments'
                      : 'confirmOwnAppointment',
                category: cat,
                instanceId: apis.instances[i % 2]!.instanceId,
                emittedAtUtc: nowIso,
                legitimacy: { legitimate: true, source: 'LEGITIMATE' },
                correlationId: randomUUID(),
              },
              {
                type: 'FIN',
                attemptId,
                finishedAtUtc: nowIso,
                elapsedObservedMs: 12,
                operationalOutcome: isInjectedFailure
                  ? 'TECHNICAL_FAILURE'
                  : cat === 'M'
                    ? 'LEGITIMATE_CONFLICT'
                    : 'SUCCESS',
                httpOutcome: {
                  status: isInjectedFailure ? 500 : cat === 'M' ? 409 : 200,
                  complete: true,
                },
                acceptanceClass: isInjectedFailure
                  ? 'T'
                  : cat === 'M'
                    ? 'LEGITIMATE_CONFLICT'
                    : 'SUCCESS',
              },
            );
          }
          writeFileSync(
            ledgerFile,
            readFileSync(ledgerFile, 'utf8') +
              injectedFailEvents.map((e) => JSON.stringify(e)).join('\n') +
              '\n',
            'utf8',
          );
          const { stdout: failedAcceptCollect } = await execFileAsync(
            pwshBinary(),
            [
              '-NoProfile',
              '-File',
              harnessScript,
              '-Mode',
              'Collect',
              '-Manifest',
              frozenManifestPath,
            ],
            { env: psEnv, timeout: 30_000 },
          );
          const failedSummary = JSON.parse(failedAcceptCollect.trim()) as {
            executionOutcome: string;
            mix: { valid: boolean; F: string; P: string; M: string; N: string };
            counts: { T: number };
          };
          // Mix remains exact 42/12/6 (valid=true), 1/60 >= 1% -> FAILED ACCEPT, yet Collect succeeded!
          expect(failedSummary.mix).toEqual({ valid: true, F: '42', P: '12', M: '6', N: '60' });
          expect(failedSummary.executionOutcome).toBe('FAILED');
          expect(failedSummary.counts.T).toBe(1);
        } finally {
          rmSync(outerDir, { recursive: true, force: true });
          await apis.close();
        }
      },
      { redis: true, twoApis: true },
    );
  }, 150_000);
});
