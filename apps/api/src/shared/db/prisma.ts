import { PrismaPg } from '@prisma/adapter-pg';
import { Pool, type PoolClient } from 'pg';
import type { EventEmitter } from 'node:events';
import { randomUUID } from 'node:crypto';
import { getEnv } from '../../config/env.js';
import { PrismaClient } from '../../generated/prisma/client.js';
import { createLogger } from '../observability/logger.js';
import {
  ResourceAdmission,
  ResourceBusy,
  type ResourceOptions,
  type BackendIdentity,
} from './resource-admission.js';
import { IndependentChannel } from './independent-channel.js';
import { currentSqlAccountingStage, type SqlQueryObserver } from './query-observer.js';

const poolLogger = createLogger();

export interface DatabaseContext {
  pool: Pool;
  prisma: PrismaClient;
  resources?: ResourceAdmission;
  independent?: IndependentChannel;
  observer?: SqlQueryObserver;
  disconnect: () => Promise<void>;
}

const managedPools = new WeakMap<
  Pool,
  { resources: ResourceAdmission; independent: IndependentChannel }
>();
const managedPrisma = new WeakMap<
  PrismaClient,
  { resources: ResourceAdmission; independent: IndependentChannel }
>();
export const admissionForPool = (pool: Pool) => managedPools.get(pool);
export const admissionForPrisma = (prisma: PrismaClient) => managedPrisma.get(prisma);

function managePool(pool: Pool, resources: ResourceAdmission, observer?: SqlQueryObserver) {
  const nativeConnect = pool.connect.bind(pool);
  const metadata = new WeakMap<
    PoolClient,
    {
      status: string;
      inFlight: number;
      ended: boolean;
      identity?: BackendIdentity;
      identifying?: Promise<void>;
    }
  >();
  function prepareClient(client: PoolClient) {
    let state = metadata.get(client);
    if (!state) {
      state = { status: 'I', inFlight: 0, ended: false };
      metadata.set(client, state);
      const connection = (client as unknown as { connection: EventEmitter }).connection;
      const current = state;
      connection.prependListener('readyForQuery', (message: { status: string }) => {
        current.status = message.status;
        current.inFlight = Math.max(0, current.inFlight - 1);
      });
      const rawQuery = client.query.bind(client);
      client.query = ((...args: unknown[]) => {
        current.inFlight++;
        const started = observer ? performance.now() : 0;
        const stage = observer ? currentSqlAccountingStage() : undefined;
        try {
          const result = Reflect.apply(rawQuery, client, args);
          if (observer) {
            if (result && typeof (result as Promise<unknown>).then === 'function') {
              void (result as Promise<unknown>).then(
                () => {
                  observer.observeQuery(
                    client,
                    args[0],
                    performance.now() - started,
                    undefined,
                    stage,
                  );
                },
                (err: unknown) => {
                  observer.observeQuery(client, args[0], performance.now() - started, err, stage);
                },
              );
            } else {
              observer.observeQuery(client, args[0], performance.now() - started, undefined, stage);
            }
          }
          return result;
        } catch (error) {
          current.inFlight--;
          observer?.observeQuery(client, args[0], performance.now() - started, error, stage);
          throw error;
        }
      }) as PoolClient['query'];
      client.once('end', () => {
        current.ended = true;
      });
      client.on('error', () => {});
    }
    if (!state.identity) {
      state.identifying ??= client
        .query<BackendIdentity>(
          `SELECT pid,backend_start::text AS "backendStart",application_name AS "applicationName" FROM pg_stat_activity WHERE pid=pg_backend_pid()`,
        )
        .then((result) => {
          const identity = result.rows[0];
          if (!identity) throw new Error('Backend identity absent.');
          state.identity = identity;
          resources.setIdentity(client, identity);
        });
      void state.identifying.catch(() => {});
    }
    return state;
  }
  pool.on('connect', (client) => {
    prepareClient(client);
  });
  async function checkout(): Promise<PoolClient> {
    const checkoutStart = observer ? performance.now() : 0;
    const scope = resources.current();
    const unavailable = () => {
      if (scope) scope.tracker.capacityFailure = true;
      return new ResourceBusy();
    };
    const token = await resources.reserve();
    if (scope?.signal?.aborted || performance.now() >= token.deadline) {
      token.complete();
      throw unavailable();
    }
    return new Promise<PoolClient>((resolve, reject) => {
      let client: PoolClient | undefined,
        returned = false,
        discarded = false,
        terminal = false;
      const finish = (error?: unknown) => {
        if (terminal) return;
        terminal = true;
        clearTimeout(timer);
        if (observer) observer.observeCheckout(performance.now() - checkoutStart);
        if (error) reject(error);
        else resolve(client!);
      };
      const discard = () => {
        if (client && !returned) {
          discarded = true;
          client.release(true);
        } else if (!client) token.pending();
      };
      const abort = () => {
        discard();
        finish(unavailable());
      };
      const timer = setTimeout(abort, Math.max(0, token.deadline - performance.now()));
      scope?.signal?.addEventListener('abort', abort, { once: true });
      void nativeConnect().then(
        async (acquired) => {
          client = acquired;
          const state = prepareClient(client);
          const rawRelease = client.release.bind(client);
          const current = state;
          void current.identifying?.then(
            () => {
              token.identity = current.identity;
              if (token.state === 'CLEANUP_PENDING') void resources.reconcilePending();
            },
            () => {},
          );
          client.release = (error?: Error | boolean) => {
            if (returned) {
              // pg-pool/Prisma still performs its own callback cleanup after
              // administrative cancellation. Never return the physical lease
              // twice, and retain the original token until remote closure.
              if (discarded) return;
              throw new Error('SQL lease already returned.');
            }
            returned = true;
            scope?.signal?.removeEventListener('abort', abort);
            if (error || current.status !== 'I' || current.inFlight > 0 || current.ended) {
              token.pending(current.identity);
              token.localClosed = current.ended;
              client!.once('end', () => {
                token.localClosed = true;
                void resources.reconcilePending();
              });
              rawRelease(error || true);
              if (current.ended) void resources.reconcilePending();
            } else {
              rawRelease();
              token.complete();
            }
          };
          if (terminal || scope?.signal?.aborted) {
            client.release(true);
            return;
          }
          try {
            await current.identifying;
            if (terminal) return;
            if (performance.now() >= token.deadline) {
              abort();
              return;
            }
            token.identity = current.identity;
            finish();
          } catch {
            discard();
            finish(unavailable());
          }
        },
        () => {
          scope?.signal?.removeEventListener('abort', abort);
          token.pending();
          // No application SQL began. Physical checkout failure is service
          // unavailability; the unproven lease remains charged, including
          // when Prisma wraps this error before the HTTP boundary.
          finish(unavailable());
        },
      );
    });
  }
  const connect = (
    callback?: (
      error: Error | undefined,
      client?: PoolClient,
      release?: (error?: Error | boolean) => void,
    ) => void,
  ) => {
    const result = checkout();
    if (callback) {
      void result.then(
        (client) => callback(undefined, client, client.release),
        (error) => callback(error),
      );
      return;
    }
    return result;
  };
  pool.connect = connect as Pool['connect'];
}

