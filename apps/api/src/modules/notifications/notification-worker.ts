import { admissionForPrisma } from '../../shared/db/prisma.js';
import { Prisma, type PrismaClient } from '../../generated/prisma/client.js';
import type { NotificationDispatchService } from './notification-dispatch.service.js';
import type { NotificationIntentService } from './notification-intent.service.js';
import {
  assertIsolatedTestDatabaseUrl,
  type NotificationMechanismService,
} from './notification-mechanism.service.js';

export interface WorkerCycleResult {
  skippedDisabled: boolean;
  consumed: number;
  processed: number;
}

type TestOptions = { url: string; useResourceClock?: boolean };

/** Bounded 1s monolith worker: 1 in-flight cycle/process, batch<=25, SKIP LOCKED released before account/HRA locks. */
export class NotificationWorker {
  private timer?: ReturnType<typeof setInterval>;
  private inFlight?: Promise<WorkerCycleResult>;
  private stopped = false;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly mechanism: NotificationMechanismService,
    private readonly intents: NotificationIntentService,
    private readonly dispatch: NotificationDispatchService,
    private readonly test?: TestOptions,
    private readonly batchSize = 25,
    private readonly onError?: (error: unknown) => void,
  ) {
    if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 25) {
      throw new Error('Notification worker batchSize must be in 1..25.');
    }
    if (test) {
      assertIsolatedTestDatabaseUrl(test.url);
    }
  }

  start(): void {
    if (this.timer) return;
    this.stopped = false;
    this.timer = setInterval(() => {
      void this.runCycle().catch((error: unknown) => this.onError?.(error));
    }, 1_000).unref();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    if (this.inFlight) {
      await this.inFlight.catch(() => {});
    }
  }

  runCycle(): Promise<WorkerCycleResult> {
    if (this.inFlight) return this.inFlight;
    const run = this.executeCycle().finally(() => {
      if (this.inFlight === run) this.inFlight = undefined;
    });
    this.inFlight = run;
    return run;
  }

  private async executeCycle(): Promise<WorkerCycleResult> {
    const resources = admissionForPrisma(this.prisma)?.resources;
    const work = () => this.executeCycleAdmitted();
    return resources ? resources.scope('background', work) : work();
  }

  private async executeCycleAdmitted(): Promise<WorkerCycleResult> {
    if (!(await this.mechanism.isDeliveryActive())) {
      return { skippedDisabled: true, consumed: 0, processed: 0 };
    }
    const consumed = await this.intents.consumeSources(this.batchSize);

    // Short candidate discovery tx using SKIP LOCKED; locks release BEFORE any account/HRA/R/P locks.
    const clockRaw = Prisma.raw(
      this.test?.useResourceClock ? 'spec007_test_now()' : 'clock_timestamp()',
    );
    const candidates = await this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM administrative_notifications
        WHERE (state IN ('PENDING','RETRY_WAIT') AND COALESCE(next_attempt_at,eligible_at) <= ${clockRaw})
           OR (state IN ('PENDING','RETRY_WAIT','UNCERTAIN') AND expires_at <= ${clockRaw})
           OR (state IN ('PROCESSING','UNCERTAIN') AND reason_code = 'RECOVERY_REQUESTED')
           OR (state = 'PROCESSING' AND updated_at <= ${clockRaw} - interval '5 seconds')
        ORDER BY COALESCE(next_attempt_at,eligible_at), id
        LIMIT ${this.batchSize}
        FOR UPDATE SKIP LOCKED`;
      return rows.map((r) => r.id);
    });

    let processed = 0;
    for (const id of candidates) {
      if (this.stopped) break;
      await this.dispatch.processNotification(id);
      processed += 1;
    }
    return { skippedDisabled: false, consumed, processed };
  }
}
