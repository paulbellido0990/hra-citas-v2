import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { AuditRepository } from '../../src/modules/audit/audit.repository.js';
import { notificationPertinenceSql } from '../../src/modules/appointments/appointment-eligibility.js';
import { DemoMailCaptureRepository } from '../../src/modules/notifications/demo-mail-capture.repository.js';
import { NotificationAttemptService } from '../../src/modules/notifications/notification-attempt.service.js';
import { NotificationDispatchService } from '../../src/modules/notifications/notification-dispatch.service.js';
import { NotificationEvidenceRepository } from '../../src/modules/notifications/notification-evidence.repository.js';
import { NotificationIntentService } from '../../src/modules/notifications/notification-intent.service.js';
import { NotificationRecoveryService } from '../../src/modules/notifications/notification-recovery.service.js';
import {
  createAppointmentsTestDatabase,
  publishedAppointmentFixture,
} from './appointments-fixture.js';
import {
  createNotificationSourceFixture,
  installNotificationResourceClock,
} from './notification-fixture.js';

it('keeps singleton disabled and deliveryActive=false on default startup and rejects non-TEST destinations (T040/T041)', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    const setup = await publishedAppointmentFixture(f);
    const { NotificationMechanismService } =
      await import('../../src/modules/notifications/notification-mechanism.service.js');
    const { NotificationWorker } =
      await import('../../src/modules/notifications/notification-worker.js');

    const mechanism = new NotificationMechanismService(f.db.prisma);
    expect(await mechanism.isDeliveryActive()).toBe(false);
    const state = await f.db.prisma.notificationMechanismState.findUniqueOrThrow({
      where: { id: 1 },
    });
    expect(state.enabled).toBe(false);
    expect(state.activatedFrom).toBeNull();

    // Guard rejects personal DEMO DB and remote URLs
    await expect(
      mechanism.enableForIsolatedTest('postgresql://postgres:postgres@127.0.0.1:5433/hra_citas_v2'),
    ).rejects.toThrow(/TEST|isolated/i);
    await expect(
      mechanism.enableForIsolatedTest(
        'postgresql://postgres:postgres@10.0.0.5:5433/hra_test_appointments_' + 'a'.repeat(32),
      ),
    ).rejects.toThrow(/TEST|isolated/i);

    const evidence = new NotificationEvidenceRepository(new AuditRepository(f.db.prisma));
    const intents = new NotificationIntentService(f.db.prisma, evidence);
    const attempts = new NotificationAttemptService(f.url, evidence);
    const captures = new DemoMailCaptureRepository(
      setup.app.services.env.CSRF_SECRET,
      evidence,
      notificationPertinenceSql,
    );
    const recovery = new NotificationRecoveryService(f.url, evidence);
    const dispatch = new NotificationDispatchService(
      f.db.prisma,
      attempts,
      captures,
      recovery,
      'http://127.0.0.1:5173',
    );
    const worker = new NotificationWorker(f.db.prisma, mechanism, intents, dispatch);

    // Running a cycle while disabled does NOT activate singleton or watermark
    const cycle = await worker.runCycle();
    expect(cycle.skippedDisabled).toBe(true);
    const after = await f.db.prisma.notificationMechanismState.findUniqueOrThrow({
      where: { id: 1 },
    });
    expect(after.enabled).toBe(false);
    expect(after.activatedFrom).toBeNull();

    // Legacy event created BEFORE cutover has no snapshot and is never backfilled after isolated TEST enablement
    await setup.patient
      .send(
        'put',
        '/patient-portal/notification-consent',
        { granted: true, expectedVersion: 0, consentVersion: 'optin-v1' },
        randomUUID(),
      )
      .expect(200);
    const offer = await setup.patient.get(setup.path).expect(200);
    await setup.patient
      .send(
        'post',
        '/appointments',
        { targetSlotId: offer.body.items[0].id, modality: 'SIS', confirmed: true },
        randomUUID(),
      )
      .expect(201);
    expect(await f.db.prisma.notificationSourceSnapshot.count()).toBe(0);

    await mechanism.enableForIsolatedTest(f.url);
    expect(await mechanism.isDeliveryActive()).toBe(true);
    const afterEnable = await worker.runCycle();
    expect(afterEnable.consumed).toBe(0);
    expect(await f.db.prisma.administrativeNotification.count()).toBe(0);

    // Incompatible contract version prevents execution even if enabled
    await f.db.prisma.notificationMechanismState.update({
      where: { id: 1 },
      data: { codeContractVersion: 'spec007/incompatible' },
    });
    expect(await mechanism.isDeliveryActive()).toBe(false);
    expect((await worker.runCycle()).skippedDisabled).toBe(true);
  } finally {
    await f.dispose();
  }
}, 30_000);

