import { Client } from 'pg';

const url = new URL(process.env.DATABASE_URL ?? '');
if (
  process.env.NODE_ENV !== 'test' ||
  !process.env.SPEC007_TEST_RUN ||
  !['postgres:', 'postgresql:'].includes(url.protocol) ||
  !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
  !(
    url.port === '5433' ||
    (process.env.CI === 'true' &&
      process.env.NODE_ENV === 'test' &&
      url.username === 'hra_ci' &&
      (url.port === '5432' || url.port === '15432'))
  ) ||
  !/^\/hra_test_appointments_[a-f0-9]{32}$/.test(url.pathname) ||
  url.search !== ''
)
  throw new Error('Worker process requires an isolated TEST fixture.');

const client = new Client({ connectionString: url.href });
await client.connect();
const identity = await client.query<{ database: string; pid: number }>(
  'SELECT current_database() AS database, pg_backend_pid() AS pid',
);
if (identity.rows[0]?.database !== url.pathname.slice(1)) throw new Error('Wrong TEST database.');
process.send?.({ type: 'ready', ...identity.rows[0] });
let pending = Promise.resolve();
process.on('message', (message: { id: string; command: string }) => {
  pending = pending.then(async () => {
    try {
      const commands: Record<string, string> = {
        begin: 'BEGIN ISOLATION LEVEL READ COMMITTED',
        shared: 'SELECT pg_advisory_xact_lock_shared(17007,0)',
        exclusive: 'SELECT pg_advisory_xact_lock(17007,0)',
        xid: 'SELECT pg_current_xact_id()::text AS xid',
        commit: 'COMMIT',
        rollback: 'ROLLBACK',
      };
      if (!Object.hasOwn(commands, message.command)) throw new Error('Unknown TEST command.');
      const result = await client.query(commands[message.command]!);
      process.send?.({ id: message.id, rows: result.rows });
    } catch (error) {
      process.send?.({
        id: message.id,
        error: error instanceof Error ? error.message : 'TEST failure',
      });
    }
  });
});
process.on('disconnect', () => {
  void pending.finally(async () => {
    await client.end();
    process.exit(0);
  });
});
