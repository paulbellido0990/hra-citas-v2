import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, writeFileSync, rmSync, readFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
const cli = resolve(import.meta.dirname, '../../../../scripts/performance/spec009-collect.mjs');
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
it('F evaluates children in their original cohorts and rejects discordant purpose or invalid parent clock', () => {
  const root = mkdtempSync(join(tmpdir(), 'spec009-profile-F-'));
  try {
    function build(name: string, profile: string, instances: number) {
      const dir = join(root, name);
      mkdirSync(dir);
      const configurationSha = 'b'.repeat(64);
      const manifest = {
        runId: name,
        owner: 'owner',
        runDirectory: dir,
        configurationSha,
        topology: { instances },
        boundedOptions: { independent_slots: { vus: 2 } },
        evaluation: {
          profile,
          purpose: 'bounded',
          configurationSha,
          bindingSha: hash([profile, 'bounded', configurationSha].join('|')),
        },
        windows: { startUtc: '2026-12-04T12:00:00Z', cutUtc: '2026-12-04T12:01:00Z' },
        clock: { accredited: true, maxDriftMs: 0, jumped: false, regressed: false },
        comparison: undefined as undefined | { profile: string; runDir1: string; runDir2: string },
      };
      const payload = JSON.stringify({
        runId: name,
        owner: 'owner',
        type: 'RUN_STARTED',
        data: { profile },
      });
      const previous = '0'.repeat(64);
      writeFileSync(
        join(dir, 'operations.ndjson'),
        JSON.stringify({ previous, payload, digest: hash(previous + '|' + payload) }) + '\n',
      );
      const attemptId = { runId: name, actorOpaque: 'actor', ordinal: 1 };
      writeFileSync(
        join(dir, 'ledger.ndjson'),
        [
          {
            type: 'EMIT',
            attemptId,
            category: 'M',
            operationId: 'confirmOwnAppointment',
            instanceId: 'api',
            emittedAtUtc: manifest.windows.startUtc,
            legitimacy: { legitimate: true, source: 'LEGITIMATE' },
          },
          {
            type: 'FIN',
            attemptId,
            finishedAtUtc: '2026-12-04T12:00:00.010Z',
            elapsedObservedMs: 10,
            httpOutcome: { status: 201, complete: true },
            operationalOutcome: 'SUCCESS',
            acceptanceClass: 'SUCCESS',
          },
        ]
          .map((e) => JSON.stringify(e))
          .join('\n') + '\n',
      );
      writeFileSync(join(dir, 'runner-result.json'), JSON.stringify({ engine: 'k6', exitCode: 0 }));
      return manifest;
    }
    function seal(manifest: ReturnType<typeof build>) {
      const text = JSON.stringify(manifest);
      writeFileSync(join(manifest.runDirectory, 'manifest.json'), text);
      writeFileSync(join(manifest.runDirectory, 'manifest.sha256'), hash(text));
    }
    const one = build('one', 'E', 1),
      two = build('two', 'E', 2),
      parent = build('parent', 'F', 2);
    parent.comparison = { profile: 'E', runDir1: one.runDirectory, runDir2: two.runDirectory };
    seal(one);
    seal(two);
    seal(parent);
    const collect = () =>
      JSON.parse(
        execFileSync(process.execPath, [cli], {
          encoding: 'utf8',
          env: {
            ...process.env,
            SPEC009_MANIFEST_FILE: join(parent.runDirectory, 'manifest.json'),
            SPEC009_RUN_ID: 'parent',
            SPEC009_OWNER: 'owner',
          },
        }),
      );
    expect(collect()).toMatchObject({
      executionOutcome: 'APPROVED',
      profileOutcome: 'NOT_EVALUATED',
      capacityAccredited: false,
    });
    parent.clock.regressed = true;
    seal(parent);
    expect(collect().executionOutcome).toBe('INVALID');
    parent.clock.regressed = false;
    seal(parent);
    two.evaluation.purpose = 'acceptance';
    two.evaluation.bindingSha = hash(['E', 'acceptance', two.configurationSha].join('|'));
    seal(two);
    expect(collect().executionOutcome).toBe('INVALID');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
it.each([
  'valid',
  'unknown',
  'discordant',
  'tampered',
  'configuration',
  'unsealed',
  'log-tampered',
])('Collect binds immutable profile/configuration and Run record: %s', (variant) => {
  const dir = mkdtempSync(join(tmpdir(), 'spec009-profile-collect-'));
  try {
    const configurationSha = 'b'.repeat(64);
    const profile = variant === 'unknown' ? 'unknown' : 'B';
    const manifest = {
      runId: 'run',
      owner: 'owner',
      runDirectory: dir,
      configurationSha,
      evaluation: {
        profile,
        purpose: 'bounded',
        configurationSha: variant === 'configuration' ? 'c'.repeat(64) : configurationSha,
        bindingSha: hash([profile, 'bounded', configurationSha].join('|')),
      },
      windows: { startUtc: '2026-12-04T12:00:00Z', cutUtc: '2026-12-04T12:01:00Z' },
      clock: { accredited: true, maxDriftMs: 0, jumped: false, regressed: false },
    };
    const path = join(dir, 'manifest.json');
    const text = JSON.stringify(manifest);
    writeFileSync(path, text);
    if (variant !== 'unsealed') writeFileSync(join(dir, 'manifest.sha256'), hash(text));
    if (variant === 'tampered') writeFileSync(path, text.replace('"profile":"B"', '"profile":"A"'));
    const payload = JSON.stringify({
      runId: 'run',
      owner: 'owner',
      type: 'RUN_STARTED',
      data: { profile: variant === 'discordant' ? 'A' : profile },
    });
    const previous = '0'.repeat(64);
    writeFileSync(
      join(dir, 'operations.ndjson'),
      JSON.stringify({
        previous,
        payload,
        digest: variant === 'log-tampered' ? '0'.repeat(64) : hash(previous + '|' + payload),
      }) + '\n',
    );
    const id = { runId: 'run', actorOpaque: 'actor', ordinal: 1 };
    const ledger =
      [
        {
          type: 'EMIT',
          attemptId: id,
          operationId: 'listActiveSpecialties',
          category: 'F',
          instanceId: 'api',
          emittedAtUtc: '2026-12-04T12:00:00Z',
          legitimacy: { legitimate: true, source: 'LEGITIMATE' },
        },
        {
          type: 'FIN',
          attemptId: id,
          finishedAtUtc: '2026-12-04T12:00:00.010Z',
          elapsedObservedMs: 10,
          httpOutcome: { status: 200, complete: true },
          operationalOutcome: 'SUCCESS',
          acceptanceClass: 'SUCCESS',
        },
      ]
        .map((e) => JSON.stringify(e))
        .join('\n') + '\n';
    writeFileSync(join(dir, 'ledger.ndjson'), ledger);
    const result = JSON.parse(
      execFileSync(process.execPath, [cli], {
        encoding: 'utf8',
        env: {
          ...process.env,
          SPEC009_MANIFEST_FILE: path,
          SPEC009_RUN_ID: 'run',
          SPEC009_OWNER: 'owner',
        },
      }),
    );
    expect(result.executionOutcome).toBe(variant === 'valid' ? 'APPROVED' : 'INVALID');
    expect(result.capacityAccredited).toBe(false);
    expect(readFileSync(join(dir, 'ledger.ndjson'), 'utf8')).toBe(ledger);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
