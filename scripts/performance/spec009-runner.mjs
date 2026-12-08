/* global process, console, setInterval, clearInterval */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  readFileSync,
  writeFileSync,
  appendFileSync,
  existsSync,
  chmodSync,
  statSync,
} from 'node:fs';
import { join, resolve } from 'node:path';

const manifest = JSON.parse(readFileSync(process.env.SPEC009_MANIFEST_FILE, 'utf8'));
const runner = process.env.SPEC009_RUNNER_FILE;
const binary = process.env.SPEC009_K6_BIN;
const bounded = Number(process.env.SPEC009_BOUNDED_ITERATIONS ?? 0);
const collectorMode = (process.env.SPEC009_COLLECTOR_MODE ?? 'full').trim().toLowerCase();
const collectorFailAfterRaw = process.env.SPEC009_COLLECTOR_FAIL_AFTER;
const collectorFailAfter =
  collectorFailAfterRaw !== undefined && collectorFailAfterRaw !== ''
    ? Number(collectorFailAfterRaw)
    : null;
const clockWatchIntervalMs = Math.max(
  25,
  Number(process.env.SPEC009_CLOCK_WATCH_INTERVAL_MS ?? 250),
);
const MAX_READ_WIDTH_MS = 20;
const MAX_ALLOWED_DRIFT_MS = 250;

const hash = (text) => createHash('sha256').update(text).digest('hex');
if (!binary || !existsSync(binary)) throw new Error('SPEC009_K6_BINARY_REQUIRED');
if (bounded && !manifest.boundedOptions) throw new Error('SPEC009_BOUNDED_SCALE_REQUIRED');

function appendOperationEvent(type, data) {
  const opsPath = join(manifest.runDirectory, 'operations.ndjson');
  let previous = '0'.repeat(64);
  if (existsSync(opsPath)) {
    const lines = readFileSync(opsPath, 'utf8')
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0);
    if (lines.length > 0) {
      previous = JSON.parse(lines[lines.length - 1]).digest;
    }
  }
  const payload = JSON.stringify({
    runId: manifest.runId,
    owner: manifest.owner,
    at: new Date().toISOString(),
    type,
    data,
  });
  const digest = hash(`${previous}|${payload}`);
  appendFileSync(opsPath, JSON.stringify({ previous, payload, digest }) + '\n', {
    encoding: 'utf8',
    mode: 0o600,
  });
}

function getProcessBirthStamp(pid) {
  if (process.platform === 'linux') {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      const rparen = stat.lastIndexOf(') ');
      if (rparen > 0) {
        const fields = stat.slice(rparen + 2).split(' ');
        if (fields.length > 19) return `linux:${fields[19]}`;
      }
    } catch {
      // Fallback if process exited immediately
    }
  }
  return `pid:${pid}:${Date.now()}`;
}

function takeClockBracket(originNs) {
  const beforeNs = process.hrtime.bigint() - originNs;
  const utcMs = Date.now();
  const afterNs = process.hrtime.bigint() - originNs;
  return {
    monoBeforeMs: Number(beforeNs) / 1e6,
    utcMs,
    monoAfterMs: Number(afterNs) / 1e6,
  };
}

function evaluateClockBrackets(brackets) {
  if (!Array.isArray(brackets) || brackets.length < 2) {
    return {
      accredited: false,
      jumped: false,
      regressed: false,
      uncertain: true,
      maxDriftMs: 0,
      maxReadWidthMs: 0,
      sampleCount: Array.isArray(brackets) ? brackets.length : 0,
      reason: 'CLOCK_WATCH_INSUFFICIENT_SAMPLES',
    };
  }
  let maxReadWidthMs = 0;
  let maxDriftMs = 0;
  let jumped = false;
  let regressed = false;
  let uncertain = false;
  const first = brackets[0];
  maxReadWidthMs = Math.max(maxReadWidthMs, first.monoAfterMs - first.monoBeforeMs);
  if (first.monoAfterMs - first.monoBeforeMs > MAX_READ_WIDTH_MS) uncertain = true;
  for (let i = 1; i < brackets.length; i++) {
    const prev = brackets[i - 1];
    const cur = brackets[i];
    const width = cur.monoAfterMs - cur.monoBeforeMs;
    if (width > maxReadWidthMs) maxReadWidthMs = width;
    if (width > MAX_READ_WIDTH_MS) uncertain = true;
    if (cur.utcMs < prev.utcMs) regressed = true;
    const monoMin = Math.max(0, cur.monoBeforeMs - first.monoAfterMs);
    const monoMax = Math.max(0, cur.monoAfterMs - first.monoBeforeMs);
    const utcDelta = cur.utcMs - first.utcMs;
    let drift = 0;
    if (utcDelta < monoMin) drift = monoMin - utcDelta;
    else if (utcDelta > monoMax) drift = utcDelta - monoMax;
    if (drift > maxDriftMs) maxDriftMs = drift;
    if (drift > MAX_ALLOWED_DRIFT_MS) jumped = true;
  }
  const accredited =
    !jumped && !regressed && !uncertain && maxDriftMs <= MAX_ALLOWED_DRIFT_MS;
  return {
    accredited,
    jumped,
    regressed,
    uncertain,
    maxDriftMs: Number(maxDriftMs.toFixed(3)),
    maxReadWidthMs: Number(maxReadWidthMs.toFixed(3)),
    maxAllowedDriftMs: MAX_ALLOWED_DRIFT_MS,
    maxAllowedReadWidthMs: MAX_READ_WIDTH_MS,
    sampleCount: brackets.length,
    retrospectiveTimestampAdjustment: false,
  };
}

