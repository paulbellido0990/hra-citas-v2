import { randomUUID } from 'node:crypto';
import {
  cacheTtlMs,
  decodeCacheEnvelope,
  type CacheContext,
  type CacheEnvelope,
} from './cache-envelope.js';
import type { CacheFamily } from './cache-generations.js';
import { buildCacheKey } from './cache-key.js';

export interface CacheTransport {
  command(args: readonly string[], budgetMs?: number): Promise<unknown>;
}
/** One instance per request, created after receipt. Errors/misses never cause
 * a second remote GET, DEL, SET or publisher lock in the foreground. */
export class CacheReadAttempt {
  private attempted = false;
  private readonly deadline: number;
  constructor(
    private readonly redis: CacheTransport,
    budgetMs = 850,
  ) {
    if (!Number.isFinite(budgetMs) || budgetMs < 0 || budgetMs > 850)
      throw new Error('Invalid foreground Redis budget.');
    this.deadline = performance.now() + budgetMs;
  }
  async get(key: string, onError?: () => void) {
    if (this.attempted) return null;
    this.attempted = true;
    const remaining = Math.min(750, this.deadline - performance.now());
    if (remaining <= 0) return null;
    try {
      const value = await this.redis.command(['GET', key], remaining);
      return typeof value === 'string' || Buffer.isBuffer(value) ? value : null;
    } catch {
      onError?.();
      return null;
    }
  }
}

interface Recheck {
  vectorDigest: string;
  now: Date;
}
export interface Publication {
  key: string;
  lockKey: string;
  envelope: string;
  vectorDigest: string;
  validUntil: string;
  context: CacheContext;
  /** Return only after releasing the SQL lease. The admitted adapter must
   * cancel real SQL on signal/deadline and retain its WorkToken until cleanup. */
  recheck: (signal: AbortSignal, deadline: number) => Promise<Recheck>;
}
type Job = {
  publication?: Publication;
  envelope?: CacheEnvelope;
  key: string;
  token: string;
  deadline: number;
  controller: AbortController;
  timer: ReturnType<typeof setTimeout>;
};
interface PublisherOptions {
  redis: CacheTransport;
  script: string;
  runId: string;
  random?: () => number;
  onDiscarded?: (family?: CacheFamily) => void;
}

