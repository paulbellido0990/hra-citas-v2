import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { acquireEligibilityBarrier } from '../../shared/notifications/eligibility-barrier.js';

export const NOTIFICATION_CODE_CONTRACT_VERSION = 'spec007/v1' as const;

export const REQUIRED_NOTIFICATION_SOURCES = [
  'own_confirmation',
  'assisted_confirmation',
  'referred_confirmation',
  'reschedule',
  'cancel',
  'direct_impact',
  'sweep_impact',
  'reminder',
  'five_event_integration',
] as const;

export const REQUIRED_NOTIFICATION_WRITERS = [
  'appointment_transaction',
  'impact_sweep',
  'catalogs_admin',
  'scheduling_admin',
  'notification_consent',
  'contact_verification',
  'account_admin',
] as const;

export const REQUIRED_NOTIFICATION_VALIDATIONS = [
  'persistence_and_seed',
  'contention_zero_deadlocks',
  'lint_typecheck_build',
  'backend_and_contracts',
  'e2e_regression',
] as const;

const REQUIRED_NOTIFICATION_TABLES = [
  'notification_mechanism_states',
  'notification_source_snapshots',
  'administrative_notifications',
  'notification_attempts',
  'demo_mail_captures',
  'notification_evidence',
  'notification_scopes',
] as const;

export type NotificationSourceCapability = (typeof REQUIRED_NOTIFICATION_SOURCES)[number];
export type NotificationWriterCapability = (typeof REQUIRED_NOTIFICATION_WRITERS)[number];
export type NotificationValidationGate = (typeof REQUIRED_NOTIFICATION_VALIDATIONS)[number];

export interface CoordinatedCutoverAttestation {
  procedureRef: string;
  verifiedAtIso: string;
  verifiedBy: string;
  activeWriterVersions: readonly string[];
  incompatibleWritersActive: boolean;
}

export interface NotificationReadinessInput {
  verifiedSources: readonly string[];
  verifiedWriters: readonly string[];
  verifiedValidations: readonly string[];
  coordinatedCutover?: Partial<CoordinatedCutoverAttestation> | null;
}

export interface NotificationReadinessReport {
  ready: boolean;
  schemaReady: boolean;
  blockers: string[];
  state: NotificationMechanismSnapshot | null;
  /** Explicitly documents that cutover verification inspects external attestation structure only; never discovers running processes or grants operational enablement. */
  attestationMode: 'EXTERNAL_ATTESTATION_ONLY';
  autonomousProcessDiscovery: false;
  operationalAuthorized: false;
}

export interface NotificationMechanismSnapshot {
  enabled: boolean;
  activatedFrom: Date | null;
  codeContractVersion: string;
}

