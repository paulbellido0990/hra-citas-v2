import type { Logger } from 'pino';

export class DeferredContactWork {
  private readonly pending = new Set<Promise<void>>();

  constructor(private readonly logger: Logger) {}

  schedule(correlationId: string, work: () => Promise<void>): void {
    // Register before yielding so shutdown waits for queued work as well as active delivery.
    const task = new Promise<void>((resolve) => setImmediate(resolve))
      .then(work)
      .catch(() => {
        this.logger.error(
          { correlationId },
          'No se pudo completar el trabajo de contacto sintético.',
        );
      })
      .finally(() => {
        this.pending.delete(task);
      });
    this.pending.add(task);
  }

  async drain(): Promise<void> {
    while (this.pending.size > 0) await Promise.all(this.pending);
  }
}
