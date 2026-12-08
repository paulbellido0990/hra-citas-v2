import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync, existsSync, statfsSync } from 'node:fs';
import { availableParallelism, totalmem } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { seedSpec009BoundedPerformanceFixture } from '../../prisma/seeds/spec009-performance.seed.js';
import { preauthenticateSpec009Actors } from '../load/spec009-auth.js';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';
import { seedSpec009Actors, startSpec009TwoApis } from '../support/spec009-two-api-fixture.js';

const exec = promisify(execFile);
const root = resolve(import.meta.dirname, '../../../..');
const harness = join(root, 'scripts/performance/spec009.ps1');
const pwsh = existsSync('/home/usuario/.local/pwsh/pwsh')
  ? '/home/usuario/.local/pwsh/pwsh'
  : 'pwsh';
const evidenceRoot = process.env.SPEC009_RUNNER_EVIDENCE_DIR;
const hash = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

// Only scale/duration fields differ. runtimeOptions rejects executor/exec overrides.
function scale(profile: string): Record<string, unknown> {
  const steady = (duration: string, startTime = '0s') => ({ vus: 1, duration, startTime });
  switch (profile) {
    case 'A':
      return {
        booking_warmup: steady('1s'),
        booking_steady: steady('1s', '3s'),
        catalogs_steady: steady('3s', '6s'),
      };
    case 'B':
      return { navigation: steady('4s') };
    case 'D':
      return { synchronized_contention: { vus: 2, iterations: 1, maxDuration: '60s' } };
    case 'E':
      return { independent_slots: { vus: 2, iterations: 1, maxDuration: '60s' } };
    case 'G':
      return {
        cache_efficiency: steady('22s'),
        periodic_mutation: {
          rate: 1,
          timeUnit: '15s',
          duration: '22s',
          preAllocatedVUs: 1,
          maxVUs: 1,
        },
      };
    case 'H':
      return {
        continuity_100vu: steady('3s'),
        overload_2000vu: steady('3s', '4s'),
        independent_probes: {
          rate: 1,
          timeUnit: '1s',
          duration: '8s',
          preAllocatedVUs: 1,
          maxVUs: 1,
        },
      };
    case 'C':
      return {
        capacity_c: {
          startVUs: 0,
          stages: Array.from({ length: 12 }, (_, i) => ({
            duration: i === 10 ? '65s' : '1s',
            target: i === 11 ? 0 : 1,
          })),
        },
      };
    case 'Stress3000':
      return {
        stress_3000: {
          startVUs: 0,
          stages: [
            { duration: '1s', target: 1 },
            { duration: '65s', target: 1 },
            { duration: '1s', target: 0 },
            { duration: '1s', target: 0 },
          ],
        },
      };
    case 'Demand800':
      return {
        demand_800_rps: {
          rate: 1,
          timeUnit: '4s',
          duration: '120s',
          preAllocatedVUs: 1,
          maxVUs: 1,
        },
      };
    default:
      throw new Error('Unknown runner');
  }
}

