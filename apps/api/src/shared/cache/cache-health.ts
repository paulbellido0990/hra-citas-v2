export type CacheState = 'NORMAL' | 'DEGRADED' | 'RECOVERING' | 'CLOSED';
interface HealthOptions {
  probe: () => Promise<unknown>;
  ready: () => boolean;
  renew: (signal: AbortSignal) => Promise<void>;
  discard: () => void;
}
/** Local breaker. A probe is independent of HTTP traffic and data queues.
 * Recovery authorizes no payload: every reader still obtains its own SQL gates. */
export class CacheHealth {
  private state: CacheState = 'NORMAL';
  private since = performance.now();
  private successes = 0;
  private epoch = 0;
  private timer?: ReturnType<typeof setInterval>;
  private polling?: Promise<void>;
  private renewal?: AbortController;
  constructor(private readonly options: HealthOptions) {}
  snapshot() {
    return { state: this.state, since: this.since, successes: this.successes };
  }
  get usable() {
    return this.state === 'NORMAL';
  }
  private transition(state: CacheState) {
    if (this.state !== state) {
      this.state = state;
      this.since = performance.now();
    }
  }
  start() {
    if (this.timer || this.state === 'CLOSED') return;
    this.timer = setInterval(() => {
      void this.tick();
    }, 250).unref();
  }
  fail() {
    if (this.state === 'CLOSED') return;
    this.epoch++;
    this.successes = 0;
    this.renewal?.abort();
    const changed = this.state !== 'DEGRADED';
    this.transition('DEGRADED');
    if (changed) this.options.discard();
  }
  private tick(): Promise<void> {
    if (this.state === 'CLOSED') return Promise.resolve();
    return (this.polling ??= (async () => {
      try {
        await this.options.probe();
        if (this.snapshot().state === 'CLOSED' || this.usable) return;
        this.transition('RECOVERING');
        this.successes = Math.min(3, this.successes + 1);
        if (this.successes < 3 || !this.options.ready()) return;
        const epoch = this.epoch;
        const controller = (this.renewal = new AbortController());
        await this.options.renew(controller.signal);
        if (
          this.snapshot().state !== 'CLOSED' &&
          !controller.signal.aborted &&
          epoch === this.epoch
        )
          this.transition('NORMAL');
      } catch {
        this.fail();
      }
    })().finally(() => {
      this.polling = undefined;
      this.renewal = undefined;
    }));
  }
  stop() {
    this.transition('CLOSED');
    this.epoch++;
    clearInterval(this.timer);
    this.timer = undefined;
    this.renewal?.abort();
  }
  async drain() {
    await this.polling;
  }
}