const sessions = JSON.parse(readFileSync(manifest.sessionFile, 'utf8'));
const data = {
  ...manifest.runnerData,
  ...sessions.runnerData,
  runId: manifest.runId,
  origin: manifest.origin,
  apiBaseUrls: manifest.resources.apis.map((a) => `http://${a.host}:${a.port}`),
  instanceIds: manifest.resources.apis.map((a) => a.incarnation),
  actors: sessions.sessions
    .filter((s) => sessions.partitions.some((p) => p.actorOpaque === s.actorOpaque))
    .map((s) => ({
      ...s,
      slotIds: sessions.partitions.find((p) => p.actorOpaque === s.actorOpaque).slotIds,
    })),
  ...(bounded ? { boundedOptions: manifest.boundedOptions } : {}),
};
const dataPath = join(manifest.runDirectory, 'runner-data.private.json');
const rawPath = join(manifest.runDirectory, 'runner-console.ndjson');
const ledgerPath = join(manifest.runDirectory, 'ledger.ndjson');
const probePath = join(manifest.runDirectory, 'probes.ndjson');
const summaryPath = join(manifest.runDirectory, 'k6-summary.json');
const clockWatchPath = join(manifest.runDirectory, 'clock-watch.json');
const collectorMetricsPath = join(manifest.runDirectory, 'collector-metrics.json');
if (existsSync(rawPath) || existsSync(ledgerPath)) throw new Error('SPEC009_FRESH_RUN_REQUIRED');
writeFileSync(dataPath, JSON.stringify(data), { mode: 0o600 });
writeFileSync(rawPath, '', { mode: 0o600 });
writeFileSync(ledgerPath, '', { mode: 0o600 });

const executable = resolve(binary);
const executableDigest = hash(readFileSync(executable));
const supervisorIncarnation =
  process.env.SPEC009_SUPERVISOR_INCARNATION || `runner-supervisor-${manifest.runId}-${Date.now()}`;
const nodeExecutable = resolve(process.execPath);
const nodeDigest = hash(readFileSync(nodeExecutable));
appendOperationEvent('PROCESS_CREATED', {
  incarnation: supervisorIncarnation,
  kind: 'runner-supervisor',
  pid: process.pid,
  started: getProcessBirthStamp(process.pid),
  executable: nodeExecutable,
  executableDigest: nodeDigest,
});
const k6Incarnation = `k6-${manifest.runId}-${Date.now()}`;
appendOperationEvent('PROCESS_INTENT', {
  incarnation: k6Incarnation,
  kind: 'k6',
  executable,
  executableDigest,
});

const originNs = process.hrtime.bigint();
const brackets = [];
let watchTimer = null;
const runStartNs = process.hrtime.bigint();
let code;
let evidenceError;
let collectorFailed = false;
let collectorErrors = 0;
let droppedCollectorEvents = 0;
let eventsParsed = 0;
let eventsWritten = 0;
let probesWritten = 0;
let peakBufferedLines = 0;
let parseAndPersistMs = 0;
let rawLinesCount = 0;
let rawBytesWritten = 0;
let childProc = null;

const onSignal = (sig) => {
  if (childProc && !childProc.killed) {
    try {
      childProc.kill('SIGKILL');
    } catch {
      // ignore
    }
  }
  process.exitCode = sig === 'SIGINT' ? 130 : 143;
};
process.on('SIGINT', onSignal);
process.on('SIGTERM', onSignal);

