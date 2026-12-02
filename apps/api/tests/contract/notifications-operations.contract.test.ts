import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditRepository } from '../../src/modules/audit/audit.repository.js';
import { notificationPertinenceSql } from '../../src/modules/appointments/appointment-eligibility.js';
import { DemoMailCaptureRepository } from '../../src/modules/notifications/demo-mail-capture.repository.js';
import { NotificationAttemptService } from '../../src/modules/notifications/notification-attempt.service.js';
import { NotificationEvidenceRepository } from '../../src/modules/notifications/notification-evidence.repository.js';
import { NotificationIntentService } from '../../src/modules/notifications/notification-intent.service.js';
import { composeNotification } from '../../src/modules/notifications/notification-message.js';
import {
  createNotificationSourceFixture,
  installNotificationResourceClock,
} from '../integration/notification-fixture.js';
import { schedulingOrigin } from '../integration/scheduling-http-fixture.js';
import {
  assertNotificationSchema,
  expectNotificationResponse,
} from './notifications-openapi-contract.js';

describe('SPEC-007 Administrative Notification Operations OpenAPI 3.1 contract (T038/T039)', () => {
  let f: Awaited<ReturnType<typeof createNotificationSourceFixture>>;
  let notificationId: string;
  let acceptedId: string;

  beforeAll(async () => {
    f = await createNotificationSourceFixture();
    await installNotificationResourceClock(f, f.source.eventAt);
    const evidence = new NotificationEvidenceRepository(new AuditRepository(f.db.prisma));
    const intents = new NotificationIntentService(f.db.prisma, evidence);
    const n1 = (await intents.materializeSource(f.source.id))!;
    notificationId = n1.id;

    // Create a second intent (REMINDER) from the same source & materialize it to ACCEPTED
    const reminderId = randomUUID();
    await f.db.prisma.$executeRaw`
      INSERT INTO administrative_notifications
        (id,source_snapshot_id,source_event_id,account_id,assignment_id,type,establishment_id,link_id,
         recipient_email,consent_event_id,consent_revision,eligible_at,expires_at,event_at,starts_at,correlation_id)
      SELECT ${reminderId}::uuid,source_snapshot_id,source_event_id,account_id,assignment_id,'REMINDER',establishment_id,link_id,
        recipient_email,consent_event_id,consent_revision,eligible_at,expires_at,event_at,starts_at,correlation_id
      FROM administrative_notifications WHERE id=${n1.id}::uuid`;
    const n2 = await f.db.prisma.administrativeNotification.findUniqueOrThrow({
      where: { id: reminderId },
    });
    acceptedId = n2.id;
    const attempts = new NotificationAttemptService(f.url, evidence);
    const captures = new DemoMailCaptureRepository(
      f.setup.app.services.env.CSRF_SECRET,
      evidence,
      notificationPertinenceSql,
      { url: f.url, useResourceClock: true },
    );
    const mail = await composeNotification(n2.type, n2.recipientEmail, 'http://127.0.0.1:5173');
    await attempts.execute(n2.id, (r) => captures.materialize(n2.id, r, mail));
  }, 60_000);

  afterAll(async () => {
    await f?.dispose();
  });

  function callAdmin(
    actor: { syntheticHttpCredentials: () => { cookies: string; csrf: string } } | null,
    method: 'get' | 'post',
    path: string,
    body?: object | string,
    options?: { idempotencyKey?: string; omitCsrf?: boolean; rawJson?: boolean },
  ) {
    const cid = randomUUID();
    const req = request(f.setup.app.app)
      [method]('/api/v1' + path)
      .set('Origin', schedulingOrigin)
      .set('X-Correlation-Id', cid);
    if (actor) {
      const creds = actor.syntheticHttpCredentials();
      req.set('Cookie', creds.cookies);
      if (method === 'post' && !options?.omitCsrf) req.set('X-CSRF-Token', creds.csrf);
    }
    if (options?.idempotencyKey !== undefined) req.set('Idempotency-Key', options.idempotencyKey);
    if (options?.rawJson && typeof body === 'string') {
      req.set('Content-Type', 'application/json').send(body);
    } else if (body !== undefined) {
      req.send(body);
    }
    return { cid, req };
  }

  it('validates all 10 NotificationView A1 projections, RecoveryView, and rejects PREPARED/UNKNOWN states or private fields', () => {
    const base = {
      id: randomUUID(),
      type: 'CONFIRMATION',
      version: 1,
      budgetUsed: 1,
      confirmedStarts: 0,
      unknownStarts: 1,
      createdAt: '2026-12-01T12:00:00.000Z',
      eligibleAt: '2026-12-01T12:00:00.000Z',
      expiresAt: '2026-12-02T12:00:00.000Z',
      nextAttemptAt: null,
      resourceStartedAt: null,
      correlationId: randomUUID(),
    };
    const combinations = [
      ['PROCESSING', 'PREPARED', 'UNKNOWN', 'UNKNOWN', null],
      ['RETRY_WAIT', 'TRANSIENT_FAILURE', 'NOT_STARTED', 'NOT_COMMITTED', null],
      ['RETRY_WAIT', 'TRANSIENT_FAILURE', 'UNKNOWN', 'NOT_COMMITTED', null],
      ['UNCERTAIN', 'OUTCOME_UNKNOWN', 'UNKNOWN', 'UNKNOWN', null],
      ['UNCERTAIN', 'OUTCOME_UNKNOWN', 'CONFIRMED', 'UNKNOWN', '2026-12-01T12:00:05.000Z'],
      ['ACCEPTED', 'CAPTURE_ACCEPTED', 'CONFIRMED', 'ACCEPTED', '2026-12-01T12:00:05.000Z'],
      ['SUPPRESSED', 'CONSENT_INELIGIBLE', 'NOT_STARTED', 'NOT_COMMITTED', null],
      ['SUPPRESSED', 'CONSENT_INELIGIBLE', 'UNKNOWN', 'UNKNOWN', null],
      ['EXPIRED', 'WINDOW_CLOSED', 'NOT_STARTED', 'NOT_COMMITTED', null],
      ['EXPIRED', 'WINDOW_CLOSED', 'UNKNOWN', 'UNKNOWN', null],
    ] as const;

    for (const [
      state,
      reasonCode,
      startCertainty,
      acceptanceCertainty,
      resourceStartedAt,
    ] of combinations) {
      assertNotificationSchema('NotificationView', {
        ...base,
        state,
        reasonCode,
        startCertainty,
        acceptanceCertainty,
        resourceStartedAt,
      });
    }
    assertNotificationSchema(
      'NotificationView',
      {
        ...base,
        state: 'PREPARED',
        reasonCode: 'PREPARED',
        startCertainty: 'UNKNOWN',
        acceptanceCertainty: 'UNKNOWN',
      },
      false,
    );
    assertNotificationSchema(
      'NotificationView',
      {
        ...base,
        state: 'UNKNOWN',
        reasonCode: 'OUTCOME_UNKNOWN',
        startCertainty: 'UNKNOWN',
        acceptanceCertainty: 'UNKNOWN',
      },
      false,
    );
    assertNotificationSchema(
      'NotificationView',
      {
        ...base,
        state: 'ACCEPTED',
        reasonCode: 'CAPTURE_ACCEPTED',
        startCertainty: 'CONFIRMED',
        acceptanceCertainty: 'ACCEPTED',
        recipientEmail: 'leak@synthetic.hra.local',
      },
      false,
    );
    assertNotificationSchema('RecoverRequest', { expectedVersion: 1 });
    assertNotificationSchema('RecoverRequest', { expectedVersion: 1, force: true }, false);
    assertNotificationSchema('RecoveryView', {
      id: randomUUID(),
      state: 'EVALUATION_QUEUED',
      version: 2,
      correlationId: randomUUID(),
    });
  });

  it('enforces RBAC, MFA, scopes, safe 404, cursor integrity, recovery idempotency, reauth before replay, and zero PII', async () => {
    const establishment = await f.db.prisma.hraEstablishment.findFirstOrThrow();

    // Unauthenticated -> 401
    const unauth = callAdmin(null, 'get', '/admin/notifications');
    const unauthRes = await unauth.req;
    expect(unauthRes.status).toBe(401);
    expectNotificationResponse('listAdministrativeNotifications', unauthRes, unauth.cid);

    // PACIENTE -> 403
    const pat = callAdmin(f.setup.patient, 'get', '/admin/notifications');
    const patRes = await pat.req;
    expect(patRes.status).toBe(403);
    expectNotificationResponse('listAdministrativeNotifications', patRes, pat.cid);

    // ADMISION_HRA without scope -> safe 404
    const noScope = callAdmin(f.setup.admission, 'get', '/admin/notifications');
    const noScopeRes = await noScope.req;
    expect(noScopeRes.status).toBe(404);
    expectNotificationResponse('listAdministrativeNotifications', noScopeRes, noScope.cid);

    // Grant read_work scope ONLY to ADMISION_HRA
    await f.db.prisma.notificationScope.create({
      data: {
        accountId: f.setup.admission.account.id,
        establishmentId: establishment.id,
        action: 'read_work',
      },
    });

    // Paginated list (limit=1) + cursor + altered cursor -> 400
    const p1 = callAdmin(f.setup.admission, 'get', '/admin/notifications?limit=1');
    const p1Res = await p1.req;
    expect(p1Res.status).toBe(200);
    expectNotificationResponse('listAdministrativeNotifications', p1Res, p1.cid);
    expect(p1Res.body.items).toHaveLength(1);
    expect(typeof p1Res.body.nextCursor).toBe('string');
    const rawJson = JSON.stringify(p1Res.body);
    expect(rawJson).not.toContain('@synthetic.hra.local');
    expect(rawJson).not.toContain(f.source.appointmentId);

    const p2 = callAdmin(
      f.setup.admission,
      'get',
      `/admin/notifications?limit=1&cursor=${encodeURIComponent(p1Res.body.nextCursor)}`,
    );
    const p2Res = await p2.req;
    expect(p2Res.status).toBe(200);
    expectNotificationResponse('listAdministrativeNotifications', p2Res, p2.cid);
    expect(p2Res.body.items).toHaveLength(1);
    expect(p2Res.body.items[0].id).not.toBe(p1Res.body.items[0].id);

    const badCursor = callAdmin(
      f.setup.admission,
      'get',
      `/admin/notifications?limit=1&cursor=${encodeURIComponent(p1Res.body.nextCursor + 'tamper')}`,
    );
    const badCursorRes = await badCursor.req;
    expect(badCursorRes.status).toBe(400);
    expectNotificationResponse('listAdministrativeNotifications', badCursorRes, badCursor.cid);

    // Single get -> 200 NotificationView, unknown UUID -> 404
    const getOne = callAdmin(f.setup.admission, 'get', `/admin/notifications/${acceptedId}`);
    const getOneRes = await getOne.req;
    expect(getOneRes.status).toBe(200);
    expectNotificationResponse('getAdministrativeNotification', getOneRes, getOne.cid);
    expect(getOneRes.body).toMatchObject({
      id: acceptedId,
      state: 'ACCEPTED',
      reasonCode: 'CAPTURE_ACCEPTED',
      startCertainty: 'CONFIRMED',
      acceptanceCertainty: 'ACCEPTED',
      budgetUsed: 1,
      confirmedStarts: 1,
      unknownStarts: 0,
    });
    expect(getOneRes.body.resourceStartedAt).not.toBeNull();

    const missing = callAdmin(f.setup.admission, 'get', `/admin/notifications/${randomUUID()}`);
    const missingRes = await missing.req;
    expect(missingRes.status).toBe(404);
    expectNotificationResponse('getAdministrativeNotification', missingRes, missing.cid);

    // read_work does NOT grant recover -> 404
    const noRecover = callAdmin(
      f.setup.admission,
      'post',
      `/admin/notifications/${notificationId}/recover`,
      { expectedVersion: 1 },
      { idempotencyKey: 'rec-noscope-' + randomUUID() },
    );
    const noRecoverRes = await noRecover.req;
    expect(noRecoverRes.status).toBe(404);
    expectNotificationResponse(
      'requestAdministrativeNotificationRecovery',
      noRecoverRes,
      noRecover.cid,
    );

    // Grant recover scope
    await f.db.prisma.notificationScope.create({
      data: {
        accountId: f.setup.admission.account.id,
        establishmentId: establishment.id,
        action: 'recover',
      },
    });

    // Malformed JSON -> 400 INVALID_JSON
    const badJson = callAdmin(
      f.setup.admission,
      'post',
      `/admin/notifications/${notificationId}/recover`,
      '{"expectedVersion":',
      { idempotencyKey: 'rec-badjson-' + randomUUID(), rawJson: true },
    );
    const badJsonRes = await badJson.req;
    expect(badJsonRes.status).toBe(400);
    expectNotificationResponse(
      'requestAdministrativeNotificationRecovery',
      badJsonRes,
      badJson.cid,
    );
    expect(badJsonRes.body.code).toBe('INVALID_JSON');

    // Extra forbidden field force/recipient -> 400 VALIDATION_ERROR
    const force = callAdmin(
      f.setup.admission,
      'post',
      `/admin/notifications/${notificationId}/recover`,
      { expectedVersion: 1, force: true },
      { idempotencyKey: 'rec-force-' + randomUUID() },
    );
    const forceRes = await force.req;
    expect(forceRes.status).toBe(400);
    expectNotificationResponse('requestAdministrativeNotificationRecovery', forceRes, force.cid);

    // Missing CSRF -> 403 CSRF_FORBIDDEN
    const noCsrf = callAdmin(
      f.setup.admission,
      'post',
      `/admin/notifications/${notificationId}/recover`,
      { expectedVersion: 1 },
      { idempotencyKey: 'rec-nocsrf-' + randomUUID(), omitCsrf: true },
    );
    const noCsrfRes = await noCsrf.req;
    expect(noCsrfRes.status).toBe(403);
    expectNotificationResponse('requestAdministrativeNotificationRecovery', noCsrfRes, noCsrf.cid);

    // ACCEPTED -> 409 RECOVERY_NOT_ALLOWED
    const onAccepted = callAdmin(
      f.setup.admission,
      'post',
      `/admin/notifications/${acceptedId}/recover`,
      { expectedVersion: getOneRes.body.version },
      { idempotencyKey: 'rec-acc-' + randomUUID() },
    );
    const onAcceptedRes = await onAccepted.req;
    expect(onAcceptedRes.status).toBe(409);
    expectNotificationResponse(
      'requestAdministrativeNotificationRecovery',
      onAcceptedRes,
      onAccepted.cid,
    );
    expect(onAcceptedRes.body.code).toBe('RECOVERY_NOT_ALLOWED');

    // Valid 202 RecoveryView + replay with Idempotency-Replayed: true
    const recKey = 'rec-ok-' + randomUUID();
    const ok = callAdmin(
      f.setup.admission,
      'post',
      `/admin/notifications/${notificationId}/recover`,
      { expectedVersion: 1 },
      { idempotencyKey: recKey },
    );
    const okRes = await ok.req;
    expect(okRes.status).toBe(202);
    expectNotificationResponse('requestAdministrativeNotificationRecovery', okRes, ok.cid);
    expect(okRes.body).toMatchObject({
      id: notificationId,
      state: 'EVALUATION_QUEUED',
      version: 2,
    });

    const replay = callAdmin(
      f.setup.admission,
      'post',
      `/admin/notifications/${notificationId}/recover`,
      { expectedVersion: 1 },
      { idempotencyKey: recKey },
    );
    const replayRes = await replay.req;
    expect(replayRes.status).toBe(202);
    expectNotificationResponse('requestAdministrativeNotificationRecovery', replayRes, replay.cid);
    expect(replayRes.headers['idempotency-replayed']).toBe('true');

    // Stale expectedVersion -> 409 VERSION_CONFLICT
    const stale = callAdmin(
      f.setup.admission,
      'post',
      `/admin/notifications/${notificationId}/recover`,
      { expectedVersion: 1 },
      { idempotencyKey: 'rec-stale-' + randomUUID() },
    );
    const staleRes = await stale.req;
    expect(staleRes.status).toBe(409);
    expectNotificationResponse('requestAdministrativeNotificationRecovery', staleRes, stale.cid);
    expect(staleRes.body.code).toBe('VERSION_CONFLICT');

    // Revoking recover scope BEFORE replay denies replay -> 404 (reauthorize before replay!)
    await f.db.prisma.notificationScope.update({
      where: {
        accountId_establishmentId_action: {
          accountId: f.setup.admission.account.id,
          establishmentId: establishment.id,
          action: 'recover',
        },
      },
      data: { revokedAt: new Date() },
    });
    const deniedReplay = callAdmin(
      f.setup.admission,
      'post',
      `/admin/notifications/${notificationId}/recover`,
      { expectedVersion: 1 },
      { idempotencyKey: recKey },
    );
    const deniedReplayRes = await deniedReplay.req;
    expect(deniedReplayRes.status).toBe(404);
    expectNotificationResponse(
      'requestAdministrativeNotificationRecovery',
      deniedReplayRes,
      deniedReplay.cid,
    );

    // OBS-007-10: verify minimized security_audit_logs for successful list, detail, recovery, and denials
    const auditedList = callAdmin(f.setup.admission, 'get', '/admin/notifications');
    expect((await auditedList.req).status).toBe(200);
    const auditedDetail = callAdmin(f.setup.admission, 'get', `/admin/notifications/${acceptedId}`);
    expect((await auditedDetail.req).status).toBe(200);

    const listAuditRow = await f.db.prisma.securityAuditLog.findFirst({
      where: {
        correlationId: auditedList.cid,
        targetResource: 'administrative_notification',
        outcome: 'SUCCESS',
      },
    });
    expect(listAuditRow).not.toBeNull();
    expect(listAuditRow!.action).toBe('AUDIT_LOG_QUERIED');
    expect(listAuditRow!.actorAccountId).toBe(f.setup.admission.account.id);
    expect(listAuditRow!.targetId).toBeNull();
    expect(listAuditRow!.metadata).toMatchObject({ scope: 'notifications', resultCount: 2 });
    expect(JSON.stringify(listAuditRow)).not.toContain(f.setup.patient.account.email);
    expect(JSON.stringify(listAuditRow)).not.toContain(f.source.appointmentId);

    const detailAuditRow = await f.db.prisma.securityAuditLog.findFirst({
      where: {
        correlationId: auditedDetail.cid,
        targetResource: 'administrative_notification',
        outcome: 'SUCCESS',
      },
    });
    expect(detailAuditRow).not.toBeNull();
    expect(detailAuditRow!.action).toBe('AUDIT_LOG_QUERIED');
    expect(detailAuditRow!.actorAccountId).toBe(f.setup.admission.account.id);
    expect(detailAuditRow!.targetId).toBe(acceptedId);
    expect(detailAuditRow!.metadata).toMatchObject({ scope: 'notifications', resultCount: 1 });
    expect(JSON.stringify(detailAuditRow)).not.toContain(f.setup.patient.account.email);
    expect(JSON.stringify(detailAuditRow)).not.toContain(f.source.appointmentId);

    const recoveryAuditRow = await f.db.prisma.securityAuditLog.findFirst({
      where: {
        correlationId: ok.cid,
        action: 'NOTIFICATION_RECOVERY_REQUESTED',
        outcome: 'SUCCESS',
      },
    });
    expect(recoveryAuditRow).not.toBeNull();
    expect(recoveryAuditRow!.targetId).toBe(notificationId);

    const deniedAuditRow = await f.db.prisma.securityAuditLog.findFirst({
      where: {
        correlationId: deniedReplay.cid,
        action: 'AUTHORIZATION_DENIED',
        outcome: 'DENIED',
      },
    });
    expect(deniedAuditRow).not.toBeNull();
    expect(deniedAuditRow!.actorAccountId).toBe(f.setup.admission.account.id);

    // Exhausting actor rate budget returns 429 + Retry-After conforming to contract
    let rateLimited: request.Response | undefined;
    let rateLimitedCid = '';
    for (let i = 0; i < 30; i += 1) {
      const attempt = callAdmin(f.setup.admission, 'get', '/admin/notifications');
      const res = await attempt.req;
      if (res.status === 429) {
        rateLimited = res;
        rateLimitedCid = attempt.cid;
        break;
      }
    }
    expect(rateLimited?.status).toBe(429);
    expectNotificationResponse('listAdministrativeNotifications', rateLimited!, rateLimitedCid);
    expect(rateLimited!.body.code).toBe('ABUSE_LIMIT_TRIGGERED');
    expect(Number(rateLimited!.headers['retry-after'])).toBeGreaterThanOrEqual(1);
  });
});