export function assertIsolatedTestDatabaseUrl(connectionString: string): URL {
  const url = new URL(connectionString);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  const port =
    url.port === '5433' ||
    (process.env.CI === 'true' &&
      process.env.NODE_ENV === 'test' &&
      url.username === 'hra_ci' &&
      (url.port === '5432' || url.port === '15432'));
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

  /**
   * Read-only readiness gate: checks schema, all sources/writers/validations, and the structure of an
   * external coordinated-cutover attestation without mutating enabled/activated_from.
   * Does NOT perform autonomous discovery of legacy writer processes and does NOT authorize operational enablement.
   */
  async checkReadiness(input: NotificationReadinessInput): Promise<NotificationReadinessReport> {
    const blockers: string[] = [];
    const state = await this.readState();

    const presentTables = await this.prisma.$queryRaw<{ name: string | null }[]>`
      SELECT to_regclass('public.' || t)::text AS name
      FROM unnest(${[...REQUIRED_NOTIFICATION_TABLES]}::text[]) AS t`;
    const missingTableCount = presentTables.filter((row) => !row.name).length;

    const forbiddenFks = await this.prisma.$queryRaw<{ count: bigint }[]>`
      SELECT COUNT(*) AS count
      FROM pg_constraint c
      JOIN pg_class src ON src.oid = c.conrelid
      JOIN pg_class dst ON dst.oid = c.confrelid
      WHERE c.contype = 'f'
        AND src.relname = 'notification_source_snapshots'
        AND dst.relname IN (
          'digital_accounts',
          'account_hospital_links',
          'patient_notification_consents',
          'patient_notification_consent_events'
        )`;

    const schemaReady =
      missingTableCount === 0 &&
      state !== null &&
      state.codeContractVersion === NOTIFICATION_CODE_CONTRACT_VERSION &&
      Number(forbiddenFks[0]?.count ?? 0) === 0;

    if (!schemaReady) {
      blockers.push('schema_or_contract_incompatible');
    }

    const sources = new Set(input.verifiedSources);
    for (const required of REQUIRED_NOTIFICATION_SOURCES) {
      if (!sources.has(required)) blockers.push(`missing_source:${required}`);
    }

    const writers = new Set(input.verifiedWriters);
    for (const required of REQUIRED_NOTIFICATION_WRITERS) {
      if (!writers.has(required)) blockers.push(`missing_writer:${required}`);
    }

    const validations = new Set(input.verifiedValidations);
    for (const required of REQUIRED_NOTIFICATION_VALIDATIONS) {
      if (!validations.has(required)) blockers.push(`missing_validation:${required}`);
    }

    const cutover = input.coordinatedCutover;
    if (!cutover) {
      blockers.push('missing_coordinated_cutover_attestation');
    } else {
      if (typeof cutover.procedureRef !== 'string' || cutover.procedureRef.trim().length < 6) {
        blockers.push('invalid_cutover_procedure_ref');
      }
      if (typeof cutover.verifiedBy !== 'string' || cutover.verifiedBy.trim().length < 3) {
        blockers.push('invalid_cutover_verifier');
      }
      if (
        typeof cutover.verifiedAtIso !== 'string' ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d{1,6})?Z$/.test(cutover.verifiedAtIso) ||
        Number.isNaN(Date.parse(cutover.verifiedAtIso))
      ) {
        blockers.push('invalid_cutover_timestamp');
      }
      if (cutover.incompatibleWritersActive !== false) {
        blockers.push('incompatible_writers_still_active');
      }
      if (
        !Array.isArray(cutover.activeWriterVersions) ||
        cutover.activeWriterVersions.length === 0
      ) {
        blockers.push('missing_observed_active_writer_versions');
      } else if (
        cutover.activeWriterVersions.some((v) => v !== NOTIFICATION_CODE_CONTRACT_VERSION)
      ) {
        blockers.push('incompatible_active_writer_version_detected');
      }
    }

    return {
      ready: blockers.length === 0,
      schemaReady,
      blockers,
      state,
      attestationMode: 'EXTERNAL_ATTESTATION_ONLY',
      autonomousProcessDiscovery: false,
      operationalAuthorized: false,
    };
  }

  /** Gate-protected activation strictly for isolated random TEST fixtures; operational activation remains outside code/startup. */
  async enableForIsolatedTestWithReadinessGate(
    connectionString: string,
    input: NotificationReadinessInput,
    watermark?: Date,
  ): Promise<{ enabled: boolean; activatedFrom: Date; operationalAuthorized: false }> {
    assertIsolatedTestDatabaseUrl(connectionString);
    const report = await this.checkReadiness(input);
    if (!report.ready) {
      throw new Error(`Notification cutover readiness blocked: ${report.blockers.join(', ')}`);
    }
    await this.enableForIsolatedTest(connectionString, watermark);
    const updated = await this.readState();
    if (!updated?.enabled || !updated.activatedFrom) {
      throw new Error('Notification TEST fixture activation did not persist watermark.');
    }
    return {
      enabled: true,
      activatedFrom: updated.activatedFrom,
      operationalAuthorized: false,
    };
  }

  async disable(): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await acquireEligibilityBarrier(tx, 'EXCLUSIVE');
      await tx.$executeRaw`UPDATE notification_mechanism_states SET enabled = false WHERE id = 1`;
    });
  }
}