try {
  brackets.push(takeClockBracket(originNs));
  watchTimer = setInterval(() => {
    brackets.push(takeClockBracket(originNs));
  }, clockWatchIntervalMs);

  code = await new Promise((done, reject) => {
    const child = spawn(
      executable,
      [
        'run',
        '--log-format',
        'raw',
        '--console-output',
        rawPath,
        '--summary-export',
        summaryPath,
        runner,
      ],
      { env: { ...process.env, SPEC009_RUN_DATA: dataPath }, stdio: ['ignore', 'pipe', 'pipe'] },
    );
    childProc = child;
    if (child.pid) {
      appendOperationEvent('PROCESS_CREATED', {
        incarnation: k6Incarnation,
        kind: 'k6',
        pid: child.pid,
        started: getProcessBirthStamp(child.pid),
        executable,
        executableDigest,
      });
    }
    let log = '';
    child.stdout.on('data', (chunk) => {
      log += chunk;
    });
    child.stderr.on('data', (chunk) => {
      log += chunk;
    });
    child.on('error', reject);
    child.on('close', (value, signal) => {
      writeFileSync(join(manifest.runDirectory, 'k6-execution.log'), log, { mode: 0o600 });
      done(value ?? (signal ? 128 : 1));
    });
  });
} finally {
  if (watchTimer) clearInterval(watchTimer);
  brackets.push(takeClockBracket(originNs));
  process.removeListener('SIGINT', onSignal);
  process.removeListener('SIGTERM', onSignal);

  const injected = process.env.SPEC009_CLOCK_WATCH_INJECT_BRACKETS_JSON;
  const effectiveBrackets = injected ? JSON.parse(injected) : brackets;
  const clockWatch = evaluateClockBrackets(effectiveBrackets);
  writeFileSync(clockWatchPath, JSON.stringify(clockWatch), { mode: 0o600 });

  const parseStartNs = process.hrtime.bigint();
  try {
    rawBytesWritten = existsSync(rawPath) ? statSync(rawPath).size : 0;
    const rawLines = readFileSync(rawPath, 'utf8')
      .split(/\r?\n/)
      .filter((l) => l.trim().length > 0);
    rawLinesCount = rawLines.length;
    peakBufferedLines = rawLines.length;
    if (collectorMode !== 'baseline') {
      // The raw console persists EMIT before dispatch even if FIN never arrives.
      // Normalize receipt keys to the very same SHA-256 used by PostgreSQL.
      for (let i = 0; i < rawLines.length; i++) {
        if (collectorFailAfter !== null && i >= collectorFailAfter) {
          collectorFailed = true;
          collectorErrors++;
          droppedCollectorEvents = rawLines.length - i;
          evidenceError = new Error('SPEC009_COLLECTOR_FAILED');
          break;
        }
        const event = JSON.parse(rawLines[i]);
        eventsParsed++;
        if (event.type === 'PROBE') {
          appendFileSync(probePath, JSON.stringify(event) + '\n', { mode: 0o600 });
          probesWritten++;
          continue;
        }
        if (!['EMIT', 'FIN'].includes(event.type) || event.attemptId?.runId !== manifest.runId) {
          collectorFailed = true;
          collectorErrors++;
          droppedCollectorEvents = rawLines.length - i;
          evidenceError = new Error('SPEC009_INVALID_RUNNER_EVENT');
          break;
        }
        if (event.idempotencyDigest) event.idempotencyDigest = hash(event.idempotencyDigest);
        if (event.receiptRef) event.receiptRef = hash(event.receiptRef);
        appendFileSync(ledgerPath, JSON.stringify(event) + '\n');
        eventsWritten++;
      }
    }
  } catch (err) {
    collectorFailed = true;
    collectorErrors++;
    evidenceError = err;
  } finally {
    parseAndPersistMs = Number(process.hrtime.bigint() - parseStartNs) / 1e6;
    const runDurationMs = Number(process.hrtime.bigint() - runStartNs) / 1e6;
    const effectiveDemandOpsPerSec =
      runDurationMs > 0 ? Number(((rawLinesCount / 2) / (runDurationMs / 1000)).toFixed(3)) : 0;
    const metrics = {
      mode: collectorMode,
      runDurationMs: Number(runDurationMs.toFixed(3)),
      rawBytesWritten,
      rawLines: rawLinesCount,
      eventsParsed,
      eventsWritten,
      probesWritten,
      peakBufferedLines,
      parseAndPersistMs: Number(parseAndPersistMs.toFixed(3)),
      collectorErrors,
      droppedCollectorEvents,
      collectorFailed,
      effectiveDemandOpsPerSec,
    };
    writeFileSync(collectorMetricsPath, JSON.stringify(metrics), { mode: 0o600 });
    writeFileSync(dataPath, '', { mode: 0o600 });
    if (existsSync(rawPath)) chmodSync(rawPath, 0o600);
  }
}
if (evidenceError) throw evidenceError;
if (code === 0 && !existsSync(summaryPath)) throw new Error('SPEC009_K6_SUMMARY_REQUIRED');
const k6 = existsSync(summaryPath) ? JSON.parse(readFileSync(summaryPath, 'utf8')) : null;
const summary = {
  status: code === 0 ? 'RUN_COMPLETED' : 'RUN_FAILED',
  engine: 'k6',
  exitCode: code,
  droppedIterations: Number(k6?.metrics?.dropped_iterations?.count ?? 0),
  boundedValidation: bounded > 0,
  claimsTargetCapacity: false,
  runner: resolve(runner),
  runnerSha256: hash(readFileSync(runner)),
  eventsWritten,
  summarySha256: existsSync(summaryPath) ? hash(readFileSync(summaryPath)) : null,
};
writeFileSync(join(manifest.runDirectory, 'runner-result.json'), JSON.stringify(summary), {
  mode: 0o600,
});
console.log(JSON.stringify(summary));
if (code !== 0) process.exitCode = 1;