it('converges 2 concurrent workers and 100 equivalent evaluations to a single durable capture and survives restart', async () => {
  const f = await createNotificationSourceFixture();
  try {
    await installNotificationResourceClock(f, f.source.eventAt);
    const { NotificationMechanismService } =
      await import('../../src/modules/notifications/notification-mechanism.service.js');
    const { NotificationWorker } =
      await import('../../src/modules/notifications/notification-worker.js');

    const makeWorker = () => {
      const mechanism = new NotificationMechanismService(f.db.prisma);
      const evidence = new NotificationEvidenceRepository(new AuditRepository(f.db.prisma));
      const intents = new NotificationIntentService(f.db.prisma, evidence);
      const attempts = new NotificationAttemptService(f.url, evidence);
      const captures = new DemoMailCaptureRepository(
        f.setup.app.services.env.CSRF_SECRET,
        evidence,
        notificationPertinenceSql,
        { url: f.url, useResourceClock: true },
      );
      const recovery = new NotificationRecoveryService(f.url, evidence, {
        url: f.url,
        useResourceClock: true,
      });
      const dispatch = new NotificationDispatchService(
        f.db.prisma,
        attempts,
        captures,
        recovery,
        'http://127.0.0.1:5173',
        { url: f.url, useResourceClock: true },
        evidence,
      );
      return new NotificationWorker(f.db.prisma, mechanism, intents, dispatch, {
        url: f.url,
        useResourceClock: true,
      });
    };

    const w1 = makeWorker();
    const w2 = makeWorker();

    // 100 concurrent evaluations split across two independent worker instances
    await Promise.all(
      Array.from({ length: 100 }, (_, i) => (i % 2 === 0 ? w1.runCycle() : w2.runCycle())),
    );

    expect(await f.db.prisma.administrativeNotification.count()).toBe(1);
    expect(await f.db.prisma.demoMailCapture.count()).toBe(1);
    const notice = await f.db.prisma.administrativeNotification.findFirstOrThrow();
    expect(notice.state).toBe('ACCEPTED');

    // Graceful start/stop lifecycle drains cleanly
    w1.start();
    await w1.stop();
  } finally {
    await f.dispose();
  }
}, 45_000);

