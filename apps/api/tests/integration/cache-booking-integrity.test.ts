import { Prisma } from '../../src/generated/prisma/client.js';
import {
  schedulingEligibility,
  bookableOffer,
} from '../../src/modules/medical-schedules/availability.service.js';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { acquireEligibilityBarrier } from '../../src/shared/notifications/eligibility-barrier.js';
import { expect, it } from 'vitest';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';
import {
  seedSpec009Actors,
  startSpec009TwoApis,
  publishSpec009Offer,
  waitSpec009Envelope,
  spec009Exchange,
  prepareSpec009Write,
  cloneSpec009Schedule,
  withSpec009Oracle,
} from '../support/spec009-two-api-fixture.js';

it('T049 captures the primary clock after the actual HRA lock wait and rejects expiry during that wait', async () => {
  await withSpec009GenerationDatabase(
    async (f) => {
      let actors!: Awaited<ReturnType<typeof seedSpec009Actors>>;
      const apis = await startSpec009TwoApis(f, {
        cacheMode: 'shared',
        prepare: async () => {
          actors = await seedSpec009Actors(f);
        },
      });
      const blocker = await f.connect();
      let locked = false;
      let pending: ReturnType<typeof spec009Exchange> | undefined;
      try {
        const offer = await publishSpec009Offer(f, apis, actors);
        const prepared = await prepareSpec009Write(apis.instances[0]!, actors.patient.cookie);
        await f.client.query(
          "UPDATE sessions SET absolute_expires_at=clock_timestamp()+interval '1 second', idle_expires_at=clock_timestamp()+interval '1 second' WHERE id=$1",
          [actors.patient.sessionId],
        );
        await blocker.query(
          'BEGIN;SELECT id FROM hra_establishment WHERE singleton_key=1 FOR UPDATE',
        );
        locked = true;
        pending = spec009Exchange(
          apis.instances[0]!,
          actors.patient.cookie,
          '/appointments',
          'POST',
          { targetSlotId: offer.slots[0]!.id, modality: 'SIS', confirmed: true },
          { prepared },
        );
        void pending.catch(() => {});
        const end = performance.now() + 1000;
        let waiting = false;
        do {
          waiting = (
            await f.client.query(
              "SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE application_name=$1 AND query ILIKE '%hra_establishment%' AND cardinality(pg_blocking_pids(pid))>0) AS waiting",
              ['spec009-pool:' + apis.instances[0]!.instanceId],
            )
          ).rows[0].waiting;
          if (waiting) break;
          await delay(2);
        } while (performance.now() < end);
        expect(waiting, 'the request must first authorize, then wait on the real HRA lock').toBe(
          true,
        );
        let expired = false;
        const frontier = performance.now() + 3000;
        do {
          expired = (
            await f.client.query(
              'SELECT clock_timestamp()>=absolute_expires_at AS expired FROM sessions WHERE id=$1',
              [actors.patient.sessionId],
            )
          ).rows[0].expired;
          if (expired) break;
          await delay(2);
        } while (performance.now() < frontier);
        expect(expired).toBe(true);
        await blocker.query('ROLLBACK');
        locked = false;
        const denied = await pending;
        expect(denied.status).toBe(401);
        expect(denied.body.code).toBe('UNAUTHENTICATED');
        expect(
          (await f.client.query('SELECT count(*)::int AS n FROM appointment_receipts')).rows[0].n,
        ).toBe(0);
        expect(
          (await f.client.query('SELECT count(*)::int AS n FROM appointment_occupancies')).rows[0]
            .n,
        ).toBe(0);
      } finally {
        if (locked) await blocker.query('ROLLBACK');
        await pending?.catch(() => {});
        await apis.close();
      }
    },
    { redis: true, twoApis: true },
  );
}, 120000);

