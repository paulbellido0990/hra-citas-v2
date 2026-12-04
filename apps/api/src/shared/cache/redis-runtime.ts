import { RedisClient } from '@redis/client';

// Compile the official command surface once. createClient(options) keys its
// factory cache by every option, so distinct slot names would rebuild it while
// earlier slots already have their 250ms connection deadline running.
const configuredClient = RedisClient.factory({ RESP: 3 });

function createRuntimeClient(url: string, name: string) {
  return configuredClient({
    url,
    name,
    socket: { connectTimeout: 250, reconnectStrategy: false },
    disableOfflineQueue: true,
    commandsQueueMaxLength: 64,
    maintNotifications: 'disabled',
  });
}
type Client = ReturnType<typeof createRuntimeClient>;
type Job = {
  args: string[];
  deadline: number;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  done: boolean;
};
type Slot = {
  index: number;
  client?: Client;
  ready: boolean;
  connecting?: Promise<void>;
  reconnect?: ReturnType<typeof setTimeout>;
  active: Set<Job>;
  waiting: Job[];
};
interface RuntimeOptions {
  url: string;
  runId: string;
  owner: string;
  random?: () => number;
  onFailure?: (reason: string) => void;
}
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Four bounded data sockets plus one independent probe. The request path
 * never connects or retries: reconnects belong solely to the slot supervisor. */
export class RedisRuntime {
  private readonly slots: Slot[] = Array.from({ length: 5 }, (_, index) => ({
    index,
    ready: false,
    active: new Set<Job>(),
    waiting: [],
  }));
  private readonly idleWaiters = new Set<() => void>();
  private closed = false;
  private failureObserver?: (reason: string) => void;
  private closing?: Promise<void>;
  constructor(private readonly options: RuntimeOptions) {
    const target = new URL(options.url);
    if (
      target.protocol !== 'redis:' ||
      target.pathname !== '/0' ||
      target.search ||
      target.hash ||
      !uuid.test(options.runId) ||
      !options.owner
    )
      throw new Error('Explicit exclusive Redis DB0 configuration required.');
  }

  observeFailure(observer: (reason: string) => void) {
    if (this.failureObserver) throw new Error('One cache health owner per Redis runtime');
    this.failureObserver = observer;
  }
  suspendData() {
    for (const slot of this.slots.slice(0, 4)) this.failSlot(slot, 'REDIS_DEGRADED');
  }
  async start() {
    if (this.closed) throw new Error('REDIS_CLOSED');
    await Promise.all(this.slots.map((slot) => this.connectSlot(slot)));
  }
  snapshot() {
    const dataSlots = this.slots.slice(0, 4);
    const probeSlot = this.slots[4]!;
    const dataInFlight = dataSlots.reduce((sum, slot) => sum + slot.active.size, 0);
    const dataQueued = dataSlots.reduce((sum, slot) => sum + slot.waiting.length, 0);
    const probePending = probeSlot.active.size + probeSlot.waiting.length;
    const inFlight = dataInFlight + probeSlot.active.size;
    const queued = dataQueued + probeSlot.waiting.length;
    return {
      ready: this.slots.filter((slot) => slot.ready).length,
      inFlight,
      queued,
      pending: inFlight + queued,
      dataPending: dataInFlight + dataQueued,
      probePending,
      connecting: this.slots.filter((slot) => slot.connecting).length,
    };
  }

  command(args: readonly string[], budgetMs = 750) {
    return this.admit(args, budgetMs, this.slots.slice(0, 4));
  }
  probe(budgetMs = 750) {
    return this.admit(['PING'], budgetMs, [this.slots[4]!]);
  }