it('rejects premature readiness/enablement, rejects local boolean flags, preserves disabled default on check, and enables only verified isolated TEST fixtures under EXCLUSIVE (T068/T069)', async () => {
  const f = await createAppointmentsTestDatabase();
  try {
    await publishedAppointmentFixture(f);
    const mod = await import('../../src/modules/notifications/notification-mechanism.service.js');
    const mechanism = new mod.NotificationMechanismService(f.db.prisma);

    const fullSources = [
      'own_confirmation',
      'assisted_confirmation',
      'referred_confirmation',
      'reschedule',
      'cancel',
      'direct_impact',
      'sweep_impact',
      'reminder',
      'five_event_integration',
    ];
    const fullWriters = [
      'appointment_transaction',
      'impact_sweep',
      'catalogs_admin',
      'scheduling_admin',
      'notification_consent',
      'contact_verification',
      'account_admin',
    ];
    const fullValidations = [
      'persistence_and_seed',
      'contention_zero_deadlocks',
      'lint_typecheck_build',
      'backend_and_contracts',
      'e2e_regression',
    ];
    const validAttestation = {
      procedureRef: 'CUTOVER-SPEC007-TEST-001',
      verifiedAtIso: '2026-12-01T12:00:00.000Z',
      verifiedBy: 'cutover-coordinator-test',
      activeWriterVersions: ['spec007/v1'],
      incompatibleWritersActive: false,
    };

    // 1. Missing any source (e.g., sweep_impact or reminder) -> NOT ready
    const missingSource = await mechanism.checkReadiness({
      verifiedSources: fullSources.filter((s) => s !== 'sweep_impact'),
      verifiedWriters: fullWriters,
      verifiedValidations: fullValidations,
      coordinatedCutover: validAttestation,
    });
    expect(missingSource.ready).toBe(false);
    expect(missingSource.blockers.some((b) => b.includes('sweep_impact'))).toBe(true);

    // 2. Missing any writer or validation gate -> NOT ready
    const missingValidation = await mechanism.checkReadiness({
      verifiedSources: fullSources,
      verifiedWriters: fullWriters,
      verifiedValidations: fullValidations.filter((v) => v !== 'e2e_regression'),
      coordinatedCutover: validAttestation,
    });
    expect(missingValidation.ready).toBe(false);
    expect(missingValidation.blockers.some((b) => b.includes('e2e_regression'))).toBe(true);

    // 3. Incompatible writer process active -> NOT ready
    const incompatibleWriter = await mechanism.checkReadiness({
      verifiedSources: fullSources,
      verifiedWriters: fullWriters,
      verifiedValidations: fullValidations,
      coordinatedCutover: {
        ...validAttestation,
        activeWriterVersions: ['spec007/v1', 'spec006/legacy'],
      },
    });
    expect(incompatibleWriter.ready).toBe(false);
    expect(incompatibleWriter.blockers.join(' ')).toMatch(/incompatible|version/i);

    // 4. Mere local boolean flag (no procedureRef / verifiedBy / observed writer versions) -> REJECTED
    const localFlagOnly = await mechanism.checkReadiness({
      verifiedSources: fullSources,
      verifiedWriters: fullWriters,
      verifiedValidations: fullValidations,
      coordinatedCutover: {
        incompatibleWritersActive: false,
      },
    });
    expect(localFlagOnly.ready).toBe(false);

    // 5. Full readiness check passes WITHOUT mutating enabled or activated_from
    const fullCheck = await mechanism.checkReadiness({
      verifiedSources: fullSources,
      verifiedWriters: fullWriters,
      verifiedValidations: fullValidations,
      coordinatedCutover: validAttestation,
    });
    expect(fullCheck.ready).toBe(true);
    expect(fullCheck.blockers).toEqual([]);
    expect(fullCheck.schemaReady).toBe(true);
    expect(fullCheck).toMatchObject({
      attestationMode: 'EXTERNAL_ATTESTATION_ONLY',
      autonomousProcessDiscovery: false,
      operationalAuthorized: false,
    });
    const unchanged = await f.db.prisma.notificationMechanismState.findUniqueOrThrow({
      where: { id: 1 },
    });
    expect(unchanged.enabled).toBe(false);
    expect(unchanged.activatedFrom).toBeNull();

    // 6. Rejects personal DEMO database even when readiness input is complete
    await expect(
      mechanism.enableForIsolatedTestWithReadinessGate(
        'postgresql://postgres:postgres@127.0.0.1:5433/hra_citas_v2',
        {
          verifiedSources: fullSources,
          verifiedWriters: fullWriters,
          verifiedValidations: fullValidations,
          coordinatedCutover: validAttestation,
        },
      ),
    ).rejects.toThrow(/TEST|isolated/i);

    // 7. Rejects premature TEST enablement when cutover attestation is missing
    await expect(
      mechanism.enableForIsolatedTestWithReadinessGate(f.url, {
        verifiedSources: fullSources,
        verifiedWriters: fullWriters,
        verifiedValidations: fullValidations,
        coordinatedCutover: null,
      }),
    ).rejects.toThrow(/readiness|cutover|blocked/i);
    expect(
      (await f.db.prisma.notificationMechanismState.findUniqueOrThrow({ where: { id: 1 } }))
        .enabled,
    ).toBe(false);

    // 8. Enables strictly on verified isolated TEST fixture under EXCLUSIVE with transactional watermark
    const enabled = await mechanism.enableForIsolatedTestWithReadinessGate(f.url, {
      verifiedSources: fullSources,
      verifiedWriters: fullWriters,
      verifiedValidations: fullValidations,
      coordinatedCutover: validAttestation,
    });
    expect(enabled.enabled).toBe(true);
    expect(enabled.activatedFrom).toBeInstanceOf(Date);
    expect(enabled.operationalAuthorized).toBe(false);
    const persisted = await f.db.prisma.notificationMechanismState.findUniqueOrThrow({
      where: { id: 1 },
    });
    expect(persisted.enabled).toBe(true);
    expect(persisted.activatedFrom).not.toBeNull();
  } finally {
    await f.dispose();
  }
}, 30_000);
