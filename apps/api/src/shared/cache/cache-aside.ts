import { HttpError } from '../http/errors.js';
import { Prisma } from '../../generated/prisma/client.js';
import type { DatabaseContext } from '../db/prisma.js';
import { ResourceBusy } from '../db/resource-admission.js';
import { withSqlAccountingStage, type SqlQueryObserver } from '../db/query-observer.js';
import type { CachePerformanceRecorder } from '../observability/cache-performance.js';
import { CacheHealth } from './cache-health.js';
import { CacheCoalescer } from './cache-coalescer.js';
import {
  cacheTtlMs,
  decodeCacheEnvelope,
  encodeCacheEnvelope,
  type CacheContext,
} from './cache-envelope.js';
import { readCacheGenerationVector, type CacheFamily } from './cache-generations.js';
import { buildCacheKey, canonicalCacheQuery } from './cache-key.js';
import { CachePublisher, CacheReadAttempt } from './cache-publisher.js';
import type { RedisRuntime } from './redis-runtime.js';

interface Reader<T> {
  family: CacheFamily;
  query: { limit?: number; cursor?: string; search?: string };
  authorize: (tx: Prisma.TransactionClient) => Promise<void>;
  /** Uses the domain's existing anchor/predicate rules before GET. */
  scope: (tx: Prisma.TransactionClient) => Promise<string | null>;
  load: (tx: Prisma.TransactionClient, now?: Date) => Promise<T>;
  project?: (value: T) => unknown;
  restore?: (payload: unknown, now: Date, validUntil: Date) => T;
  boundary?: (value: T) => Date | null;
}
interface Gate {
  context: CacheContext;
  now: Date;
  monotonic: number;
}
interface Source<T> {
  value: T;
  gate: Gate | null;
  envelope: string | null;
}

/** Redis shares only validated institutional projections. Each caller retains
 * its own primary gate and final authorization, including coalesced followers. */