export function createDatabaseContext(
  connectionString: string,
  options: { resources?: ResourceOptions; observer?: SqlQueryObserver } = {},
): DatabaseContext {
  const resourceOptions =
    options.resources ??
    (process.env.SPEC009_RUN_ID
      ? {
          runId: process.env.SPEC009_RUN_ID,
          instanceId: process.env.SPEC009_INSTANCE_ID ?? randomUUID(),
        }
      : undefined);
  if (resourceOptions) {
    const target = new URL(connectionString);
    if (
      !['postgres:', 'postgresql:'].includes(target.protocol) ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(target.hostname) ||
      target.pathname !== `/hra_test_spec009_${resourceOptions.runId.replaceAll('-', '')}` ||
      Number(target.port) < 49152 ||
      Number(target.port) > 65535 ||
      target.search ||
      target.hash
    )
      throw new Error('Exclusive TEST database scope required before pool creation.');
  }
  const resources = resourceOptions ? new ResourceAdmission(resourceOptions) : undefined;
  const pool = new Pool({
    connectionString,
    connectionTimeoutMillis: 1_000,
    ...(resources
      ? { max: 24, application_name: `spec009-pool:${resources.options.instanceId}` }
      : {}),
  });
  if (resources) managePool(pool, resources, options.observer);
  // Readiness can release a client into the pool before Prisma connects.
  pool.on('error', () => {
    poolLogger.warn({ event: 'pg_idle_client_error' }, 'Se perdió un cliente ocioso del pool.');
  });
  const adapter = new PrismaPg(pool);
  const prisma = new PrismaClient({ adapter });
  const independent = resources
    ? new IndependentChannel({
        beforeEnqueue: () => resources.assertIndependentEntry(),
        retainOwner: () => resources.retainHttpWork(),
        execute: (work, deadline, signal) =>
          resources.track('independent', work, { deadline, signal }),
      })
    : undefined;
  if (resources && independent) {
    managedPools.set(pool, { resources, independent });
    managedPrisma.set(prisma, { resources, independent });
  }

  return {
    pool,
    prisma,
    resources,
    independent,
    observer: options.observer,
    disconnect: async () => {
      resources?.close();
      await independent?.close();
      await prisma.$disconnect();
      await pool.end();
    },
  };
}

let sharedContext: DatabaseContext | null = null;

export function getDatabaseContext(): DatabaseContext {
  if (!sharedContext) {
    const env = getEnv();
    sharedContext = createDatabaseContext(env.DATABASE_URL);
  }
  return sharedContext;
}

export function getPrisma(): PrismaClient {
  return getDatabaseContext().prisma;
}

export function getPgPool(): Pool {
  return getDatabaseContext().pool;
}

export async function disconnectDatabase(): Promise<void> {
  if (sharedContext) {
    const current = sharedContext;
    sharedContext = null;
    await current.disconnect();
  }
}
