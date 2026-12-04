import type { Client } from 'pg';
import { randomInt } from 'node:crypto';
import type { EventEmitter } from 'node:events';
import { AsyncLocalStorage } from 'node:async_hooks';

export type WorkClass = 'foreground' | 'background' | 'report' | 'independent' | 'readiness';
export interface BackendIdentity {
  pid: number;
  backendStart: string;
  applicationName: string;
}
export interface ResourceOptions {
  runId: string;
  instanceId: string;
  verifyClosed?: (identity: BackendIdentity) => Promise<boolean>;
}
interface ScopeOptions {
  backgroundPriority?: 'durable' | 'auxiliary';
  deadline?: number;
  signal?: AbortSignal;
  detached?: boolean;
}
type Tracker = {
  tokens: Set<WorkToken>;
  done: boolean;
  resolve?: () => void;
  capacityFailure?: boolean;
};
type Scope = ScopeOptions & { kind: WorkClass; http?: HttpWorkToken; tracker: Tracker };
type Waiter = {
  priority: number;
  deadline: number;
  resolve: (release: () => void) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  signal?: AbortSignal;
  abort: () => void;
};
export const sqlPartition = Object.freeze({
  foreground: 17,
  background: 1,
  report: 4,
  independent: 1,
  readiness: 1,
});
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
export class ResourceBusy extends Error {
  readonly code = 'RESOURCE_CAPACITY';
  constructor() {
    super('Resource admission unavailable.');
  }
}

class Gate {
  active = 0;
  readonly waiting: Waiter[] = [];
  private closed = false;
  constructor(
    private readonly maximum: number,
    private readonly queueMaximum: number,
  ) {}
  take(deadline: number, signal?: AbortSignal, priority = 0): Promise<() => void> {
    if (this.closed || signal?.aborted || performance.now() >= deadline)
      return Promise.reject(new ResourceBusy());
    if (this.active < this.maximum) {
      this.active++;
      return Promise.resolve(this.release());
    }
    if (this.waiting.length >= this.queueMaximum) return Promise.reject(new ResourceBusy());
    return new Promise((resolve, reject) => {
      const remove = () => {
        const index = this.waiting.indexOf(waiter);
        if (index >= 0) this.waiting.splice(index, 1);
        clearTimeout(waiter.timer);
        signal?.removeEventListener('abort', waiter.abort);
      };
      const waiter: Waiter = {
        priority,
        deadline,
        resolve: (release) => {
          remove();
          resolve(release);
        },
        reject: (error) => {
          remove();
          reject(error);
        },
        timer: setTimeout(
          () => waiter.reject(new ResourceBusy()),
          Math.max(0, deadline - performance.now()),
        ),
        signal,
        abort: () => waiter.reject(new ResourceBusy()),
      };
      const before = this.waiting.findIndex((entry) => entry.priority < priority);
      if (before < 0) this.waiting.push(waiter);
      else this.waiting.splice(before, 0, waiter);
      signal?.addEventListener('abort', waiter.abort, { once: true });
    });
  }
  private release() {
    let used = false;
    return () => {
      if (used) return;
      used = true;
      this.active--;
      while (this.waiting.length > 0) {
        const next = this.waiting[0]!;
        if (next.signal?.aborted || performance.now() >= next.deadline) {
          next.reject(new ResourceBusy());
          continue;
        }
        this.active++;
        next.resolve(this.release());
        break;
      }
    };
  }
  close() {
    this.closed = true;
    for (const waiter of [...this.waiting]) waiter.reject(new ResourceBusy());
  }
}

export class HttpWorkToken {
  private leases = 0;
  private ended = false;
  private released = false;
  constructor(private readonly release: () => void) {}
  attach() {
    if (this.released || this.ended) throw new ResourceBusy();
    this.leases++;
  }
  detach() {
    this.leases--;
    this.check();
  }
  finish() {
    this.ended = true;
    this.check();
  }
  private check() {
    if (this.ended && this.leases === 0 && !this.released) {
      this.released = true;
      this.release();
    }
  }
}