export class CacheAside {
  private readonly origins = new CacheCoalescer();
  private readonly publisher: CachePublisher;
  private readonly health: CacheHealth;
  private closed = false;
  constructor(
    private readonly db: DatabaseContext,
    private readonly redis: RedisRuntime,
    private readonly runId: string,
    script: string,
    private readonly observer?: SqlQueryObserver,
    private readonly performance?: CachePerformanceRecorder,
  ) {
    if (!db.resources) throw new Error('Managed SQL admission required for shared cache');
    this.publisher = new CachePublisher({
      redis,
      runId,
      script,
      onDiscarded: (family) => {
        this.observer?.recordPublishDiscarded();
        if (family) this.performance?.recordCache(family, 'publishDropped');
      },
    });
    this.health = new CacheHealth({
      probe: () => redis.probe(),
      ready: () => redis.snapshot().ready === 5,
      renew: (signal) => this.renew(signal),
      discard: () => {
        this.publisher.discard();
        redis.suspendData();
      },
    });
    redis.observeFailure(() => this.health.fail());
    void redis.start().catch(() => this.health.fail());
    this.health.start();
  }
  private async renew(signal: AbortSignal) {
    const work = this.db.resources!.track(
      'background',
      () =>
        this.db.prisma.$transaction(
          async (tx) => {
            const own = await tx.hraEstablishment.findUnique({
              where: { singletonKey: 1 },
              select: { id: true },
            });
            if (
              !own ||
              !(await readCacheGenerationVector(
                (statement) => tx.$queryRaw(statement),
                own.id,
                'all',
              ))
            )
              throw new Error('CACHE_RENEWAL_UNAVAILABLE');
          },
          {
            isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead,
            maxWait: 1000,
            timeout: 1000,
          },
        ),
      { signal, deadline: performance.now() + 1000 },
    );
    try {
      await work.result;
    } finally {
      await work.cleanup;
    }
  }
  private uncached<T>(reader: Reader<T>): Promise<T> {
    if (this.closed) throw new ResourceBusy();
    return this.db.prisma.$transaction(async (tx) => {
      await reader.authorize(tx);
      // Original canonical SQL read, without publishing a payload/vector pair.
      // READ COMMITTED retains its existing authorization and decision point.
      return reader.load(tx);
    });
  }
  private async gate<T>(
    tx: Prisma.TransactionClient,
    reader: Reader<T>,
    establishmentId: string,
  ): Promise<Gate | null> {
    const vector = await withSqlAccountingStage('CACHE_VECTOR', () =>
      readCacheGenerationVector(
        (statement) => tx.$queryRaw(statement),
        establishmentId,
        reader.family,
      ),
    );
    if (!vector) return null;
    const query = canonicalCacheQuery(
      reader.family,
      establishmentId,
      {
        ...reader.query,
        limit: reader.query.limit === undefined ? undefined : String(reader.query.limit),
      },
      true,
    );
    if (!query.eligible) return null;
    const monotonic = performance.now();
    const [clock] = await withSqlAccountingStage(
      'CACHE_GATE',
      () => tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`,
    );
    if (!clock || !Number.isFinite(clock.now.getTime())) return null;
    return { context: { ...query, vectorDigest: vector.digest }, now: clock.now, monotonic };
  }
  private now(gate: Gate) {
    return new Date(gate.now.getTime() + performance.now() - gate.monotonic);
  }
  private key(gate: Gate) {
    return buildCacheKey(
      this.runId,
      gate.context.family,
      gate.context.vectorDigest,
      gate.context.queryDigest,
    );
  }
  private async source<T>(
    tx: Prisma.TransactionClient,
    reader: Reader<T>,
    gate: Gate | null,
  ): Promise<Source<T>> {
    const value = await withSqlAccountingStage('CACHE_PAYLOAD', () =>
      reader.load(tx, gate ? this.now(gate) : undefined),
    );
    if (!gate) return { value, gate, envelope: null };
    const empty =
      !!value &&
      typeof value === 'object' &&
      'items' in value &&
      Array.isArray(value.items) &&
      value.items.length === 0;
    const boundary = reader.boundary?.(value);
    if (reader.boundary && !boundary) return { value, gate, envelope: null };
    const observedAt = gate.now.toISOString(),
      validUntil = new Date(
        Math.min(
          gate.now.getTime() + cacheTtlMs(reader.family, empty),
          boundary?.getTime() ?? Infinity,
        ),
      ).toISOString();
    return {
      value,
      gate,
      envelope: encodeCacheEnvelope(
        gate.context,
        reader.project ? reader.project(value) : value,
        observedAt,
        validUntil,
      ),
    };
  }
  private async snapshot<T>(reader: Reader<T>) {
    return this.db.prisma.$transaction(
      async (tx) => {
        await reader.authorize(tx);
        const scope = await reader.scope(tx);
        return this.source(tx, reader, scope ? await this.gate(tx, reader, scope) : null);
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
  }
  async read<T>(reader: Reader<T>): Promise<T> {
    try {
      try {
        return await this.readOwned(reader);
      } catch (error) {
        const object = (value: unknown): Record<string, unknown> =>
          value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
        const failure = object(error),
          meta = object(failure.meta),
          cause = object(object(meta.driverAdapterError).cause);
        if (
          failure.code !== 'P2034' &&
          failure.code !== '40001' &&
          meta.code !== '40001' &&
          cause.originalCode !== '40001'
        )
          throw error;
        // An aborted read snapshot publishes nothing. Execute the original
        // authorized SQL read once, without a cached candidate or Redis retry.
        return await this.uncached(reader);
      }
    } catch (error) {
      if (error instanceof Error && error.message === 'CACHE_ORIGIN_SATURATED')
        throw new ResourceBusy();
      throw error;
    }
  }
  private isExpiredEnvelope(raw: string | Buffer, expected: CacheContext): boolean {
    try {
      const text =
        typeof raw === 'string' ? raw : new TextDecoder('utf-8', { fatal: true }).decode(raw);
      const parsed = JSON.parse(text) as { observedAt?: unknown };
      if (typeof parsed?.observedAt !== 'string') return false;
      const observedAt = new Date(parsed.observedAt);
      if (!Number.isFinite(observedAt.getTime())) return false;
      return decodeCacheEnvelope(raw, expected, observedAt) !== null;
    } catch {
      return false;
    }
  }
  private async readOwned<T>(reader: Reader<T>): Promise<T> {
    if (this.closed) throw new ResourceBusy();
    const readStart = performance.now();
    if (!this.health.usable) {
      this.performance?.recordCache(reader.family, 'fallback');
      return this.uncached(reader);
    }
    // Starts after HTTP receipt, on the primary. Leases/locks are returned
    // before any network wait. Missing technical rows bypass cache safely.
    const initial = await this.db.prisma.$transaction(async (tx) => {
      await withSqlAccountingStage('AUTH_INITIAL', () => reader.authorize(tx));
      const scope = await withSqlAccountingStage('CACHE_GATE', () => reader.scope(tx));
      return scope ? this.gate(tx, reader, scope) : null;
    });
    if (!initial) return (await this.snapshot(reader)).value;
    this.performance?.recordCache(reader.family, 'eligible');
    if (!this.health.usable) {
      this.performance?.recordCache(reader.family, 'fallback');
      return this.uncached(reader);
    }
    const getStart = performance.now();
    const elapsedBeforeGet = getStart - readStart;
    const foregroundRedisBudgetMs = Math.max(1, Math.min(600, 750 - elapsedBeforeGet));
    let redisErrored = false;
    const raw = await new CacheReadAttempt(this.redis, foregroundRedisBudgetMs).get(
      this.key(initial),
      () => {
        redisErrored = true;
      },
    );
    this.performance?.recordRedisLatency(reader.family, performance.now() - getStart);
    if (redisErrored) this.performance?.recordCache(reader.family, 'redisError');
    // A failed transport has already discarded publication and marked this
    // instance degraded. Re-enter the original authorized SQL path; a fresh
    // cache candidate and its extra generation/final transactions are unused.
    if (!this.health.usable) {
      this.performance?.recordCache(reader.family, 'fallback');
      return this.uncached(reader);
    }
    let envelope = decodeCacheEnvelope(raw, initial.context, this.now(initial));
    const hadRedisCandidate = raw !== null && envelope !== null;
    if (raw === null) {
      this.performance?.recordCache(reader.family, 'miss');
    } else if (!envelope) {
      this.performance?.recordCache(
        reader.family,
        this.isExpiredEnvelope(raw, initial.context) ? 'expired' : 'corrupt',
      );
      this.publisher.enqueueDeletion(this.key(initial));
    }
    let origin: Source<T> | undefined;
    if (!envelope) {
      try {
        origin = await this.origins.load(this.key(initial), () => this.snapshot(reader));
      } catch (error) {
        if (error instanceof Error && error.message === 'CACHE_ORIGIN_SATURATED')
          throw new ResourceBusy();
        if (error instanceof HttpError && [401, 403].includes(error.statusCode))
          origin = await this.origins.loadOwn(() => this.snapshot(reader));
        else throw error;
      }
      if (origin.gate && origin.envelope)
        envelope = decodeCacheEnvelope(origin.envelope, origin.gate.context, this.now(origin.gate));
    }
    // Final transaction is caller-specific. A shared result never shares access
    // authority; revoked session/role/grant/MFA cannot inherit another reader.
    let final = await this.db.prisma.$transaction(
      async (tx) => {
        await withSqlAccountingStage('AUTH_FINAL', () => reader.authorize(tx));
        const scope = await withSqlAccountingStage('CACHE_GATE', () => reader.scope(tx));
        const current = scope ? await this.gate(tx, reader, scope) : null;
        const accepted =
          current && envelope
            ? decodeCacheEnvelope(JSON.stringify(envelope), current.context, this.now(current))
            : null;
        if (accepted)
          return {
            value: reader.restore
              ? reader.restore(accepted.payload, this.now(current!), new Date(accepted.validUntil))
              : (accepted.payload as T),
            publication: origin,
            acceptedUntil: Date.parse(accepted.validUntil),
            gate: current,
            acceptedFromRedis: hadRedisCandidate && !origin,
          };
        if (hadRedisCandidate && !origin) {
          if (current && current.context.vectorDigest !== initial.context.vectorDigest) {
            this.performance?.recordCache(reader.family, 'invalidation');
          } else {
            this.performance?.recordCache(reader.family, 'expired');
          }
        }
        const source = await this.source(tx, reader, current);
        return { value: source.value, publication: source, acceptedFromRedis: false };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    );
    // A cache candidate can expire during COMMIT/lease cleanup. Recheck its
    // primary clock plus elapsed monotonic time after the lease is returned.
    if (
      final.acceptedUntil &&
      final.gate &&
      this.now(final.gate).getTime() >= final.acceptedUntil
    ) {
      if (final.acceptedFromRedis) this.performance?.recordCache(reader.family, 'expired');
      const fresh = await this.snapshot(reader);
      final = { value: fresh.value, publication: fresh, acceptedFromRedis: false };
    } else if (final.acceptedFromRedis) {
      this.performance?.recordCache(reader.family, 'validHit');
    }
    const publication = final.publication;
    if (this.health.usable && publication?.gate && publication.envelope)
      this.publish(publication.gate, publication.envelope);
    return final.value;
  }
  private publish(gate: Gate, envelope: string) {
    const key = this.key(gate);
    this.publisher.enqueue({
      key,
      lockKey: key + ':publish',
      envelope,
      context: gate.context,
      vectorDigest: gate.context.vectorDigest,
      validUntil: (JSON.parse(envelope) as { validUntil: string }).validUntil,
      recheck: async (signal, deadline) => {
        const work = this.db.resources!.track(
          'background',
          () =>
            this.db.prisma.$transaction(async (tx) => {
              const vector = await withSqlAccountingStage('CACHE_RECHECK', () =>
                readCacheGenerationVector(
                  (statement) => tx.$queryRaw(statement),
                  gate.context.establishmentId,
                  gate.context.family,
                ),
              );
              const [clock] = await withSqlAccountingStage(
                'CACHE_RECHECK',
                () => tx.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`,
              );
              if (!vector || !clock) throw new Error('CACHE_RECHECK_UNAVAILABLE');
              return { vectorDigest: vector.digest, now: clock.now };
            }),
          { signal, deadline, backgroundPriority: 'auxiliary' },
        );
        try {
          return await work.result;
        } finally {
          await work.cleanup;
        }
      },
    });
  }
  drainPublications() {
    return this.publisher.drain();
  }
  snapshotResources() {
    return {
      health: this.health.snapshot(),
      origin: this.origins.snapshot(),
      publication: this.publisher.snapshot(),
      redis: this.redis.snapshot(),
    };
  }
  async close() {
    this.closed = true;
    this.health.stop();
    await Promise.all([this.publisher.close(), this.redis.close()]);
    await this.health.drain();
  }
}
