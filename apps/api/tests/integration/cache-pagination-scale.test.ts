import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import { cpus, freemem, tmpdir, totalmem } from 'node:os';
import { join, resolve } from 'node:path';
import { performance } from 'node:perf_hooks';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';
import {
  seedSpec009Actors,
  spec009Exchange,
  startSpec009TwoApis,
  waitSpec009Envelope,
} from '../support/spec009-two-api-fixture.js';

const execFileAsync = promisify(execFile);
const repoRoot = resolve(import.meta.dirname, '../../../..');
const harnessScript = resolve(repoRoot, 'scripts/performance/spec009.ps1');
const ENTRY_COUNT = 100_000;
const CHUNK_SIZE = 10_000;

function pwshBinary() {
  if (process.platform === 'win32') return 'powershell.exe';
  return existsSync('/home/usuario/.local/pwsh/pwsh') ? '/home/usuario/.local/pwsh/pwsh' : 'pwsh';
}

it('T069/T070/T071 gates 100000 referrals behind Preflight -Stage Volume and paginates integrally across two APIs with shared cache active', async () => {
  // 1. T069: Mandatory Preflight -Stage Volume BEFORE seeding 100000 rows
  const preflightDir = mkdtempSync(join(tmpdir(), 'spec009-t069-vol-'));
  const preflightRunId = randomUUID();
  const preflightOwner = 'spec009-t069-volume-check';
  let preflightResult: Record<string, unknown>;
  try {
    const fsStats = statfsSync(preflightDir);
    const freeDiskBytes = Number(fsStats.bavail) * Number(fsStats.bsize);
    const secretFile = join(preflightDir, 'credentials.json');
    writeFileSync(secretFile, '{}', 'utf8');
    const manifestPath = join(preflightDir, 'manifest.json');
    writeFileSync(
      manifestPath,
      JSON.stringify(
        {
          manifestVersion: 1,
          runId: preflightRunId,
          owner: preflightOwner,
          codeSha: 'a'.repeat(40),
          configurationSha: 'b'.repeat(64),
          runDirectory: preflightDir,
          secretFile,
          environment: { NODE_ENV: 'test', source: 'explicit', loadDotEnv: false },
          closure: {
            retentionDays: 7,
            stopIndependentOfAccept: true,
            preservePendingEvidence: true,
          },
          versions: {
            node: process.versions.node,
            postgres: '16.8',
            redis: '8.12.0',
            redisClient: '6.4.0',
            k6: '2.4.0',
          },
          resources: {
            postgres: {
              runId: preflightRunId,
              owner: preflightOwner,
              exclusive: true,
              incarnation: randomUUID(),
              host: '127.0.0.1',
              port: 54421,
              database: `hra_test_spec009_${preflightRunId.replaceAll('-', '')}`,
              container: `spec009-${preflightRunId}-pg`,
            },
            redis: {
              runId: preflightRunId,
              owner: preflightOwner,
              exclusive: true,
              incarnation: randomUUID(),
              host: '127.0.0.1',
              port: 54422,
              database: 0,
              namespace: `hra:spec009:${preflightRunId}:v1`,
              container: `spec009-${preflightRunId}-redis`,
            },
            http: {
              runId: preflightRunId,
              owner: preflightOwner,
              exclusive: true,
              incarnation: randomUUID(),
              host: '127.0.0.1',
              port: 54423,
            },
          },
          basicFacts: {
            cpuCount: cpus().length,
            memoryBytes: totalmem(),
            requiredDiskBytes: 2 * 1024 ** 3,
            freeDiskBytes,
            occupiedPorts: [],
          },
          volumeFacts: {
            targetRows: ENTRY_COUNT,
            sampleFixtureRows: 100,
            bytesPerRowTable: 640,
            bytesPerRowIndex: 384,
            walMultiplier: 3,
            retainedEvidenceBytes: 64 * 1024 ** 2,
            safetyFactor: 2,
            chunkSize: CHUNK_SIZE,
            estimatedSecondsPerChunk: 3,
            maxPrepSeconds: 180,
            freeDiskBytes,
            availableMemoryBytes: freemem(),
            domainRulesVerified: true,
          },
        },
        null,
        2,
      ),
      'utf8',
    );
    const { stdout } = await execFileAsync(
      pwshBinary(),
      [
        '-NoProfile',
        '-File',
        harnessScript,
        '-Mode',
        'Preflight',
        '-Stage',
        'Volume',
        '-Manifest',
        manifestPath,
      ],
      {
        env: {
          ...process.env,
          NODE_ENV: 'test',
          SPEC009_RUN_ID: preflightRunId,
          SPEC009_OWNER: preflightOwner,
        },
        timeout: 20_000,
      },
    );
    preflightResult = JSON.parse(stdout.trim()) as Record<string, unknown>;
    expect(preflightResult.status).toBe('VOLUME_PREFLIGHT_PASS');
    console.log('SPEC009_T069_VOLUME_PREFLIGHT', JSON.stringify(preflightResult));
  } finally {
    rmSync(preflightDir, { recursive: true, force: true });
  }

  // 2. T070/T071: Seed 100000 synthetic references in chunks and paginate across 2 real APIs with shared cache active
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
        const hraId = (
          await f.client.query<{ id: string }>(
            'SELECT id FROM hra_establishment WHERE singleton_key=1',
          )
        ).rows[0]!.id;
        const originId = (
          await f.client.query<{ id: string }>('SELECT id FROM referral_origins LIMIT 1')
        ).rows[0]!.id;
        const specialtyId = (
          await f.client.query<{ id: string }>(
            'SELECT id FROM specialties WHERE is_active=true LIMIT 1',
          )
        ).rows[0]!.id;
        const patientId = (
          await f.client.query<{ id: string }>('SELECT id FROM hospital_records LIMIT 1')
        ).rows[0]!.id;

        const seedStart = performance.now();
        for (let offset = 0; offset < ENTRY_COUNT; offset += CHUNK_SIZE) {
          const from = offset + 1;
          const to = Math.min(ENTRY_COUNT, offset + CHUNK_SIZE);
          await f.client.query('BEGIN');
          try {
            await f.client.query(
              `CREATE TEMP TABLE scale_ref_chunk ON COMMIT DROP AS
               SELECT series, gen_random_uuid() AS id, gen_random_uuid() AS revision_id
               FROM generate_series($1::int, $2::int) AS series`,
              [from, to],
            );
            await f.client.query(
              `INSERT INTO referrals(id,origin_id,folio,establishment_id,patient_id,origin_label_at_receipt,received_at,current_revision_id)
               SELECT id,$1,'SYN-S009-' || series,$2,$3,'Origen sintetico escala SPEC-009',
                 '2026-12-01T13:00:00Z'::timestamptz - ((series / 10) * interval '1 second'),revision_id
               FROM scale_ref_chunk`,
              [originId, hraId, patientId],
            );
            await f.client.query(
              `INSERT INTO referral_revisions(id,referral_id,ordinal,recorded_by,recorded_at,issue_date,requested_specialty_id,source_ref,source_received_at)
               SELECT revision_id,id,1,$1,'2026-12-01T12:00:00Z','2026-12-01',$2,'SYN-S009-SRC','2026-12-01T12:00:00Z'
               FROM scale_ref_chunk`,
              [actors.admin.accountId, specialtyId],
            );
            await f.client.query(
              `INSERT INTO referral_events(id,referral_id,sequence,revision_id,actor_account_id,to_state,action,occurred_at,correlation_id)
               SELECT gen_random_uuid(),id,1,revision_id,$1,'RECEIVED','RECEIVE','2026-12-01T13:00:00Z',gen_random_uuid()
               FROM scale_ref_chunk`,
              [actors.admin.accountId],
            );
            await f.client.query('COMMIT');
          } catch (err) {
            await f.client.query('ROLLBACK');
            throw err;
          }
        }
        await f.client.query('ANALYZE referrals');
        const seedMs = Math.round(performance.now() - seedStart);

        // Warm shared catalog cache on both APIs before starting pagination + run concurrent catalog reads
        expect(
          (
            await spec009Exchange(
              apis.instances[0]!,
              actors.patient.cookie,
              '/catalogs/specialties?limit=20',
            )
          ).status,
        ).toBe(200);
        await waitSpec009Envelope(f, 'specialties');

        // Independent SQL oracle for all 100000 received referrals
        const oracle = await f.client.query<{ id: string }>(
          `SELECT id FROM referrals
           WHERE establishment_id=$1 AND state='RECEIVED'
           ORDER BY received_at DESC, id DESC`,
          [hraId],
        );
        expect(oracle.rowCount).toBe(ENTRY_COUNT);

        // Unauthorized patient must be denied (403) without items on both APIs
        const basePath = '/admin/referrals?state=RECEIVED&limit=100';
        for (const api of apis.instances) {
          const denied = await spec009Exchange(api, actors.patient.cookie, basePath);
          expect(denied.status).toBe(403);
          expect(denied.body.items).toBeUndefined();
        }

        // Concurrent unrelated shared-cache traffic running while paginating 100000 rows
        let stopTraffic = false;
        let concurrentCatalogHits = 0;
        const backgroundTraffic = (async () => {
          let turn = 0;
          while (!stopTraffic) {
            const api = apis.instances[turn % 2]!;
            const res = await spec009Exchange(
              api,
              actors.patient.cookie,
              '/catalogs/specialties?limit=20',
            );
            if (res.status === 200) concurrentCatalogHits++;
            turn++;
          }
        })();

        const measured: number[] = [];
        let seen = 0;
        let cursor: string | null = null;
        let pageIndex = 0;
        try {
          do {
            const api = apis.instances[pageIndex % 2]!;
            const before = performance.now();
            const path = basePath + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
            const reply = await spec009Exchange(api, actors.admission.cookie, path);
            measured.push(performance.now() - before);
            expect(reply.status).toBe(200);
            expect(reply.headers.get('cache-control')).toBe('no-store');
            expect(reply.body.total).toBeUndefined();
            const items = reply.body.items as Array<{ referralId: string }>;
            for (const row of items) {
              if (row.referralId !== oracle.rows[seen]?.id) {
                throw new Error(`Pagination diverged from SQL oracle at row ${seen}`);
              }
              seen++;
            }
            if (pageIndex === 0 && typeof reply.body.nextCursor === 'string') {
              const suffix = '&cursor=' + encodeURIComponent(reply.body.nextCursor);
              // Invalid cursor, cross-filter cursor, cross-actor cursor, and unauthorized actor rejected across the OTHER API
              expect(
                (
                  await spec009Exchange(
                    apis.instances[1]!,
                    actors.admission.cookie,
                    basePath + '&cursor=invalid-cursor',
                  )
                ).status,
              ).toBe(400);
              expect(
                (
                  await spec009Exchange(
                    apis.instances[1]!,
                    actors.admission.cookie,
                    '/admin/referrals?state=ACCEPTED&limit=100' + suffix,
                  )
                ).status,
              ).toBe(400);
              expect(
                (
                  await spec009Exchange(
                    apis.instances[1]!,
                    actors.reviewer.cookie,
                    basePath + suffix,
                  )
                ).status,
              ).toBe(400);
              expect(
                (
                  await spec009Exchange(
                    apis.instances[1]!,
                    actors.patient.cookie,
                    basePath + suffix,
                  )
                ).status,
              ).toBe(403);
            }
            cursor = (reply.body.nextCursor as string | null) ?? null;
            pageIndex++;
            if (pageIndex > ENTRY_COUNT / 100 + 1) throw new Error('Pagination did not terminate');
          } while (cursor);
        } finally {
          stopTraffic = true;
          await backgroundTraffic;
        }

        expect(seen).toBe(ENTRY_COUNT);
        expect(measured).toHaveLength(1000);
        expect(concurrentCatalogHits).toBeGreaterThan(0);

        // Private referrals must NEVER be cached in Redis
        const redisKeys = (await f.redis!.command([
          'KEYS',
          `hra:spec009:${f.runId}:v1:*`,
        ])) as string[];
        for (const key of redisKeys) {
          expect(key).toMatch(/^hra:spec009:[^:]+:v1:(specialties|rooms|offer):/);
          expect(key).not.toMatch(/referral/i);
        }

        measured.sort((a, b) => a - b);
        console.log(
          'SPEC009_T070_SCALE_100K',
          JSON.stringify({
            rows: seen,
            pages: measured.length,
            seedMs,
            concurrentCatalogHits,
            redisKeys: redisKeys.length,
            p50Ms: Number(measured[499]!.toFixed(2)),
            p95Ms: Number(measured[949]!.toFixed(2)),
            maxMs: Number(measured.at(-1)!.toFixed(2)),
          }),
        );
      } finally {
        await apis.close();
      }
    },
    { redis: true, twoApis: true },
  );
}, 300_000);