async function runReal(profile: string, instances = 2, compareWith?: string) {
  let evidence: Record<string, unknown> = {};
  let evidenceFile = '';
  await withSpec009GenerationDatabase(
    async (f) => {
      const fixtureManifest = JSON.parse(readFileSync(f.manifestPath, 'utf8'));
      const directory = join(dirname(f.manifestPath), `runner-${profile}-${instances}`);
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      evidence = {
        profile,
        instances,
        runId: f.runId,
        directory,
        codeSha: fixtureManifest.codeSha,
      };
      const apis = await startSpec009TwoApis(f, {
        cacheMode: 'shared',
        prepare: async () => {
          await seedSpec009Actors(f, 2);
        },
      });
      let sessionFile = '';
      let manifestPath = '';
      let durableEvidencePending = false;
      const env = {
        ...process.env,
        NODE_ENV: 'test',
        SPEC009_RUN_ID: f.runId,
        SPEC009_OWNER: fixtureManifest.owner,
        SPEC009_RECONCILE_DB_URL: f.connection,
        SPEC009_K6_BIN: process.env.SPEC009_K6_BIN || '/home/usuario/.local/bin/k6',
        SPEC009_LOCK_DIR: join(evidenceRoot ?? dirname(f.manifestPath), 'locks'),
      };
      const command = async (mode: string, extra: string[] = [], path = manifestPath) => {
        const out = await exec(
          pwsh,
          ['-NoProfile', '-File', harness, '-Mode', mode, '-Manifest', path, ...extra],
          { env, timeout: 180_000, maxBuffer: 1024 * 1024 },
        );
        return out.stdout.trim() ? JSON.parse(out.stdout.trim()) : null;
      };
      try {
        const seeded = await seedSpec009BoundedPerformanceFixture(f.connection, f.runId, {
          patientCount: 4,
          chunkSize: 2,
          privilegedActors: true,
          legalOfferSlotsTarget: 42,
        });
        sessionFile = join(directory, 'sessions.private.json');
        const authenticated = await preauthenticateSpec009Actors({
          apiBaseUrls: apis.instances.map((i) => i.url),
          origin: apis.instances[0]!.origin,
          actors: [
            ...seeded.patients.map((a) => ({ ...a, privileged: false })),
            ...seeded.privileged.map((a) => ({ ...a, privileged: true })),
          ],
          outputPath: sessionFile,
          repoRoot: root,
        });
        writeFileSync(
          sessionFile,
          JSON.stringify({ sessions: authenticated.sessions, partitions: seeded.partitions }),
          { mode: 0o600 },
        );
        if (instances === 1) await apis.kill(1);
        const adminActor = seeded.privileged.find((a) => a.role === 'ADMIN_SEGURIDAD')!;
        const admin = authenticated.sessions.find((s) => s.actorOpaque === adminActor.actorOpaque)!;
        writeFileSync(
          sessionFile,
          JSON.stringify({
            sessions: authenticated.sessions,
            partitions: seeded.partitions,
            runnerData: { adminCookie: admin.cookie, adminCsrfToken: admin.csrfToken },
          }),
          { mode: 0o600 },
        );
        const specialty = (
          await f.client.query(
            'SELECT id FROM specialties WHERE is_active=true ORDER BY id LIMIT 1',
          )
        ).rows[0].id;
        const clock = JSON.parse(
          (
            await exec(pwsh, [
              '-NoProfile',
              '-File',
              join(root, 'scripts/performance/spec009-clock.ps1'),
            ])
          ).stdout,
        );
        expect(clock.accredited).toBe(true);
        const measured = {
          ...fixtureManifest,
          runDirectory: directory,
          secretFile: join(directory, 'credentials.json'),
          sessionFile,
          origin: apis.instances[0]!.origin,
          topology: { instances },
          clock,
          phases: { warmupSeconds: 1, effectiveSeconds: 120, drainMs: 16000 },
          windows: {
            startUtc: new Date().toISOString(),
            cutUtc: new Date(Date.now() + 160_000).toISOString(),
          },
          resources: {
            ...fixtureManifest.resources,
            apis: fixtureManifest.resources.apis.slice(0, instances),
          },
          basicFacts: {
            cpuCount: availableParallelism(),
            memoryBytes: totalmem(),
            requiredDiskBytes: 1024 ** 3,
            freeDiskBytes: statfsSync(directory).bavail * statfsSync(directory).bsize,
            occupiedPorts: [],
          },
          boundedOptions: scale(profile),
          runnerData: {
            targetSlotId: seeded.legalOffer.slotIds[0],
            disjointSlots: seeded.partitions.map((p) => p.slotIds[0]),
            mutationSpecialtyId: specialty,
          },
          readyFacts: {
            profile,
            activeSessionsCount: authenticated.sessions.length,
            expiredSessionsCount: 0,
            availableOfferSlots: seeded.legalOffer.totalSlots,
            requiredOfferSlots: 10,
            bootstrapGenerations: seeded.bootstrapGenerations,
            bootstrapGuardSlots: seeded.bootstrapGuardSlots,
            guardsClean: true,
            clockAccredited: clock.accredited,
            manifestImmutable: true,
            fictitiousHashesDetected: 0,
          },
        };
        writeFileSync(measured.secretFile, '{}', { mode: 0o600 });
        const input = join(directory, 'input.json');
        writeFileSync(input, JSON.stringify(measured), { mode: 0o600 });
        await command('Provision', [], input);
        manifestPath = join(directory, 'manifest.json');
        const ready = await command('Preflight', ['-Stage', 'Ready']);
        expect(ready.status).toBe('READY_PREFLIGHT_PASS');
        if (profile === 'H') await f.redisControl('stop');
        const started = Date.now();
        durableEvidencePending = true;
        const run = await command('Run', ['-Profile', profile, '-BoundedIterations', '30']);
        expect(run).toMatchObject({ engine: 'k6', exitCode: 0, boundedValidation: true });
        expect(Number(run.droppedIterations ?? 0)).toBe(0);
        expect(run.eventsWritten).toBeGreaterThan(0);
        if (profile === 'H') await f.redisControl('start');
        expect(existsSync(join(env.SPEC009_LOCK_DIR, 'spec009-lab.lock'))).toBe(false);
        const collect = await command('Collect');
        const reconcile = await command('Reconcile');
        durableEvidencePending = reconcile.integrityOutcome !== 'RESOLVED';
        const events = readFileSync(join(directory, 'ledger.ndjson'), 'utf8')
          .trim()
          .split('\n')
          .map((l) => JSON.parse(l));
        const emits = events.filter((e) => e.type === 'EMIT');
        const fins = events.filter((e) => e.type === 'FIN');
        const operationCounts: Record<string, number> = {};
        for (const event of emits)
          operationCounts[event.operationId] = (operationCounts[event.operationId] ?? 0) + 1;
        evidence = {
          profile,
          instances,
          runId: f.runId,
          directory,
          codeSha: fixtureManifest.codeSha,
          ready,
          run,
          durationMs: Date.now() - started,
          operationCounts,
          httpStatuses: fins.reduce((counts, e) => {
            const code = String(e.httpOutcome.status);
            counts[code] = (counts[code] ?? 0) + 1;
            return counts;
          }, {}),
          collect,
          reconcile,
          ledgerSha256: hash(readFileSync(join(directory, 'ledger.ndjson'))),
        };
        evidenceFile = join(directory, 'bounded-evidence.json');
        writeFileSync(evidenceFile, JSON.stringify(evidence), { mode: 0o600 });
        expect(emits.every((e) => e.legitimacy.source === 'LEGITIMATE')).toBe(true);
        expect(fins.length).toBe(emits.length);
        expect(collect.counts).toMatchObject({ T: 0, S: 0 });
        expect(reconcile).toMatchObject({ integrityOutcome: 'RESOLVED', violations: 0 });
        if (profile === 'D') {
          expect(fins.filter((e) => e.httpOutcome.status === 201)).toHaveLength(1);
          expect(fins.filter((e) => e.httpOutcome.status === 409)).toHaveLength(1);
        }
        if (profile === 'E') expect(fins.every((e) => e.httpOutcome.status === 201)).toBe(true);
        if (['C', 'Stress3000', 'Demand800'].includes(profile)) {
          for (const op of [
            'confirmOwnAppointment',
            'rescheduleOwnAppointment',
            'cancelOwnAppointment',
          ])
            expect(operationCounts[op]).toBeGreaterThan(0);
        }
        if (profile === 'G') expect(operationCounts.updateSpecialty).toBeGreaterThan(0);
        if (profile === 'H') {
          const probes = readFileSync(join(directory, 'probes.ndjson'), 'utf8')
            .trim()
            .split('\n')
            .map((l) => JSON.parse(l));
          expect(probes.every((p) => p.healthStatus === 200 && p.readyStatus === 200)).toBe(true);
          evidence.probes = probes;
        }
        if (compareWith) {
          const compareDir = join(directory, 'comparison');
          mkdirSync(compareDir, { mode: 0o700 });
          const comparisonInput = join(compareDir, 'input.json');
          const comparison = {
            ...measured,
            runDirectory: compareDir,
            secretFile: join(compareDir, 'credentials.json'),
            comparison: { profile: 'E', runDir1: compareWith, runDir2: directory },
          };
          writeFileSync(comparison.secretFile, '{}', { mode: 0o600 });
          writeFileSync(comparisonInput, JSON.stringify(comparison), { mode: 0o600 });
          await command('Provision', [], comparisonInput);
          const comparisonManifest = join(compareDir, 'manifest.json');
          evidence.comparison = await command(
            'Run',
            ['-Profile', 'F', '-BoundedIterations', '30'],
            comparisonManifest,
          );
          expect(evidence.comparison).toMatchObject({
            status: 'COMPARE_COMPLETED',
            instancesCompared: [1, 2],
          });
          await command('Stop', [], comparisonManifest);
          await command('Clean', [], comparisonManifest);
        }
        await command('Stop');
        evidence.measurementClean = await command('Clean');
      } catch (error) {
        evidence.executionError =
          error instanceof Error ? error.message.split('\n')[0] : 'RUNNER_VERIFICATION_FAILED';
        const receipt = join(directory, 'runner-result.json');
        if (existsSync(receipt)) evidence.run = JSON.parse(readFileSync(receipt, 'utf8'));
        throw error;
      } finally {
        if (profile === 'H') await f.redisControl('start');
        await apis.close();
        const closed = await apis.observeClosed();
        evidence.apiClosure = closed;
        if (sessionFile) writeFileSync(sessionFile, '', { mode: 0o600 });
        if (manifestPath) await command('Stop');
        evidence.fixtureStopped = await f.stopAndObserve();
        const ledger = join(directory, 'ledger.ndjson');
        const emitted =
          existsSync(ledger) && readFileSync(ledger, 'utf8').includes('"type":"EMIT"');
        if (durableEvidencePending && emitted) {
          await f.supervise(
            "Write-Spec009Event -Manifest $m -Context $c -Type 'EVIDENCE_PENDING' -Data @{ reason='T095_RUNNER_DURABLE_EVIDENCE_UNRESOLVED'; attempts=@($p.attempt) } | Out-Null",
            { attempt: `${f.runId}:${profile}` },
          );
        }
        evidence.fixtureClean = await f.supervise(
          '$clean=Clear-Spec009Run -Manifest $m -Context $c; $clean | ConvertTo-Json -Compress',
        );
        if (!evidenceFile) evidenceFile = join(directory, 'bounded-evidence.json');
        writeFileSync(evidenceFile, JSON.stringify(evidence), { mode: 0o600 });
        if (evidenceRoot) {
          mkdirSync(evidenceRoot, { recursive: true, mode: 0o700 });
          chmodSync(evidenceRoot, 0o700);
          writeFileSync(
            join(evidenceRoot, `${profile}-${instances}-${f.runId}.json`),
            JSON.stringify(evidence),
            { mode: 0o600 },
          );
        }
      }
    },
    { redis: true, twoApis: true },
  );
  return evidence;
}

it.each(['A', 'B', 'D', 'E', 'G', 'H', 'C', 'Stress3000', 'Demand800'])(
  'T095 real versioned runner %s: HTTP, ledger, Collect, SQL Reconcile and Stop/Clean',
  async (profile) => {
    await runReal(profile);
  },
  240_000,
);

it('T095 real versioned runner F: identical E demand, one live API vs two live APIs', async () => {
  const one = await runReal('E', 1);
  await runReal('E', 2, String(one.directory));
}, 240_000);
