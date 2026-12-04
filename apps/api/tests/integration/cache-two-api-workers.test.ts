import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { NotificationIntentService } from '../../src/modules/notifications/notification-intent.service.js';
import { ResourceAdmission } from '../../src/shared/db/resource-admission.js';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';
import {
  seedSpec009Actors,
  startSpec009TwoApis,
  spec009Exchange,
  publishSpec009Offer,
  withSpec009Oracle,
} from '../support/spec009-two-api-fixture.js';

it('T058 durable background checkout precedes queued publication without retaining SQL before R+P', async () => {
  const resources = new ResourceAdmission({ runId: randomUUID(), instanceId: randomUUID() });
  const held = await resources.scope('background', () => resources.reserve());
  const order: string[] = [];
  const auxiliary = resources.track(
    'background',
    async () => {
      const token = await resources.reserve();
      order.push('publication');
      token.complete();
    },
    { backgroundPriority: 'auxiliary' },
  );
  const durable = resources.track('background', async () => {
    const token = await resources.reserve();
    order.push('durable');
    token.complete();
  });
  held.complete();
  await Promise.all([auxiliary.result, durable.result]);
  expect(order).toEqual(['durable', 'publication']);
  const pair = resources.reserveNotification('pair');
  expect(resources.snapshot().notifications.pair).toBe(2);
  pair.seal();
  resources.close();
});

it('T058 two real workers and sweeps share one background SQL slot and one durable demo capture', async () => {
  await withSpec009GenerationDatabase(
    async (f) => {
      let actors!: Awaited<ReturnType<typeof seedSpec009Actors>>;
      const apis = await startSpec009TwoApis(f, {
        cacheMode: 'shared',
        observeCache: true,
        manualWorkers: true,
        prepare: async () => {
          actors = await seedSpec009Actors(f);
        },
      });
      try {
        expect(
          (
            await spec009Exchange(
              apis.instances[0]!,
              actors.patient.cookie,
              '/patient-portal/notification-consent',
              'PUT',
              { granted: true, expectedVersion: 0, consentVersion: 'optin-v1' },
            )
          ).status,
        ).toBe(200);
        await f.client.query(
          "BEGIN;SELECT pg_advisory_xact_lock(17007,0);UPDATE notification_mechanism_states SET enabled=true,activated_from=clock_timestamp()-interval '1 second' WHERE id=1 AND code_contract_version='spec007/v1';COMMIT",
        );
        const offer = await publishSpec009Offer(f, apis, actors);
        const booked = await spec009Exchange(
          apis.instances[0]!,
          actors.patient.cookie,
          '/appointments',
          'POST',
          { targetSlotId: offer.slots[0]!.id, modality: 'SIS', confirmed: true },
        );
        expect(booked.status).toBe(201);
        await withSpec009Oracle(f, async (prisma) => {
          await new NotificationIntentService(prisma).consumeSources(25);
        });
        await f.client.query(
          "INSERT INTO notification_scopes(account_id,establishment_id,action) VALUES($1,$2,'recover'),($1,$2,'read_work')",
          [actors.admission.accountId, f.hraId],
        );
        const pending = (
          await f.client.query(
            "SELECT id,version FROM administrative_notifications WHERE state='PENDING' ORDER BY eligible_at LIMIT 1",
          )
        ).rows[0];
        expect(pending).toBeTruthy();
        const key = randomUUID(),
          recoveryRoute = `/admin/notifications/${pending.id}/recover`;
        const request = await spec009Exchange(
          apis.instances[0]!,
          actors.admission.cookie,
          recoveryRoute,
          'POST',
          { expectedVersion: pending.version },
          { key },
        );
        expect(request.status).toBe(202);
        const replay = await spec009Exchange(
          apis.instances[1]!,
          actors.admission.cookie,
          recoveryRoute,
          'POST',
          { expectedVersion: pending.version },
          { key },
        );
        expect(replay.status).toBe(202);
        expect(replay.body).toEqual(request.body);
        const cycles = await Promise.all([apis.runWorkers(0), apis.runWorkers(1)]);
        expect(cycles.map((c) => c.unscoped)).toEqual([0, 0]);
        for (const cycle of cycles) {
          expect(cycle.maxBackground).toBeLessThanOrEqual(1);
          expect(cycle.results.every((r) => r.status === 'fulfilled')).toBe(true);
        }
        const end = performance.now() + 5000;
        let captures = 0;
        do {
          captures = (await f.client.query('SELECT count(*)::int AS n FROM demo_mail_captures'))
            .rows[0].n;
          if (captures) break;
          await delay(20);
        } while (performance.now() < end);
        expect(captures).toBe(1);
        await Promise.all([apis.runWorkers(0), apis.runWorkers(1)]);
        expect(
          (await f.client.query('SELECT count(*)::int AS n FROM demo_mail_captures')).rows[0].n,
        ).toBe(1);
        expect(
          (
            await f.client.query(
              "SELECT count(*)::int AS n FROM administrative_notifications WHERE state='ACCEPTED' AND budget_used=1",
            )
          ).rows[0].n,
        ).toBe(1);
        expect(
          (
            await f.client.query(
              "SELECT count(*)::int AS n FROM appointment_impact_checkpoints WHERE scope='HRA' AND scanned_through>clock_timestamp()-interval '1 minute'",
            )
          ).rows[0].n,
        ).toBe(1);
        console.info('SPEC009_WORKERS', JSON.stringify({ cycles, captures }));
      } finally {
        await apis.close();
        expect(await apis.observeClosed()).toEqual({ processes: 0, listeners: 0, backends: 0 });
      }
    },
    { redis: true, twoApis: true },
  );
}, 120000);