export class WorkToken {
  state: 'HELD' | 'CLEANUP_PENDING' | 'RECONCILED' = 'HELD';
  identity?: BackendIdentity;
  localClosed = false;
  readonly cleanup: Promise<void>;
  private resolve!: () => void;
  constructor(
    readonly kind: WorkClass,
    readonly deadline: number,
    private readonly release: () => void,
    private readonly finished: () => void,
  ) {
    this.cleanup = new Promise((resolve) => {
      this.resolve = resolve;
    });
  }
  complete() {
    if (this.state === 'RECONCILED') return;
    this.state = 'RECONCILED';
    this.release();
    this.finished();
    this.resolve();
  }
  pending(identity?: BackendIdentity) {
    if (this.state === 'RECONCILED') return;
    this.state = 'CLEANUP_PENDING';
    this.identity = identity;
  }
}

/** SQL permits account for work through confirmed cleanup. A local socket end
 * merely enables an independent proof; it never releases a discarded lease. */
export class NotificationLease {
  private sealed = false;
  private released = false;
  private readonly live = new Map<
    string,
    {
      ended: boolean;
      idle: boolean;
      inFlight: number;
      graceful: boolean;
      failed: boolean;
      remoteEnded: boolean;
      identity?: BackendIdentity;
    }
  >();
  constructor(
    readonly kind: 'pair' | 'recovery',
    private readonly release: () => void,
    private readonly reconcile: () => void,
  ) {}
  bind<T extends Client>(slot: 'R' | 'P' | 'recovery', client: T): T {
    if (
      this.sealed ||
      this.released ||
      this.live.has(slot) ||
      (this.kind === 'pair' ? slot === 'recovery' : slot !== 'recovery')
    )
      throw new ResourceBusy();
    const state = {
      ended: false,
      idle: true,
      inFlight: 0,
      graceful: false,
      failed: false,
      remoteEnded: false,
      identity: undefined as BackendIdentity | undefined,
    };
    this.live.set(slot, state);
    const connection = (
      client as unknown as { connection: EventEmitter & { stream: EventEmitter } }
    ).connection;
    connection.stream.once('end', () => {
      state.remoteEnded = true;
    });
    client.on('error', () => {
      state.failed = true;
    });
    connection.prependListener('readyForQuery', (message: { status: string }) => {
      state.idle = message.status === 'I';
      state.inFlight = Math.max(0, state.inFlight - 1);
    });
    const nativeQuery = client.query.bind(client);
    client.query = ((...args: unknown[]) => {
      state.inFlight++;
      try {
        return Reflect.apply(nativeQuery, client, args);
      } catch (error) {
        state.inFlight--;
        throw error;
      }
    }) as Client['query'];
    const nativeEnd = client.end.bind(client);
    client.end = ((...args: unknown[]) => {
      state.graceful = !state.ended && !state.failed && state.idle && state.inFlight === 0;
      return Reflect.apply(nativeEnd, client, args);
    }) as Client['end'];
    client.once('connect', () => {
      void client
        .query<BackendIdentity>(
          `SELECT pid,backend_start::text AS "backendStart",application_name AS "applicationName" FROM pg_stat_activity WHERE pid=pg_backend_pid()`,
        )
        .then(
          (result) => {
            state.identity = result.rows[0];
            if (state.ended) this.reconcile();
          },
          () => {},
        );
    });
    client.once('end', () => {
      state.ended = true;
      if (
        state.graceful &&
        !state.failed &&
        state.remoteEnded &&
        state.idle &&
        state.inFlight === 0
      ) {
        this.live.delete(slot);
        this.check();
      } else this.reconcile();
    });
    return client;
  }
  pendingCount() {
    return [...this.live.values()].filter((state) => state.ended).length;
  }
  hasPendingProof() {
    return [...this.live.values()].some((state) => state.ended && state.identity);
  }
  async reconcileClosed(verify: (identity: BackendIdentity) => Promise<boolean>) {
    for (const [slot, state] of [...this.live]) {
      if (!state.ended || !state.identity) continue;
      try {
        if (await verify(state.identity)) {
          this.live.delete(slot);
          this.check();
        }
      } catch {
        /* Keep dedicated ownership without proof. */
      }
    }
  }
  seal() {
    this.sealed = true;
    this.check();
  }
  private check() {
    if (this.sealed && this.live.size === 0 && !this.released) {
      this.released = true;
      this.release();
    }
  }
}

