import type { Prisma } from '../../generated/prisma/client.js';
import type { EligibilityBarrier } from './eligibility-barrier.js';

export interface SourceCaptureContext {
  tx: Prisma.TransactionClient;
  barrier: EligibilityBarrier;
}

/** Domain owns event identity/time. Implementation is composed at the application boundary. */
export interface NotificationSourceCapturePort {
  capture(context: SourceCaptureContext, sourceEventId: string): Promise<void>;
}
