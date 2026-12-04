import { AsyncLocalStorage } from 'node:async_hooks';
type Entry = { promise: Promise<unknown>; followers: number };

/** Institutional projections only. Each consumer still owns its primary
 * authorization/generation gate; an origin result is never access authority. */
export class CacheCoalescer {
  private readonly entries = new Map<string, Entry>();
  private readonly queue: (() => void)[] = [];
  private active = 0;
  snapshot() {
    return {
      active: this.active,
      queued: this.queue.length,
      keys: this.entries.size,
      followers: [...this.entries.values()].reduce((n, entry) => n + entry.followers, 0),
    };
  }

  load<T>(key: string, origin: () => Promise<T>): Promise<T> {
    const existing = this.entries.get(key);
    if (existing) {
      if (existing.followers >= 32) return this.submit(origin);
      existing.followers++;
      return new Promise<T>((resolve, reject) => {
        let following = true;
        const leave = () => {
          following = false;
          existing.followers--;
          clearTimeout(timer);
        };
        const timer = setTimeout(() => {
          if (!following) return;
          leave();
          void this.submit(origin).then(resolve, reject);
        }, 100);
        void existing.promise.then(
          (value) => {
            if (!following) return;
            leave();
            resolve(value as T);
          },
          (error) => {
            if (!following) return;
            leave();
            reject(error);
          },
        );
      });
    }
    if (this.entries.size >= 128) return this.submit(origin);
    const promise = this.submit(origin);
    const entry: Entry = { promise, followers: 0 };
    this.entries.set(key, entry);
    const remove = () => {
      if (this.entries.get(key) === entry) this.entries.delete(key);
    };
    void promise.then(remove, remove);
    return promise;
  }
  /** A failed leader's access decision is never shared. A follower's own
   * authorized reload still consumes the same 8+16 origin capacity. */
  loadOwn<T>(origin: () => Promise<T>): Promise<T> {
    return this.submit(origin);
  }
  private submit<T>(origin: () => Promise<T>): Promise<T> {
    if (this.active >= 8 && this.queue.length >= 16)
      return Promise.reject(new Error('CACHE_ORIGIN_SATURATED'));
    // A queued function is invoked by the previous origin's completion.
    // Resume its own request/authorization/HTTP token, never that predecessor.
    const resume = AsyncLocalStorage.snapshot();
    return new Promise<T>((resolve, reject) => {
      const start = () =>
        resume(() => {
          this.active++;
          void Promise.resolve()
            .then(origin)
            .then(resolve, reject)
            .finally(() => {
              this.active--;
              this.queue.shift()?.();
            });
        });
      if (this.active < 8) start();
      else this.queue.push(start);
    });
  }
}