it('T045 old cached offer cannot confirm a second booking and the other API reflects committed occupancy', async () => {
  await withSpec009GenerationDatabase(
    async (f) => {
      let actors!: Awaited<ReturnType<typeof seedSpec009Actors>>;
      const apis = await startSpec009TwoApis(f, {
        cacheMode: 'shared',
        prepare: async () => {
          actors = await seedSpec009Actors(f);
        },
      });
      try {
        const offer = await publishSpec009Offer(f, apis, actors);
        const initial = await spec009Exchange(
          apis.instances[1]!,
          actors.patient2.cookie,
          offer.path,
        );
        expect(initial.status).toBe(200);
        const keys = await waitSpec009Envelope(f, 'offer');
        const saved = await Promise.all(
          keys.map(async (key) => ({ key, raw: (await f.redis!.command(['GET', key])) as string })),
        );
        const slot = offer.slots[0]!.id;
        const won = await spec009Exchange(
          apis.instances[0]!,
          actors.patient.cookie,
          '/appointments',
          'POST',
          { targetSlotId: slot, modality: 'SIS', confirmed: true },
        );
        expect(won.status).toBe(201);
        for (const entry of saved)
          await f.redis!.command(['SET', entry.key, entry.raw, 'PX', '5000']);
        const lost = await spec009Exchange(
          apis.instances[1]!,
          actors.patient2.cookie,
          '/appointments',
          'POST',
          { targetSlotId: slot, modality: 'SIS', confirmed: true },
        );
        expect(lost.status).toBe(409);
        const after = await spec009Exchange(apis.instances[1]!, actors.patient2.cookie, offer.path);
        expect(after.status).toBe(200);
        expect(after.body.total).toBe(2);
        expect((after.body.items as { id: string }[]).some((row) => row.id === slot)).toBe(false);
        const durable = await f.client.query(
          'SELECT count(*)::int AS n FROM appointment_occupancies WHERE slot_id=$1',
          [slot],
        );
        expect(durable.rows[0].n).toBe(1);
      } finally {
        await apis.close();
      }
    },
    { redis: true, twoApis: true },
  );
}, 120000);