export class ResourceAdmission {
  private readonly storage = new AsyncLocalStorage<Scope>();
  private readonly http = new Gate(256, 128);
  private readonly gates: Record<WorkClass, Gate> = {
    foreground: new Gate(17, 256),
    background: new Gate(1, 16),
    report: new Gate(4, 4),
    independent: new Gate(1, 264),
    readiness: new Gate(1, 128),
  };
  private readonly tokens = new Set<WorkToken>();
  private readonly identities = new WeakMap<object, BackendIdentity>();
  private reconciling?: Promise<void>;
  private cleanupTimer?: ReturnType<typeof setTimeout>;
  private closed = false;
  private readonly notifications = { pair: 0, recovery: 0 };
  private readonly notificationLeases = new Set<NotificationLease>();
  constructor(readonly options: ResourceOptions) {
    if (process.env.NODE_ENV !== 'test' || !/^24\./.test(process.versions.node))
      throw new Error('Explicit Node24 TEST required for resource admission.');
    if (!uuid.test(options.runId) || !uuid.test(options.instanceId))
      throw new Error('Explicit resource run and boot incarnation required.');
  }
  snapshot() {
    return {
      notifications: { ...this.notifications },
      sql: Object.fromEntries(
        Object.entries(this.gates).map(([kind, gate]) => [kind, gate.active]),
      ) as Record<WorkClass, number>,
      http: { active: this.http.active, waiting: this.http.waiting.length },
      pendingCleanup:
        [...this.tokens].filter((token) => token.state === 'CLEANUP_PENDING').length +
        [...this.notificationLeases].reduce((count, lease) => count + lease.pendingCount(), 0),
    };
  }
  reserveNotification(kind: 'pair' | 'recovery'): NotificationLease {
    const scope = this.storage.getStore();
    if (
      this.closed ||
      scope?.kind === 'independent' ||
      [...(scope?.tracker.tokens ?? [])].some((token) => token.state === 'HELD') ||
      this.notifications[kind] !== 0
    )
      throw new ResourceBusy();
    scope?.http?.attach();
    this.notifications[kind] = kind === 'pair' ? 2 : 1;
    const lease = new NotificationLease(
      kind,
      () => {
        this.notifications[kind] = 0;
        this.notificationLeases.delete(lease);
        scope?.http?.detach();
      },
      () => {
        void this.reconcilePending();
      },
    );
    this.notificationLeases.add(lease);
    return lease;
  }
  async acquireHttp(options: ScopeOptions = {}) {
    const release = await this.http.take(
      Math.min(performance.now() + 100, options.deadline ?? Infinity),
      options.signal,
    );
    return new HttpWorkToken(release);
  }
  withHttp<T>(http: HttpWorkToken, work: () => T, options: ScopeOptions = {}): T {
    return this.storage.run(
      { kind: 'foreground', http, tracker: { tokens: new Set(), done: false }, ...options },
      work,
    );
  }
  scope<T>(kind: WorkClass, work: () => T, options: ScopeOptions = {}): T {
    const inherited = this.storage.getStore();
    if (inherited?.kind === 'independent' && kind !== 'independent')
      throw new Error('Independent control cannot acquire another resource class.');
    const current = options.detached ? undefined : inherited;
    return this.storage.run(
      {
        kind,
        backgroundPriority: options.backgroundPriority ?? current?.backgroundPriority,
        http: current?.http,
        tracker: current?.tracker ?? { tokens: new Set(), done: false },
        deadline: Math.min(options.deadline ?? Infinity, current?.deadline ?? Infinity),
        signal: options.signal ?? current?.signal,
      },
      work,
    );
  }
  track<T>(kind: WorkClass, work: () => Promise<T>, options: ScopeOptions = {}) {
    const tracker: Tracker = { tokens: new Set(), done: false };
    const cleanup = new Promise<void>((resolve) => {
      tracker.resolve = resolve;
    });
    let result: Promise<T>;
    try {
      result = Promise.resolve(
        this.storage.run(
          {
            kind,
            ...options,
            tracker,
            http: options.detached === false ? this.storage.getStore()?.http : undefined,
          },
          work,
        ),
      );
    } catch (error) {
      result = Promise.reject(error);
    }
    const done = () => {
      tracker.done = true;
      if (tracker.tokens.size === 0) tracker.resolve?.();
    };
    result = result.then(
      (value) => {
        done();
        return value;
      },
      (error) => {
        done();
        throw error;
      },
    );
    return { result, cleanup };
  }
  capacityFailed() {
    return this.storage.getStore()?.tracker.capacityFailure === true;
  }
  current() {
    return this.storage.getStore();
  }
  assertIndependentEntry() {
    if (
      [...(this.storage.getStore()?.tracker.tokens ?? [])].some((token) => token.state === 'HELD')
    )
      throw new Error('Independent control cannot be awaited while retaining a SQL lease.');
  }
  retainHttpWork(): () => void {
    const http = this.storage.getStore()?.http;
    if (!http) return () => {};
    http.attach();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      http.detach();
    };
  }
  async reserve(): Promise<WorkToken> {
    const scope = this.storage.getStore();
    const kind = scope?.kind ?? 'background';
    if ([...(scope?.tracker.tokens ?? [])].some((token) => token.state === 'HELD'))
      throw new Error('Nested SQL checkout is forbidden.');
    const deadline = Math.min(performance.now() + 1000, scope?.deadline ?? Infinity);
    let release: () => void;
    try {
      release = await this.gates[kind].take(
        deadline,
        scope?.signal,
        kind === 'background' && scope?.backgroundPriority !== 'auxiliary' ? 1 : 0,
      );
    } catch (error) {
      if (scope && error instanceof ResourceBusy) scope.tracker.capacityFailure = true;
      throw error;
    }
    if (scope?.signal?.aborted || performance.now() >= deadline) {
      release();
      if (scope) scope.tracker.capacityFailure = true;
      throw new ResourceBusy();
    }
    try {
      scope?.http?.attach();
    } catch (error) {
      release();
      throw error;
    }
    const token = new WorkToken(kind, deadline, release, () => {
      this.tokens.delete(token);
      scope?.http?.detach();
      scope?.tracker.tokens.delete(token);
      if (scope?.tracker.done && scope.tracker.tokens.size === 0) scope.tracker.resolve?.();
    });
    this.tokens.add(token);
    scope?.tracker.tokens.add(token);
    return token;
  }
  setIdentity(client: object, identity: BackendIdentity) {
    this.identities.set(client, identity);
  }
  identityOf(client: object) {
    const identity = this.identities.get(client);
    if (!identity) throw new Error('Full backend identity not established.');
    return identity;
  }
  async reconcilePending(): Promise<void> {
    if (this.reconciling) return this.reconciling;
    this.reconciling = (async () => {
      await new Promise<void>((resolve) => setImmediate(resolve));
      for (const token of [...this.tokens]) {
        if (
          token.state !== 'CLEANUP_PENDING' ||
          !token.localClosed ||
          !token.identity ||
          !this.options.verifyClosed
        )
          continue;
        try {
          if (await this.options.verifyClosed(token.identity)) token.complete();
        } catch {
          /* No proof: retain ownership. */
        }
      }
      if (this.options.verifyClosed)
        for (const lease of [...this.notificationLeases])
          await lease.reconcileClosed(this.options.verifyClosed);
    })().finally(() => {
      this.reconciling = undefined;
      if (
        !this.closed &&
        !this.cleanupTimer &&
        this.options.verifyClosed &&
        ([...this.tokens].some(
          (token) => token.state === 'CLEANUP_PENDING' && token.localClosed && token.identity,
        ) ||
          [...this.notificationLeases].some((lease) => lease.hasPendingProof()))
      ) {
        this.cleanupTimer = setTimeout(
          () => {
            this.cleanupTimer = undefined;
            void this.reconcilePending();
          },
          randomInt(250, 1001),
        );
        this.cleanupTimer.unref();
      }
    });
    return this.reconciling;
  }
  close() {
    this.closed = true;
    clearTimeout(this.cleanupTimer);
    this.cleanupTimer = undefined;
    this.http.close();
    for (const gate of Object.values(this.gates)) gate.close();
  }
}
