/* global process, console */
import { createHash } from 'node:crypto';
import { readFileSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { evaluateProfileLedger } from '../../apps/api/tests/load/spec009-evaluator.js';
import { validateClockCalibration } from '../../apps/api/tests/load/spec009-ledger.js';

const digest = (s) => createHash('sha256').update(s).digest('hex');
const read = (p) => JSON.parse(readFileSync(p, 'utf8'));
const lines = (p) =>
  readFileSync(p, 'utf8')
    .split(/\r?\n/)
    .filter((s) => s.trim())
    .map((s) => JSON.parse(s));

export function collectProfileManifest(path, ancestors = new Set()) {
  const raw = readFileSync(path, 'utf8');
  const manifest = JSON.parse(raw);
  const dir = dirname(path);
  if (ancestors.has(dir)) throw new Error('SPEC009_COMPARE_CYCLE');
  ancestors = new Set([...ancestors, dir]);
  const configuration = manifest.evaluation;
  const profile =
    configuration?.profile ?? (manifest.comparison ? 'F' : manifest.readyFacts?.profile);
  const purpose = configuration?.purpose ?? (manifest.boundedOptions ? 'bounded' : 'acceptance');
  const seal = join(dir, 'manifest.sha256');
  let immutable =
    resolve(manifest.runDirectory) === resolve(dir) &&
    existsSync(seal) &&
    readFileSync(seal, 'utf8').trim() === digest(raw);
  let configurationProfile = configuration?.profile ?? profile;
  if (
    !/^[a-f0-9]{64}$/.test(manifest.configurationSha ?? '') ||
    (configuration &&
      (configuration.configurationSha !== manifest.configurationSha ||
        configuration.bindingSha !==
          digest([profile, purpose, manifest.configurationSha].join('|'))))
  )
    configurationProfile = undefined;
  // A legacy manifest is reusable only as frozen, not by rewriting/relabeling
  // its historical configuration. Its Ready profile and Run record must agree.
  if (
    manifest.readyFacts &&
    manifest.readyFacts.profile !== (manifest.comparison?.profile ?? profile)
  )
    configurationProfile = undefined;
  let recordedProfile;
  const ops = join(dir, 'operations.ndjson');
  let previous = '0'.repeat(64);
  if (existsSync(ops)) {
    const profiles = [];
    for (const record of lines(ops)) {
      if (record.previous !== previous || record.digest !== digest(previous + '|' + record.payload))
        immutable = false;
      previous = record.digest;
      const event = JSON.parse(record.payload);
      if (event.runId !== manifest.runId || event.owner !== manifest.owner) immutable = false;
      if (event.type === 'RUN_STARTED') profiles.push(event.data.profile);
    }
    if (profiles.length && profiles.every((p) => p === profile)) recordedProfile = profile;
  }
  const evidencePath = join(dir, 'profile-evidence.json');
  const evidence = existsSync(evidencePath) ? read(evidencePath) : {};
  const reconciliation = join(dir, 'reconcile-summary.json');
  if (existsSync(reconciliation)) evidence.reconciliation = read(reconciliation);
  let events;
  let children;
  if (profile === 'F' && manifest.comparison) {
    const cmp = manifest.comparison;
    const dirs = [cmp.runDir1, cmp.runDir2];
    if (dirs.some((d) => typeof d !== 'string') || dirs[0] === dirs[1])
      throw new Error('SPEC009_COMPARE_DISTINCT_RUNS_REQUIRED');
    children = dirs.map((d) => collectProfileManifest(join(d, 'manifest.json'), ancestors));
    const manifests = dirs.map((d) => read(join(d, 'manifest.json')));
    const receipts = dirs.map((d) =>
      existsSync(join(d, 'runner-result.json')) ? read(join(d, 'runner-result.json')) : null,
    );
    const f = evidence.f ?? {};
    evidence.f = {
      ...f,
      realExecutions: receipts.every(
        (r, i) =>
          r?.engine === 'k6' &&
          r.exitCode === 0 &&
          children[i].profile === cmp.profile &&
          children[i].purpose === purpose,
      ),
      instances: manifests.map((m) => m.topology.instances),
      equalDemand:
        JSON.stringify(manifests[0].boundedOptions) === JSON.stringify(manifests[1].boundedOptions),
      pgMaxConnections: f.pgMaxConnections ?? null,
      childOutcomes: children.map((c) => c.executionOutcome),
    };
    // Account each child in its own predeclared cohort; never move the parent's
    // window back to include the first run or merge/rebalance the two ledgers.
    const result = { profile, purpose, configurationProfile, recordedProfile, immutable };
    const identity =
      !immutable ||
      profile !== configurationProfile ||
      profile !== recordedProfile ||
      !['bounded', 'acceptance'].includes(purpose) ||
      !['A', 'C', 'E'].includes(cmp.profile) ||
      manifests[0].runId === manifests[1].runId ||
      children.some(
        (c) =>
          c.profile !== cmp.profile || c.purpose !== purpose || c.executionOutcome === 'INVALID',
      );
    const commonInvalid =
      !validateClockCalibration(manifest.clock).valid ||
      Number(manifest.droppedIterations ?? 0) > 0;
    const valid =
      !identity &&
      !commonInvalid &&
      children.every((c) => c.executionOutcome === 'APPROVED') &&
      evidence.f.realExecutions &&
      evidence.f.equalDemand &&
      evidence.f.instances.join('/') === '1/2';
    return {
      ...result,
      executionOutcome: identity || commonInvalid ? 'INVALID' : valid ? 'APPROVED' : 'FAILED',
      invalidationReasons: [
        ...(identity ? ['PROFILE_NOT_IMMUTABLY_BOUND_OR_MISMATCH'] : []),
        ...(commonInvalid ? ['CLOCK_OR_DROPPED_ITERATIONS_INVALID'] : []),
      ],
      profileOutcome:
        identity || commonInvalid
          ? 'INVALID'
          : !valid
            ? 'FAILED'
            : purpose === 'bounded'
              ? 'NOT_EVALUATED'
              : 'INCOMPLETE',
      capacityAccredited: false,
      children,
      comparison: evidence.f,
    };
  }
  const ledgerPath = join(dir, 'ledger.ndjson');
  if (!existsSync(ledgerPath)) throw new Error('SPEC009_COLLECT_EVIDENCE_MISSING');
  events = lines(ledgerPath);
  const summaryPath = join(dir, 'k6-summary.json');
  const k6 = existsSync(summaryPath) ? read(summaryPath) : null;
  const clockWatchPath = join(dir, 'clock-watch.json');
  const runtimeClockWatch = existsSync(clockWatchPath) ? read(clockWatchPath) : null;
  const effectiveClock = runtimeClockWatch
    ? {
        accredited: manifest.clock?.accredited === true && runtimeClockWatch.accredited === true,
        jumped: manifest.clock?.jumped === true || runtimeClockWatch.jumped === true,
        regressed: manifest.clock?.regressed === true || runtimeClockWatch.regressed === true,
        uncertain: manifest.clock?.uncertain === true || runtimeClockWatch.uncertain === true,
        maxDriftMs: Math.max(
          Number(manifest.clock?.maxDriftMs ?? 0),
          Number(runtimeClockWatch.maxDriftMs ?? 0),
        ),
      }
    : manifest.clock;
  const collectorMetricsPath = join(dir, 'collector-metrics.json');
  const collectorMetrics = existsSync(collectorMetricsPath) ? read(collectorMetricsPath) : null;
  const evaluated = evaluateProfileLedger(events, {
    profile,
    purpose,
    configurationProfile,
    recordedProfile,
    immutable,
    evidence,
    windowStartUtc: manifest.windows.startUtc,
    windowCutUtc: manifest.windows.cutUtc,
    droppedIterations: Number(
      k6?.metrics?.dropped_iterations?.count ?? manifest.droppedIterations ?? 0,
    ),
    clock: effectiveClock,
    expectedRunId: manifest.runId,
  });
  const result = { ...evaluated };
  delete result.attempts;
  if (
    collectorMetrics &&
    (collectorMetrics.collectorFailed === true ||
      Number(collectorMetrics.collectorErrors ?? 0) > 0 ||
      Number(collectorMetrics.droppedCollectorEvents ?? 0) > 0)
  ) {
    result.executionOutcome = 'INVALID';
    result.profileOutcome = 'INVALID';
    result.capacityAccredited = false;
    result.invalidationReasons = [
      ...(result.invalidationReasons ?? []),
      'COLLECTOR_FAILURE_OR_LOSS',
    ];
  }
  return {
    ...result,
    ...(runtimeClockWatch ? { runtimeClockWatch } : {}),
    ...(collectorMetrics ? { collectorMetrics } : {}),
    identitySource: configuration
      ? 'frozen-profile-configuration'
      : 'legacy-frozen-manifest-and-run-record',
    manifestSha256: digest(raw),
    configurationSha: manifest.configurationSha,
    ledgerSha256: digest(readFileSync(ledgerPath)),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const path = process.env.SPEC009_MANIFEST_FILE;
  const manifest = read(path);
  if (manifest.runId !== process.env.SPEC009_RUN_ID || manifest.owner !== process.env.SPEC009_OWNER)
    throw new Error('SPEC009_COLLECT_OWNER_MISMATCH');
  console.log(JSON.stringify(collectProfileManifest(path)));
}
