import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { acquireEligibilityBarrier } from '../../shared/notifications/eligibility-barrier.js';

export const NOTIFICATION_CODE_CONTRACT_VERSION = 'spec007/v1' as const;

export interface NotificationMechanismSnapshot {
  enabled: boolean;
  activatedFrom: Date | null;
  codeContractVersion: string;
}

export function assertIsolatedTestDatabaseUrl(connectionString: string): URL {
  const url = new URL(connectionString);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const port = url.port === '5433' || (process.env.CI === 'true' && url.port === '5432');
  const testEnv = process.env.NODE_ENV === 'test' || process.env.TEST_WORKER_INDEX !== undefined;
  if (
    !testEnv ||
    !['postgres:', 'postgresql:'].includes(url.protocol) ||
    !local ||
    !port ||
    url.search !== '' ||
    !/^\/hra_test_appointments_[a-f0-9]{32}$/.test(url.pathname)
  ) {
    throw new Error(
      'Notification mechanism test activation requires an isolated local TEST database.',
    );
  }
  return url;
}

/** Reads mechanism state without mutating operational defaults; TEST enablement is isolated only. */
export class NotificationMechanismService {
  constructor(private readonly prisma: PrismaClient) {}

  async readState(tx?: Prisma.TransactionClient): Promise<NotificationMechanismSnapshot | null> {
    const client = tx ?? this.prisma;
    const [schema] = await client.$queryRaw<
      { available: boolean }[]
    >`SELECT to_regclass('public.notification_mechanism_states') IS NOT NULL AS available`;
    if (!schema?.available) return null;
    const row = await client.notificationMechanismState.findUnique({ where: { id: 1 } });
    if (!row) return null;
    return {
      enabled: row.enabled,
      activatedFrom: row.activatedFrom,
      codeContractVersion: row.codeContractVersion,
    };
  }

  async isDeliveryActive(tx?: Prisma.TransactionClient): Promise<boolean> {
    const state = await this.readState(tx);
    return Boolean(
      state?.enabled &&
      state.activatedFrom &&
      state.codeContractVersion === NOTIFICATION_CODE_CONTRACT_VERSION,
    );
  }

  /** Exclusively for isolated random TEST fixtures; never touches personal/DEMO databases. */
  async enableForIsolatedTest(connectionString: string, watermark?: Date): Promise<void> {
    const url = assertIsolatedTestDatabaseUrl(connectionString);
    await this.prisma.$transaction(async (tx) => {
      const [db] = await tx.$queryRaw<{ name: string }[]>`SELECT current_database() AS name`;
      if (db?.name !== url.pathname.slice(1)) {
        throw new Error('Unexpected TEST destination for notification activation.');
      }
      await acquireEligibilityBarrier(tx, 'EXCLUSIVE');
      const current = await tx.notificationMechanismState.findUnique({ where: { id: 1 } });
      if (!current || current.codeContractVersion !== NOTIFICATION_CODE_CONTRACT_VERSION) {
        throw new Error('Incompatible notification schema/contract version.');
      }
      if (watermark) {
        await tx.$executeRaw`
          UPDATE notification_mechanism_states
          SET enabled = true, activated_from = ${watermark}
          WHERE id = 1`;
      } else {
        await tx.$executeRaw`
          UPDATE notification_mechanism_states
          SET enabled = true, activated_from = COALESCE(activated_from, clock_timestamp())
          WHERE id = 1`;
      }
    });
  }

  async disable(): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await acquireEligibilityBarrier(tx, 'EXCLUSIVE');
      await tx.$executeRaw`UPDATE notification_mechanism_states SET enabled = false WHERE id = 1`;
    });
  }
}
