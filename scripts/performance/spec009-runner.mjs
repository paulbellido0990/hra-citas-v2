/* global process, console */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, appendFileSync, existsSync, chmodSync } from 'node:fs';
import { join, resolve } from 'node:path';

const manifest = JSON.parse(readFileSync(process.env.SPEC009_MANIFEST_FILE, 'utf8'));
const runner = process.env.SPEC009_RUNNER_FILE;
const binary = process.env.SPEC009_K6_BIN;
const bounded = Number(process.env.SPEC009_BOUNDED_ITERATIONS ?? 0);
const hash = (text) => createHash('sha256').update(text).digest('hex');
if (!binary || !existsSync(binary)) throw new Error('SPEC009_K6_BINARY_REQUIRED');
if (bounded && !manifest.boundedOptions) throw new Error('SPEC009_BOUNDED_SCALE_REQUIRED');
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
if (existsSync(rawPath) || existsSync(ledgerPath)) throw new Error('SPEC009_FRESH_RUN_REQUIRED');
writeFileSync(dataPath, JSON.stringify(data), { mode: 0o600 });
writeFileSync(rawPath, '', { mode: 0o600 });
writeFileSync(ledgerPath, '', { mode: 0o600 });
let code;
let evidenceError;
try {
  code = await new Promise((done, reject) => {
    const child = spawn(
      binary,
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
    let log = '';
    child.stdout.on('data', (chunk) => {
      log += chunk;
    });
    child.stderr.on('data', (chunk) => {
      log += chunk;
    });
    child.on('error', reject);
    child.on('close', (value) => {
      writeFileSync(join(manifest.runDirectory, 'k6-execution.log'), log, { mode: 0o600 });
      done(value);
    });
  });
} finally {
  // The raw console persists EMIT before dispatch even if FIN never arrives.
  // Normalize receipt keys to the very same SHA-256 used by PostgreSQL.
  for (const line of readFileSync(rawPath, 'utf8').split(/\r?\n/).filter(Boolean)) {
    const event = JSON.parse(line);
    if (event.type === 'PROBE') {
      appendFileSync(probePath, JSON.stringify(event) + '\n', { mode: 0o600 });
      continue;
    }
    if (!['EMIT', 'FIN'].includes(event.type) || event.attemptId?.runId !== manifest.runId) {
      evidenceError = new Error('SPEC009_INVALID_RUNNER_EVENT');
      break;
    }
    if (event.idempotencyDigest) event.idempotencyDigest = hash(event.idempotencyDigest);
    if (event.receiptRef) event.receiptRef = hash(event.receiptRef);
    appendFileSync(ledgerPath, JSON.stringify(event) + '\n');
  }
  writeFileSync(dataPath, '', { mode: 0o600 });
  chmodSync(rawPath, 0o600);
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
  eventsWritten: readFileSync(ledgerPath, 'utf8').split('\n').filter(Boolean).length,
  summarySha256: existsSync(summaryPath) ? hash(readFileSync(summaryPath)) : null,
};
writeFileSync(join(manifest.runDirectory, 'runner-result.json'), JSON.stringify(summary), {
  mode: 0o600,
});
console.log(JSON.stringify(summary));
if (code !== 0) process.exitCode = 1;
