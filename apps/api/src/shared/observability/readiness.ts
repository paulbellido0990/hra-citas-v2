import type { Pool, PoolClient } from 'pg';
import { admissionForPool } from '../db/prisma.js';

type Flight = { stop: AbortController; result: Promise<boolean>; users: number };

async function checkPersistence(pool: Pool, signal: AbortSignal, deadlineMs: number) {
  return new Promise<boolean>((resolve) => {
    let lease: PoolClient | undefined;
    let terminal = false;
    function settle(ok: boolean) {
      if (terminal) return;
      terminal = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      if (lease) {
        lease.removeListener('error', abort);
        lease.release(!ok);
      }
      resolve(ok);
    }
    function abort() {
      settle(false);
    }
    const timer = setTimeout(abort, deadlineMs);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) {
      abort();
      return;
    }
    void (async () => {
      try {
        const client = await pool.connect();
        if (terminal) {
          client.release(true);
          return;
        }
        lease = client;
        lease.once('error', abort);
        for (const sql of [
          'BEGIN READ ONLY',
          "SET LOCAL statement_timeout = '1s'",
          'SELECT 1',
          'COMMIT',
        ]) {
          if (terminal) return;
          await client.query(sql);
        }
        settle(true);
      } catch {
        settle(false);
      }
    })();
  });
}

export function createReadinessProbe(pool: Pool, deadlineMs = 4_000) {
  let current: Flight | undefined;
  let closed = false;
  return {
    check(signal: AbortSignal): Promise<boolean> {
      if (closed || signal.aborted) return Promise.resolve(false);
      if (!current) {
        const stop = new AbortController();
        const flight = { stop, users: 0, result: Promise.resolve(false) };
        const managed = admissionForPool(pool);
        flight.result = (
          managed
            ? managed.resources.scope(
                'readiness',
                () => checkPersistence(pool, stop.signal, deadlineMs),
                { signal: stop.signal, deadline: performance.now() + deadlineMs },
              )
            : checkPersistence(pool, stop.signal, deadlineMs)
        ).finally(() => {
          if (current === flight) current = undefined;
        });
        current = flight;
      }
      const flight = current;
      flight.users += 1;
      return new Promise<boolean>((resolve) => {
        let done = false;
        function finish(ok: boolean) {
          if (done) return;
          done = true;
          signal.removeEventListener('abort', abort);
          flight.users -= 1;
          resolve(ok);
        }
        function abort() {
          finish(false);
          if (flight.users === 0) flight.stop.abort();
        }
        signal.addEventListener('abort', abort, { once: true });
        void flight.result.then(finish);
      });
    },
    async close() {
      closed = true;
      const flight = current;
      flight?.stop.abort();
      await flight?.result;
    },
  };
}