it.each(['before', 'after'] as const)(
  'T060 recovers notification after API death %s COMMIT without duplicate delivery',
  async (phase) => {
    await withSpec009GenerationDatabase(
      async (f) => {
        let actors!: Awaited<ReturnType<typeof seedSpec009Actors>>;
        const apis = await startSpec009TwoApis(f, {
          cacheMode: 'shared',
          observeCache: true,
          manualWorkers: true,
          prepare: async () => {
            actors = await seedSpec009Actors(f);
          },
        });
        let lost: ReturnType<typeof apis.runWorkers> | undefined;
        try {
          expect(
            (
              await spec009Exchange(
                apis.instances[0]!,
                actors.patient.cookie,
                '/patient-portal/notification-consent',
                'PUT',
                { granted: true, expectedVersion: 0, consentVersion: 'optin-v1' },
              )
            ).status,
          ).toBe(200);
          await f.client.query(
            "BEGIN;SELECT pg_advisory_xact_lock(17007,0);UPDATE notification_mechanism_states SET enabled=true,activated_from=clock_timestamp()-interval '1 second' WHERE id=1 AND code_contract_version='spec007/v1';COMMIT",
          );
          await f.client.query(
            "INSERT INTO notification_scopes(account_id,establishment_id,action) VALUES($1,$2,'recover'),($1,$2,'read_work')",
            [actors.admission.accountId, f.hraId],
          );
          const offer = await publishSpec009Offer(f, apis, actors);
          expect(
            (
              await spec009Exchange(
                apis.instances[0]!,
                actors.patient.cookie,
                '/appointments',
                'POST',
                { targetSlotId: offer.slots[0]!.id, modality: 'SIS', confirmed: true },
              )
            ).status,
          ).toBe(201);
          const barrier = apis.arm(
            phase === 'after' ? 'notification-commit' : 'notification-before-commit',
            0,
          );
          lost = apis.runWorkers(0);
          // Attach immediately; the original worker dies, so its reply is unprovable.
          void lost.catch(() => {});
          await barrier.wait();
          expect(
            (await f.client.query('SELECT count(*)::int AS n FROM demo_mail_captures')).rows[0].n,
          ).toBe(phase === 'after' ? 1 : 0);
          await apis.kill(0);
          const notice = (
            await f.client.query(
              'SELECT id,version FROM administrative_notifications WHERE state=$1::"NotificationState" ORDER BY created_at LIMIT 1',
              [phase === 'after' ? 'ACCEPTED' : 'PROCESSING'],
            )
          ).rows[0];
          expect(notice).toBeTruthy();
          const key = randomUUID();
          const request = await spec009Exchange(
            apis.instances[1]!,
            actors.admission.cookie,
            `/admin/notifications/${notice.id}/recover`,
            'POST',
            { expectedVersion: notice.version },
            { key },
          );
          expect(request.status).toBe(phase === 'after' ? 409 : 202);
          const replay = await spec009Exchange(
            apis.instances[1]!,
            actors.admission.cookie,
            `/admin/notifications/${notice.id}/recover`,
            'POST',
            { expectedVersion: notice.version },
            { key },
          );
          expect(replay.status).toBe(phase === 'after' ? 409 : 202);
          if (phase === 'after') expect(replay.body.code).toBe('RECOVERY_NOT_ALLOWED');
          else expect(replay.body).toEqual(request.body);
          const recovery = await apis.runWorkers(1);
          expect(recovery.results.every((r) => r.status === 'fulfilled')).toBe(true);
          await apis.runWorkers(1);
          const state = (
            await f.client.query(
              'SELECT state,budget_used FROM administrative_notifications WHERE id=$1',
              [notice.id],
            )
          ).rows[0];
          expect(state).toEqual({
            state: phase === 'after' ? 'ACCEPTED' : 'RETRY_WAIT',
            budget_used: 1,
          });
          expect(
            (
              await f.client.query(
                'SELECT count(*)::int AS n FROM demo_mail_captures WHERE notification_id=$1',
                [notice.id],
              )
            ).rows[0].n,
          ).toBe(phase === 'after' ? 1 : 0);
          expect(
            (
              await f.client.query(
                'SELECT count(*)::int AS n FROM notification_attempts WHERE notification_id=$1',
                [notice.id],
              )
            ).rows[0].n,
          ).toBe(1);
          expect(
            (
              await f.client.query(
                "SELECT count(*)::int AS n FROM notification_evidence WHERE notification_id=$1 AND action='NOTIFICATION_RECOVERY_REQUESTED'",
                [notice.id],
              )
            ).rows[0].n,
          ).toBe(phase === 'after' ? 0 : 1);
          if (phase === 'before')
            expect(
              (
                await f.client.query(
                  "SELECT next_attempt_at>=observed_failure_at+interval '1 minute' AS bounded FROM administrative_notifications n JOIN notification_attempts a ON a.notification_id=n.id WHERE n.id=$1",
                  [notice.id],
                )
              ).rows[0].bounded,
            ).toBe(true);
          console.info(
            'SPEC009_WORKER_DEATH',
            JSON.stringify({
              phase,
              state,
              captures: phase === 'after' ? 1 : 0,
              attempts: 1,
              recoveryRequests: phase === 'after' ? 0 : 1,
            }),
          );
        } finally {
          await lost?.catch(() => {});
          await apis.close();
          expect(await apis.observeClosed()).toEqual({ processes: 0, listeners: 0, backends: 0 });
        }
      },
      { redis: true, twoApis: true },
    );
  },
  120000,
);