it.each([100, 3])(
  'T049 %i concurrent actors preserve contention and transactional safety',
  async (population) => {
    await withSpec009GenerationDatabase(
      async (f) => {
        let actors!: Awaited<ReturnType<typeof seedSpec009Actors>>;
        const apis = await startSpec009TwoApis(f, {
          cacheMode: 'shared',
          traceContention: population === 3,
          prepare: async () => {
            actors = await seedSpec009Actors(f, population);
          },
        });
        try {
          const offer = await publishSpec009Offer(f, apis, actors);
          expect(
            (await spec009Exchange(apis.instances[0]!, actors.patient.cookie, offer.path)).status,
          ).toBe(200);
          await waitSpec009Envelope(f, 'offer');
          const at = (await f.client.query('SELECT clock_timestamp() AS now')).rows[0].now as Date;
          const statement = Prisma.sql`${schedulingEligibility(at)} SELECT c.id,c.specialty_id,c.local_date,c.starts_at,c.ends_at,c.specialty_name FROM candidates c WHERE c.id=${offer.slots[0]!.id}::uuid AND ${bookableOffer}`;
          const plan = async () => {
            const result = await f.client.query(
              'EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) ' + statement.text,
              statement.values,
            );
            const data = result.rows[0]['QUERY PLAN'][0];
            return {
              cost: data.Plan['Total Cost'],
              planningMs: data['Planning Time'],
              executionMs: data['Execution Time'],
              jitMs: data.JIT?.Timing?.Total ?? 0,
              jitFunctions: data.JIT?.Functions ?? 0,
            };
          };
          const beforePlan = await plan();
          await f.client.query('ANALYZE');
          const afterPlan = await plan();
          await f.client.query('BEGIN');
          let explicitJoins;
          try {
            await f.client.query('SET LOCAL join_collapse_limit=1');
            explicitJoins = await plan();
          } finally {
            await f.client.query('ROLLBACK');
          }
          const planner = { before: beforePlan, after: afterPlan, explicitJoins };
          console.info('SPEC009_TEST_PLANNER', JSON.stringify(planner));
          await f.supervise(
            "Write-Spec009Event -Manifest $m -Context $c -Type 'TEST_SEED_STATISTICS' -Data $p.data",
            { data: planner },
          );
          const prepared = await Promise.all(
            actors.patients.map((actor, i) =>
              prepareSpec009Write(apis.instances[i % 2]!, actor.cookie),
            ),
          );
          const keys = actors.patients.map(() => randomUUID()),
            intent = { targetSlotId: offer.slots[0]!.id, modality: 'SIS', confirmed: true };
          const cpu = async () => {
            const output =
              await f.supervise(`$r=@(Get-Spec009Events -Manifest $m -Context $c | Where-Object { $_.type -eq 'CONTAINER_CREATED' -and $_.data.kind -eq 'postgres' })[0].data
            $null=Get-Spec009Container -Manifest $m -Context $c -Identity $r
            Invoke-Spec009Docker -DockerArguments @('exec',$r.id,'cat','/sys/fs/cgroup/cpu.stat')`);
            const number = (key: string) =>
              Number(new RegExp('(?:^|\\n)' + key + ' ([0-9]+)').exec(output)?.[1] ?? 0);
            return {
              usage: number('usage_usec'),
              throttled: number('throttled_usec'),
              periods: number('nr_throttled'),
            };
          };
          if (population === 3) await apis.traceStart();
          const cpuBefore = await cpu(),
            started = performance.now();
          let peakLocks = 0,
            maxTransactionMs = 0,
            maxBlockers: number | null = population === 3 ? 0 : null;
          const waits: Record<string, number> | null = population === 3 ? {} : null;
          let peak = 0,
            observing: Promise<void> | undefined;
          const observeSql =
            population === 3
              ? "SELECT count(*)::int AS n,current_setting('max_connections')::int AS maximum,count(*) FILTER(WHERE wait_event_type='Lock')::int AS locks,coalesce(max(extract(epoch FROM clock_timestamp()-xact_start)*1000),0)::float AS transaction_ms,max(cardinality(pg_blocking_pids(pid)))::int AS blockers,jsonb_object_agg(pid::text,coalesce(wait_event_type,'CPU')||':'||coalesce(wait_event,'active')) AS waits FROM pg_stat_activity"
              : "SELECT count(*)::int AS n,current_setting('max_connections')::int AS maximum,count(*) FILTER(WHERE wait_event_type='Lock')::int AS locks,coalesce(max(extract(epoch FROM clock_timestamp()-xact_start)*1000),0)::float AS transaction_ms,NULL::int AS blockers,NULL::jsonb AS waits FROM pg_stat_activity";
          const observe = () => {
            if (observing) return;
            observing = f.client
              .query(observeSql)
              .then((result) => {
                peak = Math.max(peak, result.rows[0].n);
                peakLocks = Math.max(peakLocks, result.rows[0].locks);
                maxTransactionMs = Math.max(maxTransactionMs, result.rows[0].transaction_ms);
                if (result.rows[0].blockers !== null)
                  maxBlockers = Math.max(maxBlockers ?? 0, result.rows[0].blockers);
                if (waits && result.rows[0].waits)
                  for (const wait of Object.values(result.rows[0].waits as Record<string, string>))
                    waits[wait] = (waits[wait] ?? 0) + 1;
                expect(result.rows[0].maximum).toBe(80);
              })
              .finally(() => {
                observing = undefined;
              });
          };
          const timer = setInterval(observe, population === 3 ? 10 : 50);
          observe();
          let responses: Awaited<ReturnType<typeof spec009Exchange>>[];
          try {
            responses = await Promise.all(
              actors.patients.map((actor, i) =>
                spec009Exchange(
                  apis.instances[i % 2]!,
                  actor.cookie,
                  '/appointments',
                  'POST',
                  intent,
                  { key: keys[i], prepared: prepared[i] },
                ),
              ),
            );
          } finally {
            clearInterval(timer);
            await observing;
          }
          const trace = population === 3 ? await apis.traceStop() : [];
          const groups = Object.fromEntries(
            [201, 409, 503].map((status) => {
              const ids = new Set(
                responses!
                  .filter((r) => r.status === status)
                  .map((r) => r.headers.get('x-correlation-id')),
              );
              const rows = trace.filter((row) => ids.has(row.id));
              const aggregate: Record<
                string,
                { count: number; totalMs: number; maxMs: number; failed: number }
              > = {};
              for (const row of rows)
                for (const [family, metrics] of Object.entries({
                  phase: row.metrics,
                  sql: row.sql,
                }))
                  for (const [key, value] of Object.entries(metrics)) {
                    const v = (aggregate[family + ':' + key] ??= {
                      count: 0,
                      totalMs: 0,
                      maxMs: 0,
                      failed: 0,
                    });
                    v.count += value.count;
                    v.totalMs += value.totalMs;
                    v.maxMs = Math.max(v.maxMs, value.maxMs);
                    v.failed += value.failed;
                  }
              return [status, { requests: rows.length, aggregate }];
            }),
          );
          console.info('SPEC009_CONTENTION_PHASES', JSON.stringify(groups));
          if (population === 3) {
            expect(
              groups['409']!.aggregate['sql:AUTH']?.count,
              'two single-statement session validations per loser',
            ).toBe(16);
            expect(
              groups['409']!.aggregate['phase:held:OTHER']?.count,
              'joined patient and receipt reads per loser',
            ).toBe(4);
          }
          if (population === 3)
            expect(
              groups['409']!.aggregate['phase:held:AUTH']?.count,
              'revalidate after HRA without reacquiring the four existing locks',
            ).toBe(2);
          await f.supervise(
            "Write-Spec009Event -Manifest $m -Context $c -Type 'CONTENTION_PHASES' -Data $p.data",
            { data: groups },
          );
          const statuses = responses!.reduce<Record<string, number>>((counts, r) => {
            counts[r.status] = (counts[r.status] ?? 0) + 1;
            return counts;
          }, {});
          const elapsed = performance.now() - started,
            cpuAfter = await cpu();
          const confirmed = (
            await f.client.query(`SELECT
            (SELECT count(*)::int FROM appointments WHERE state='CONFIRMED') AS appointments,
            (SELECT count(*)::int FROM appointment_occupancies) AS occupancies,
            (SELECT count(*)::int FROM appointment_tickets) AS tickets,
            (SELECT count(*)::int FROM appointment_receipts) AS receipts,
            (SELECT count(*)::int FROM appointment_events WHERE kind='CONFIRMED') AS events`)
          ).rows[0];
          const telemetry = {
            population,
            statuses,
            confirmed,
            peak,
            peakLocks,
            maxTransactionMs,
            maxBlockers,
            waits,
            elapsedMs: Math.round(elapsed),
            cpuUsageMs: Math.round((cpuAfter.usage - cpuBefore.usage) / 1000),
            cpuThrottledMs: Math.round((cpuAfter.throttled - cpuBefore.throttled) / 1000),
            throttledPeriods: cpuAfter.periods - cpuBefore.periods,
          };
          console.info('SPEC009_CONTENTION', JSON.stringify(telemetry));
          await f.supervise(
            "Write-Spec009Event -Manifest $m -Context $c -Type 'CONTENTION_OBSERVED' -Data $p.data",
            { data: telemetry },
          );
          expect(confirmed).toEqual({
            appointments: 1,
            occupancies: 1,
            tickets: 1,
            receipts: 1,
            events: 1,
          });
          expect(
            statuses,
            '100 legitimate concurrent contenders; technical/saturation results are not conflicts',
          ).toEqual({ '201': 1, '409': population - 1 });
          expect(
            responses!
              .filter((r) => r.status === 409)
              .every((r) => r.body.code === 'SLOT_UNAVAILABLE'),
          ).toBe(true);
          expect(peak).toBeGreaterThan(1);
          expect(peak).toBeLessThanOrEqual(80);
          if (population === 100) return;
          const winner = responses!.findIndex((r) => r.status === 201),
            actor = actors.patients[winner]!,
            won = responses![winner]!.body;
          expect(
            (await f.client.query('SELECT count(*)::int AS n FROM appointment_occupancies')).rows[0]
              .n,
          ).toBe(1);
          const deniedActor = actors.patients[(winner + 1) % population]!;
          await f.client.query(
            "UPDATE appointment_demo_eligibility SET decision='INELIGIBLE' WHERE patient_id=(SELECT hospital_record_id FROM account_hospital_links WHERE account_id=$1)",
            [deniedActor.accountId],
          );
          const ineligible = await spec009Exchange(
            apis.instances[1]!,
            deniedActor.cookie,
            '/appointments',
            'POST',
            intent,
          );
          expect(ineligible.status).toBe(403);
          expect(ineligible.body.code).toBe('DEMO_ELIGIBILITY_REQUIRED');
          await f.client.query(
            "UPDATE appointment_demo_eligibility SET decision='ELIGIBLE' WHERE patient_id=(SELECT hospital_record_id FROM account_hospital_links WHERE account_id=$1)",
            [deniedActor.accountId],
          );
          const replay = await spec009Exchange(
            apis.instances[(winner + 1) % 2]!,
            actor.cookie,
            '/appointments',
            'POST',
            intent,
            { key: keys[winner] },
          );
          expect(replay.status).toBe(201);
          expect(replay.body).toEqual(won);
          expect(replay.headers.get('idempotency-replayed')).toBe('true');
          expect(
            (
              await spec009Exchange(
                apis.instances[1]!,
                actor.cookie,
                '/appointments',
                'POST',
                { ...intent, targetSlotId: offer.slots[1]!.id },
                { key: keys[winner] },
              )
            ).status,
          ).toBe(409);
          const report = '/admin/reports/appointments?from=' + offer.day + '&to=' + offer.day;
          const reviewed = await spec009Exchange(
            apis.instances[0]!,
            actors.admission.cookie,
            report,
          );
          expect(reviewed.status).toBe(200);
          const snapshot = reviewed.body.report as {
            cut: string;
            appointments: { values: { states: { CONFIRMED: number } } };
          };
          expect(snapshot.appointments.values.states.CONFIRMED).toBe(1);
          const cancelled = await spec009Exchange(
            apis.instances[1]!,
            actor.cookie,
            '/appointments/' + won.appointmentId + '/cancel',
            'POST',
            { expectedVersion: 1, confirmed: true },
          );
          expect(cancelled.status).toBe(200);
          const csv = await spec009Exchange(
            apis.instances[1]!,
            actors.admission.cookie,
            '/admin/reports/appointments/export',
            'POST',
            { seal: reviewed.body.exportSeal },
          );
          expect(csv.status).toBe(200);
          expect(csv.headers.get('content-type')).toMatch(/^text\/csv/);
          expect(csv.headers.get('content-digest')).toBeTruthy();
          const confirmedLine = String(csv.body.text)
            .split('\r\n')
            .find((line) => line.includes(',"CONFIRMED",'));
          expect(confirmedLine).toContain(snapshot.cut);
          expect(confirmedLine).toMatch(/,"1","conteo"$/);
          const others = actors.patients.filter((_, i) => i !== winner).slice(0, 2);
          const independent = await Promise.all(
            others.map((subject, i) =>
              spec009Exchange(apis.instances[i]!, subject.cookie, '/appointments', 'POST', {
                ...intent,
                targetSlotId: offer.slots[i]!.id,
              }),
            ),
          );
          expect(independent.map((r) => r.status)).toEqual([201, 201]);
          const destination = await cloneSpec009Schedule(f, offer.scheduleId);
          const move = {
            targetSlotId: destination.slots[0],
            expectedVersion: 1,
            confirmed: true,
            reasonCode: 'PATIENT_REQUEST',
          };
          const root = '/appointments/' + independent[0]!.body.appointmentId;
          await f.client.query(
            "CREATE FUNCTION spec009_reject_move() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='APPOINTMENT_RESCHEDULED' AND NEW.outcome='SUCCESS' THEN RAISE EXCEPTION 'synthetic rollback';END IF;RETURN NEW;END $$; CREATE TRIGGER spec009_reject_move BEFORE INSERT ON security_audit_logs FOR EACH ROW EXECUTE FUNCTION spec009_reject_move()",
          );
          const before = (
            await f.client.query(
              "SELECT shard,generation::text FROM cache_generations WHERE family='offer_shard' ORDER BY shard",
            )
          ).rows;
          expect(
            (
              await spec009Exchange(
                apis.instances[0]!,
                others[0]!.cookie,
                root + '/reschedule',
                'POST',
                move,
              )
            ).status,
          ).toBe(500);
          expect(
            (
              await f.client.query(
                "SELECT shard,generation::text FROM cache_generations WHERE family='offer_shard' ORDER BY shard",
              )
            ).rows,
          ).toEqual(before);
          await f.client.query('DROP TRIGGER spec009_reject_move ON security_audit_logs');
          expect(
            (
              await spec009Exchange(
                apis.instances[1]!,
                others[0]!.cookie,
                root + '/reschedule',
                'POST',
                move,
              )
            ).status,
          ).toBe(200);
          const after = (
            await f.client.query(
              "SELECT shard,generation::text FROM cache_generations WHERE family='offer_shard' ORDER BY shard",
            )
          ).rows;
          expect(
            after
              .filter((row, i) => row.generation !== before[i]!.generation)
              .map((row) => row.shard)
              .sort((a, b) => a - b),
          ).toEqual([...destination.shards].sort((a, b) => a - b));
          const uncertainKey = randomUUID(),
            uncertainIntent = { ...move, targetSlotId: destination.slots[1] };
          const secondRoot = '/appointments/' + independent[1]!.body.appointmentId;
          apis.injectCommitAck(0);
          const uncertain = await spec009Exchange(
            apis.instances[0]!,
            others[1]!.cookie,
            secondRoot + '/reschedule',
            'POST',
            uncertainIntent,
            { key: uncertainKey },
          );
          expect(uncertain.status).toBe(500);
          const recovered = await spec009Exchange(
            apis.instances[1]!,
            others[1]!.cookie,
            secondRoot + '/reschedule',
            'POST',
            uncertainIntent,
            { key: uncertainKey },
          );
          expect(recovered.status).toBe(200);
          expect(recovered.headers.get('idempotency-replayed')).toBe('true');
          const durable = await f.client.query(
            'SELECT slot_id FROM appointment_occupancies WHERE appointment_id=$1',
            [independent[1]!.body.appointmentId],
          );
          expect(durable.rows[0].slot_id).toBe(destination.slots[1]);
          const fresh = await spec009Exchange(
            apis.instances[1]!,
            actors.patient.cookie,
            offer.path,
          );
          expect(fresh.status).toBe(200);
          expect(fresh.body.total).toBe(4);
        } finally {
          await apis.close();
        }
      },
      { redis: true, twoApis: true, postgresCpus: 8 },
    );
  },
  120000,
);