  private admit(args: readonly string[], budgetMs: number, allowed: Slot[]): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error('REDIS_CLOSED'));
    if (
      !Number.isFinite(budgetMs) ||
      budgetMs <= 0 ||
      budgetMs > 750 ||
      args.length === 0 ||
      args.some((arg) => typeof arg !== 'string')
    )
      return Promise.reject(new Error('REDIS_INVALID_COMMAND_BUDGET'));
    const slot = allowed
      .filter((slot) => slot.ready && slot.client?.isReady)
      .sort((a, b) => a.active.size + a.waiting.length - (b.active.size + b.waiting.length))[0];
    if (!slot) return Promise.reject(new Error('REDIS_OFFLINE'));
    const maximum = slot.index === 4 ? 1 : 16;
    const queued = slot.active.size >= maximum || slot.waiting.length > 0;
    if (queued && this.snapshot().queued >= 64)
      return Promise.reject(new Error('REDIS_QUEUE_FULL'));
    const deadline = performance.now() + budgetMs;
    return new Promise((resolve, reject) => {
      const job: Job = {
        args: [...args],
        deadline,
        resolve,
        reject,
        done: false,
        timer: setTimeout(
          () => this.failSlot(slot, 'REDIS_DEADLINE'),
          Math.max(0, deadline - performance.now()),
        ),
      };
      if (queued) slot.waiting.push(job);
      else this.dispatch(slot, job);
    });
  }

  private dispatch(slot: Slot, job: Job) {
    if (job.done) return;
    if (!slot.ready || !slot.client?.isReady || this.closed) {
      this.finish(slot, job, new Error('REDIS_OFFLINE'));
      return;
    }
    if (performance.now() >= job.deadline) {
      this.failSlot(slot, 'REDIS_DEADLINE');
      this.finish(slot, job, new Error('REDIS_DEADLINE'));
      return;
    }
    slot.active.add(job);
    // Both outcomes are attached immediately. Destroy flushes official-client
    // companions too; none of these promises is abandoned by a timeout race.
    try {
      void slot.client.sendCommand(job.args).then(
        (reply) => this.finish(slot, job, undefined, reply),
        () => this.finish(slot, job, new Error('REDIS_COMMAND_FAILED')),
      );
    } catch {
      this.finish(slot, job, new Error('REDIS_COMMAND_FAILED'));
    }
  }
  private finish(slot: Slot, job: Job, error?: Error, value?: unknown) {
    if (job.done) return;
    if (!error && performance.now() >= job.deadline) {
      this.failSlot(slot, 'REDIS_DEADLINE');
      return;
    }
    job.done = true;
    clearTimeout(job.timer);
    slot.active.delete(job);
    const index = slot.waiting.indexOf(job);
    if (index >= 0) slot.waiting.splice(index, 1);
    if (error) job.reject(error);
    else job.resolve(value);
    if (!this.closed && slot.ready) {
      const maximum = slot.index === 4 ? 1 : 16;
      while (slot.active.size < maximum && slot.waiting.length > 0) {
        const next = slot.waiting.shift()!;
        this.dispatch(slot, next);
      }
    }
    if (this.snapshot().pending === 0) for (const idle of this.idleWaiters) idle();
  }
  private failSlot(slot: Slot, reason: string) {
    const client = slot.client;
    slot.client = undefined;
    slot.ready = false;
    // The physical destroy is mandatory, even when a command is only queued.
    // The official client may have already closed itself on a transport error.
    if (client) {
      try {
        client.destroy();
      } catch {
        /* Already terminal. */
      }
    }
    for (const job of [...slot.active, ...slot.waiting]) this.finish(slot, job, new Error(reason));
    if (!this.closed && client) {
      this.options.onFailure?.(reason);
      this.failureObserver?.(reason);
      this.scheduleReconnect(slot);
    }
  }
  private scheduleReconnect(slot: Slot) {
    if (this.closed || slot.reconnect) return;
    const sample = (this.options.random ?? Math.random)();
    const delay =
      250 + Math.floor(750 * Math.max(0, Math.min(1, Number.isFinite(sample) ? sample : 0.5)));
    slot.reconnect = setTimeout(() => {
      slot.reconnect = undefined;
      void this.connectSlot(slot);
    }, delay);
    slot.reconnect.unref();
  }
  private connectSlot(slot: Slot): Promise<void> {
    if (this.closed || slot.ready) return Promise.resolve();
    if (slot.connecting) return slot.connecting;
    const client = createRuntimeClient(
      this.options.url,
      `spec009-${this.options.runId}-${this.options.owner}-${slot.index}`,
    );
    slot.client = client;
    client.on('error', () => {
      if (slot.client === client) this.failSlot(slot, 'REDIS_TRANSPORT');
    });
    const timer = setTimeout(() => {
      if (slot.client === client) this.failSlot(slot, 'REDIS_CONNECT_DEADLINE');
    }, 250);
    slot.connecting = (async () => {
      try {
        await client.connect();
        if (!this.closed && slot.client === client) slot.ready = true;
        else {
          try {
            client.destroy();
          } catch {
            /* Closed by the deadline. */
          }
        }
      } catch {
        if (slot.client === client) this.failSlot(slot, 'REDIS_CONNECT_FAILED');
      } finally {
        clearTimeout(timer);
        slot.connecting = undefined;
      }
    })();
    return slot.connecting;
  }

  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    for (const slot of this.slots) {
      clearTimeout(slot.reconnect);
      slot.reconnect = undefined;
      for (const job of [...slot.waiting]) this.finish(slot, job, new Error('REDIS_CLOSED'));
    }
    this.closing = (async () => {
      if (this.snapshot().pending > 0)
        await new Promise<void>((resolve) => {
          const idle = () => {
            clearTimeout(timer);
            this.idleWaiters.delete(idle);
            resolve();
          };
          // Leave room inside the 250ms shutdown envelope for physical
          // destruction and settlement of the five official-client sockets.
          const timer = setTimeout(idle, 200);
          this.idleWaiters.add(idle);
        });
      const connecting = this.slots.flatMap((slot) => (slot.connecting ? [slot.connecting] : []));
      for (const slot of this.slots) this.failSlot(slot, 'REDIS_CLOSED');
      await Promise.allSettled(connecting);
    })();
    return this.closing;
  }
}
