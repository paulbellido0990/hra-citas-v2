import { parseEnv } from '../../src/config/env.js';
import { startServer } from '../../src/server.js';
import { createDatabaseContext } from '../../src/shared/db/prisma.js';
import { createLogger } from '../../src/shared/observability/logger.js';

const env = parseEnv(process.env);
const db = createDatabaseContext(env.DATABASE_URL);
const logger = createLogger({
  level: 'info',
  destination: {
    write: (line: string) => {
      if (process.connected) process.send?.({ type: 'LOG', line });
    },
  },
});
let quotaNow: Date | undefined;
let quotaAnchor = performance.now();
let quotaRuns = false;
let duplicateNextTurn = false;
const nativeFetch = globalThis.fetch;
globalThis.fetch = (async (url, init) => {
  if (!duplicateNextTurn || !String(url).endsWith('/internal/v1/ai/turn'))
    return nativeFetch(url, init);
  duplicateNextTurn = false;
  const original = nativeFetch(url, init);
  void original.then((response) => response.body?.cancel()).catch(() => undefined);
  const until = performance.now() + 1500;
  while (performance.now() < until) {
    const observation = await nativeFetch(`${env.AI_ASSISTANT_BASE_URL}/__harness/control`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    const state = (await observation.json()) as { fault_state: { request_captures?: unknown[] } };
    if (state.fault_state.request_captures?.length) break;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return nativeFetch(url, init);
}) as typeof fetch;
let loseQuotaCommitAck = false;
const originalTransaction = db.prisma.$transaction.bind(db.prisma);
db.prisma.$transaction = (async (...args: unknown[]) => {
  const result = (await Reflect.apply(originalTransaction, db.prisma, args)) as unknown;
  if (
    loseQuotaCommitAck &&
    result &&
    typeof result === 'object' &&
    'admitted' in result &&
    result.admitted === true
  ) {
    loseQuotaCommitAck = false;
    throw new Error('SYNTHETIC_QUOTA_COMMIT_ACK_LOST_AFTER_DURABLE_COMMIT');
  }
  return result;
}) as typeof db.prisma.$transaction;
const started = startServer({
  env,
  db,
  logger,
  chatbotQuotaClock: () =>
    quotaNow
      ? new Date(quotaNow.getTime() + (quotaRuns ? performance.now() - quotaAnchor : 0))
      : undefined,
});
let closing = false;
async function close() {
  if (closing) return;
  closing = true;
  try {
    await started.close();
    process.exit(0);
  } catch {
    process.exit(1);
  }
}
process.on('message', (message: unknown) => {
  const command = message as { type?: string; iso?: string; id?: string; running?: boolean };
  if (command.type === 'QUOTA_CLOCK' && command.iso && Number.isFinite(Date.parse(command.iso))) {
    quotaNow = new Date(command.iso);
    quotaAnchor = performance.now();
    quotaRuns = command.running === true;
    process.send?.({ type: 'CONTROL_ACK', id: command.id });
  }
  if (command.type === 'DUPLICATE_INTERNAL_TURN') {
    duplicateNextTurn = true;
    process.send?.({ type: 'CONTROL_ACK', id: command.id });
  }
  if (command.type === 'LOSE_QUOTA_COMMIT_ACK') {
    loseQuotaCommitAck = true;
    process.send?.({ type: 'CONTROL_ACK', id: command.id });
  }

  if (message && typeof message === 'object' && 'type' in message && message.type === 'STOP')
    void close();
});
process.once('disconnect', () => {
  void close();
});
process.once('SIGTERM', () => {
  void close();
});