it('T049 referred booking, cross-API revocation and durable demo notification preserve one receipt and resource artifact', async () => {
  await withSpec009GenerationDatabase(
    async (f) => {
      let actors!: Awaited<ReturnType<typeof seedSpec009Actors>>;
      const apis = await startSpec009TwoApis(f, {
        cacheMode: 'shared',
        prepare: async () => {
          actors = await seedSpec009Actors(f);
        },
      });
      try {
        const offer = await publishSpec009Offer(f, apis, actors);
        expect(
          (await spec009Exchange(apis.instances[0]!, actors.patient.cookie, offer.path)).status,
        ).toBe(200);
        await waitSpec009Envelope(f, 'offer');
        expect(
          (
            await spec009Exchange(
              apis.instances[1]!,
              actors.patient.cookie,
              '/patient-portal/notification-consent',
              'PUT',
              { granted: true, expectedVersion: 0, consentVersion: 'optin-v1' },
            )
          ).status,
        ).toBe(200);
        // Partial activation in this exact owned TEST database, SQL-only demo
        // capture. No SMTP or operational activation/attestation is performed.
        await withSpec009Oracle(f, async (prisma) => {
          await prisma.$transaction(async (tx) => {
            await acquireEligibilityBarrier(tx, 'EXCLUSIVE');
            const state = await tx.notificationMechanismState.findUniqueOrThrow({
              where: { id: 1 },
            });
            expect(state.codeContractVersion).toBe('spec007/v1');
            await tx.notificationMechanismState.update({
              where: { id: 1 },
              data: { enabled: true, activatedFrom: new Date(Date.now() - 1000) },
            });
          });
        });
        const seed = (
          await f.client.query(
            'SELECT (SELECT id FROM referral_origins LIMIT 1) AS origin,(SELECT hospital_record_id FROM account_hospital_links WHERE account_id=$1) AS patient,clock_timestamp() AS now',
            [actors.patient.accountId],
          )
        ).rows[0];
        const send = async (
          index: number,
          cookie: string,
          route: string,
          method: string,
          body: unknown,
          status: number,
          key?: string,
        ) => {
          const result = await spec009Exchange(
            apis.instances[index]!,
            cookie,
            route,
            method,
            body,
            { key },
          );
          expect(result.status, route + ' ' + JSON.stringify(result.body)).toBe(status);
          return result;
        };
        const received = await send(
          0,
          actors.admission.cookie,
          '/admin/referrals',
          'POST',
          {
            originId: seed.origin,
            folio: 'SYN-SPEC009-REFERRED',
            patientId: seed.patient,
            issueDate: seed.now.toISOString().slice(0, 10),
            requestedSpecialtyId: offer.specialtyId,
            sourceRef: 'SYN-SOURCE-001',
            sourceReceivedAt: seed.now.toISOString(),
          },
          201,
        );
        const root = '/admin/referrals/' + received.body.referralId,
          own = '/referrals/' + received.body.referralId;
        await send(
          1,
          actors.reviewer.cookie,
          root + '/start-review',
          'POST',
          { expectedVersion: 1 },
          200,
        );
        await send(
          0,
          actors.reviewer.cookie,
          root + '/decide',
          'POST',
          { expectedVersion: 2, decision: 'ACCEPT', reasonCode: 'ADMINISTRATIVE_REQUIREMENTS_MET' },
          200,
        );
        const options = await spec009Exchange(
          apis.instances[1]!,
          actors.patient.cookie,
          own + '/scheduling-options?expectedVersion=3',
        );
        expect(options.status).toBe(200);
        const grant = await send(
          0,
          actors.patient.cookie,
          own + '/scheduling-grants',
          'POST',
          {
            expectedVersion: 3,
            recipientOption: (options.body.items as { recipientOption: string }[])[0]!
              .recipientOption,
            targetSlotId: offer.slots[0]!.id,
            confirmed: true,
          },
          201,
        );
        const intent = { expectedVersion: 3, grantId: grant.body.grantId, confirmed: true },
          key = randomUUID();
        const booked = await send(
          1,
          actors.admission.cookie,
          root + '/schedule',
          'POST',
          intent,
          201,
          key,
        );
        const replay = await send(
          0,
          actors.admission.cookie,
          root + '/schedule',
          'POST',
          intent,
          201,
          key,
        );
        expect(replay.body).toEqual(booked.body);
        expect(replay.headers.get('idempotency-replayed')).toBe('true');
        const projection = await spec009Exchange(apis.instances[0]!, actors.patient.cookie, own);
        expect(projection.body).toMatchObject({
          programming: 'CONFIRMED',
          appointmentId: booked.body.appointmentId,
          ticketId: booked.body.ticketId,
        });
        const durable = (
          await f.client.query(
            `SELECT
        (SELECT count(*)::int FROM appointment_occupancies WHERE appointment_id=$1) AS occupancies,
        (SELECT count(*)::int FROM appointment_tickets t JOIN appointment_assignments a ON a.id=t.assignment_id WHERE a.appointment_id=$1) AS tickets,
        (SELECT count(*)::int FROM appointment_receipts WHERE actor_account_id=$2 AND operation='scheduleReferredAppointment') AS receipts,
        (SELECT count(*)::int FROM referral_events WHERE referral_id=$3 AND action='SCHEDULE') AS events,
        (SELECT count(*)::int FROM notification_source_snapshots WHERE appointment_id=$1 AND decision='ELIGIBLE') AS sources`,
            [booked.body.appointmentId, actors.admission.accountId, received.body.referralId],
          )
        ).rows[0];
        expect(durable).toEqual({ occupancies: 1, tickets: 1, receipts: 1, events: 1, sources: 1 });
        const end = performance.now() + 8000;
        let captures = 0;
        do {
          captures = (
            await f.client.query(
              'SELECT count(*)::int AS n FROM demo_mail_captures d JOIN administrative_notifications n ON n.id=d.notification_id WHERE n.source_snapshot_id IN (SELECT id FROM notification_source_snapshots WHERE appointment_id=$1)',
              [booked.body.appointmentId],
            )
          ).rows[0].n;
          if (captures) break;
          await delay(25);
        } while (performance.now() < end);
        expect(captures).toBe(1);
        await f.client.query(
          "DELETE FROM referral_scopes WHERE account_id=$1 AND action='schedule'",
          [actors.admission.accountId],
        );
        await send(0, actors.admission.cookie, root + '/schedule', 'POST', intent, 403, key);
        expect(
          (await f.client.query('SELECT count(*)::int AS n FROM demo_mail_captures')).rows[0].n,
        ).toBe(1);
        const after = await spec009Exchange(apis.instances[0]!, actors.patient.cookie, offer.path);
        expect(after.status).toBe(200);
        expect(after.body.total).toBe(2);
      } finally {
        await apis.close();
      }
    },
    { redis: true, twoApis: true },
  );
}, 120000);
