import { ResourceBusy } from './resource-admission.js';
import { withSqlAccountingStage } from './query-observer.js';

type Kind = 'A' | 'R' | 'C';
interface Tracked<T> {
  result: Promise<T>;
  cleanup: Promise<void>;
}
interface Options {
  execute: <T>(work: () => Promise<T>, deadline: number, signal: AbortSignal) => Tracked<T>;
  beforeEnqueue?: () => void;
  retainOwner?: () => () => void;
}
type Entry = {
  kind: Kind;
  key: string;
  work: () => Promise<unknown>;
  promise: Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
  deadline: number;
  controller: AbortController;
  timer: ReturnType<typeof setTimeout>;
  terminal: boolean;
  releaseOwner?: () => void;
  clean: Promise<void>;
  resolveClean: () => void;
};

/** Exactly one SQL control operation in flight. A failed/expired entry remains
 * owned until its cleanup resolves, including externally proved uncertainty. */
export class IndependentChannel {
  private readonly queues: Record<Kind, Entry[]> = { A: [], R: [], C: [] };
  private readonly entries: Record<Kind, Map<string, Entry>> = {
    A: new Map(),
    R: new Map(),
    C: new Map(),
  };
  private readonly pattern: readonly Kind[] = ['A', 'R', 'A', 'C'];
  private cursor = 0;
  private active?: Entry;
  private suspended = false;
  private closed = false;
  constructor(private readonly options: Options) {}
  snapshot() {
    return {
      active: this.active ? 1 : 0,
      pending: Object.values(this.entries).reduce((n, map) => n + map.size, 0),
      suspended: this.suspended,
    };
  }
  run<T>(
    kind: Kind,
    key: string,
    work: () => Promise<T>,
    deadline = performance.now() + 1000,
  ): Promise<T> {
    try {
      this.options.beforeEnqueue?.();
    } catch (error) {
      return Promise.reject(error);
    }
    const existing = this.entries[kind].get(key);
    if (existing) return existing.promise as Promise<T>;
    if (
      this.closed ||
      this.entries[kind].size >= (kind === 'A' ? 256 : 4) ||
      performance.now() >= deadline
    )
      return Promise.reject(new ResourceBusy());
    let releaseOwner: (() => void) | undefined;
    try {
      releaseOwner = this.options.retainOwner?.();
    } catch (error) {
      return Promise.reject(error);
    }
    let resolve!: (value: T) => void, reject!: (error: unknown) => void;
    const promise = new Promise<T>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    let resolveClean!: () => void;
    const clean = new Promise<void>((resolve) => {
      resolveClean = resolve;
    });
    const entry: Entry = {
      kind,
      key,
      work,
      promise,
      resolve: (value) => resolve(value as T),
      reject,
      deadline: Math.min(deadline, performance.now() + 1000),
      controller: new AbortController(),
      timer: undefined as unknown as ReturnType<typeof setTimeout>,
      terminal: false,
      releaseOwner,
      clean,
      resolveClean,
    };
    entry.timer = setTimeout(
      () => {
        entry.controller.abort(new ResourceBusy());
        this.reject(entry, new ResourceBusy());
        if (this.active === entry) this.suspended = true;
        else this.finish(entry);
      },
      Math.max(0, entry.deadline - performance.now()),
    );
    this.entries[kind].set(key, entry);
    this.queues[kind].push(entry);
    this.pump();
    return promise;
  }
  whenClean(kind: Kind, key: string): Promise<void> {
    return this.entries[kind].get(key)?.clean ?? Promise.resolve();
  }
  private reject(entry: Entry, error: unknown) {
    if (entry.terminal) return;
    entry.terminal = true;
    entry.reject(error);
  }
  private pump() {
    if (this.active || this.closed) return;
    let entry: Entry | undefined;
    for (let i = 0; i < 4; i++) {
      const kind = this.pattern[this.cursor]!;
      this.cursor = (this.cursor + 1) % 4;
      if (this.queues[kind].length) {
        entry = this.queues[kind].shift();
        break;
      }
    }
    if (!entry) return;
    this.active = entry;
    let tracked: Tracked<unknown>;
    try {
      const stage =
        entry.kind === 'A'
          ? 'GUARD_CONTROL_A'
          : entry.kind === 'C'
            ? 'GUARD_CONTROL_C'
            : 'GUARD_CONTROL_R';
      tracked = this.options.execute(
        () => withSqlAccountingStage(stage, entry.work),
        entry.deadline,
        entry.controller.signal,
      );
    } catch (error) {
      this.reject(entry, error);
      this.finish(entry);
      return;
    }
    const current = entry;
    let cleaned = false;
    const cleanup = tracked.cleanup.then(() => {
      cleaned = true;
    });
    void tracked.result
      .then(
        async (value) => {
          if (!cleaned) this.suspended = true;
          await cleanup;
          this.finish(current);
          if (!current.terminal) {
            current.terminal = true;
            current.resolve(value);
          }
        },
        async (error) => {
          this.reject(current, error);
          if (!cleaned) this.suspended = true;
          await cleanup;
          this.finish(current);
        },
      )
      .catch(() => {
        this.suspended = true;
      });
  }
  private finish(entry: Entry) {
    clearTimeout(entry.timer);
    this.entries[entry.kind].delete(entry.key);
    entry.releaseOwner?.();
    entry.releaseOwner = undefined;
    entry.resolveClean();
    const index = this.queues[entry.kind].indexOf(entry);
    if (index >= 0) this.queues[entry.kind].splice(index, 1);
    if (this.active === entry) {
      this.active = undefined;
      this.suspended = false;
    }
    this.pump();
  }
  async close() {
    this.closed = true;
    for (const queue of Object.values(this.queues))
      for (const entry of [...queue]) {
        entry.controller.abort();
        this.reject(entry, new ResourceBusy());
        this.finish(entry);
      }
    this.active?.controller.abort();
  }
}