export class CachePublisher {
  private readonly jobs = new Set<Job>();
  private readonly queue: Job[] = [];
  private active?: Job;
  private closed = false;
  private readonly waiters = new Set<() => void>();
  constructor(private readonly options: PublisherOptions) {
    // Validate the run even before admitting the first auxiliary job.
    buildCacheKey(options.runId, 'specialties', 'a'.repeat(64), 'a'.repeat(64));
  }
  snapshot() {
    return { active: this.active ? 1 : 0, queued: this.queue.length, pending: this.jobs.size };
  }
  enqueue(publication: Publication): boolean {
    if (this.closed || this.jobs.size >= 16) {
      this.options.onDiscarded?.(publication.context.family);
      return false;
    }
    let envelope: CacheEnvelope | null;
    try {
      const origin = JSON.parse(publication.envelope) as { observedAt: string };
      envelope = decodeCacheEnvelope(
        publication.envelope,
        publication.context,
        new Date(origin.observedAt),
      );
      if (
        !envelope ||
        publication.vectorDigest !== envelope.vectorDigest ||
        publication.validUntil !== envelope.validUntil ||
        publication.key !==
          buildCacheKey(
            this.options.runId,
            envelope.family,
            envelope.vectorDigest,
            envelope.queryDigest,
          ) ||
        publication.lockKey !== publication.key + ':publish'
      )
        return false;
    } catch {
      return false;
    }
    return this.admit(
      publication.key,
      { ...publication, context: Object.freeze({ ...publication.context }) },
      envelope,
    );
  }
  enqueueDeletion(key: string): boolean {
    const prefix = `hra:spec009:${this.options.runId.toLowerCase()}:v1:`;
    if (
      !key.startsWith(prefix) ||
      !/^(specialties|rooms|offer):[a-f0-9]{64}:[a-f0-9]{64}$/.test(key.slice(prefix.length))
    )
      return false;
    return this.admit(key);
  }
  private admit(key: string, publication?: Publication, envelope?: CacheEnvelope): boolean {
    if (this.closed || this.jobs.size >= 16) return false;
    const controller = new AbortController(),
      deadline = performance.now() + 1250;
    const job: Job = {
      key,
      publication,
      envelope,
      token: randomUUID(),
      deadline,
      controller,
      timer: setTimeout(() => {
        controller.abort(new Error('CACHE_PUBLICATION_DEADLINE'));
        if (this.active !== job) this.finish(job);
      }, 1250),
    };
    this.jobs.add(job);
    this.queue.push(job);
    this.pump();
    return true;
  }
  private pump() {
    if (this.active) return;
    const job = this.queue.shift();
    if (!job) return;
    this.active = job;
    void this.run(job).finally(() => this.finish(job));
  }
  private async command(job: Job, args: string[]) {
    const remaining = Math.min(750, job.deadline - performance.now());
    if (remaining <= 0 || job.controller.signal.aborted)
      throw new Error('CACHE_PUBLICATION_DEADLINE');
    return this.options.redis.command(args, remaining);
  }
  private async run(job: Job) {
    let attemptedLock = false;
    const publication = job.publication;
    try {
      if (!publication) {
        await this.command(job, ['EVAL', this.options.script, '1', job.key, 'remove']);
        return;
      }
      attemptedLock = true;
      const locked = await this.command(job, [
        'EVAL',
        this.options.script,
        '1',
        publication.lockKey,
        'acquire',
        job.token,
      ]);
      if (locked !== 1 || job.controller.signal.aborted) {
        this.options.onDiscarded?.(publication.context.family);
        return;
      }
      const checkedAt = performance.now();
      const current = await publication.recheck(job.controller.signal, job.deadline);
      if (
        job.controller.signal.aborted ||
        current.vectorDigest !== publication.vectorDigest ||
        !Number.isFinite(current.now.getTime())
      ) {
        this.options.onDiscarded?.(publication.context.family);
        return;
      }
      const envelope = job.envelope!;
      const now = current.now.getTime() + (performance.now() - checkedAt);
      if (now < Date.parse(envelope.observedAt)) {
        this.options.onDiscarded?.(publication.context.family);
        return;
      }
      const expiration = Math.min(
        Date.parse(envelope.validUntil),
        Date.parse(envelope.observedAt) +
          cacheTtlMs(
            envelope.family,
            envelope.payload.items.length === 0,
            (this.options.random ?? Math.random)(),
          ),
      );
      const ttl = Math.floor(expiration - now);
      if (ttl <= 0) {
        this.options.onDiscarded?.(publication.context.family);
        return;
      }
      const published = await this.command(job, [
        'EVAL',
        this.options.script,
        '2',
        publication.lockKey,
        publication.key,
        'publish',
        job.token,
        publication.envelope,
        String(ttl),
      ]);
      if (published !== 1) this.options.onDiscarded?.(publication.context.family);
    } catch {
      /* Auxiliary failure is a discarded publication, never a read result. */
      if (publication) this.options.onDiscarded?.(publication.context.family);
    } finally {
      if (
        publication &&
        attemptedLock &&
        performance.now() < job.deadline &&
        !job.controller.signal.aborted
      ) {
        try {
          await this.command(job, [
            'EVAL',
            this.options.script,
            '1',
            publication.lockKey,
            'release',
            job.token,
          ]);
        } catch {
          /* Token lock expires without renewal. */
        }
      }
    }
  }
  private finish(job: Job) {
    clearTimeout(job.timer);
    this.jobs.delete(job);
    const index = this.queue.indexOf(job);
    if (index >= 0) this.queue.splice(index, 1);
    if (this.active === job) this.active = undefined;
    this.pump();
    if (this.jobs.size === 0) for (const done of this.waiters) done();
  }
  drain(): Promise<void> {
    if (this.jobs.size === 0) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        this.waiters.delete(done);
        resolve();
      };
      this.waiters.add(done);
    });
  }
  discard() {
    for (const job of [...this.jobs]) {
      job.controller.abort(new Error('CACHE_PUBLISHER_CLOSED'));
      if (this.active !== job) this.finish(job);
    }
  }
  async close() {
    this.closed = true;
    this.discard();
    await this.drain();
  }
}
