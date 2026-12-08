import { createHash, randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';

const seed = `INSERT INTO hra_establishment(id,institutional_code,name,address,contact_channel,general_hours,updated_at)
 VALUES($1,'HRA-SYNTHETIC','HRA TEST','Synthetic TEST address','synthetic.invalid','TEST',now())`;
const repositoryPath = '../../src/modules/reports/' + 'report-admission-guard.repository.js';

it('installs four physical slots, protects ownership and admits four reports globally across instances', async () => {
  await withSpec009GenerationDatabase(async (f) => {
    await f.migrate(false);
    expect(
      (await f.client.query("SELECT to_regclass('public.report_admission_guard') AS name")).rows[0]
        .name,
    ).toBe('report_admission_guard');
    await f.client.query(seed, [f.hraId]);
    expect(await f.bootstrap(f.hraId)).toContain('BOOTSTRAP_GENERATIONS_67_GUARDS_4_PASS');
    const {
      claimReportGuard,
      releaseReportGuard,
      reportSessionDigest,
      assertReportGuardBootstrap,
    } = await import(repositoryPath);
    await assertReportGuardBootstrap(f.client, f.hraId);
    const slots = (await f.client.query('SELECT * FROM report_admission_guard ORDER BY slot')).rows;
    expect(slots.map((row) => row.slot)).toEqual([1, 2, 3, 4]);
    expect(
      slots.every((row) =>
        [
          row.token,
          row.session_digest,
          row.owner_run_id,
          row.owner_instance_id,
          row.acquired_at,
        ].every((value) => value === null),
      ),
    ).toBe(true);
    const session = randomUUID();
    const digest = reportSessionDigest(f.hraId.toUpperCase(), session.toUpperCase());
    expect(digest).toBe(
      createHash('sha256')
        .update(JSON.stringify(['spec009-report-session-v1', f.hraId, session]))
        .digest('hex'),
    );
    expect(reportSessionDigest(f.hraId, session)).toBe(digest);
    expect(() => reportSessionDigest(f.hraId, 'cookie-or-hmac-secret')).toThrow();

    await f.client.query('GRANT SELECT ON report_admission_guard TO spec009_api');
    await f.client.query(
      'GRANT EXECUTE ON FUNCTION spec009_claim_report_guard(uuid,text,uuid,uuid,uuid),spec009_release_report_guard(uuid,smallint,uuid,uuid,uuid) TO spec009_api',
    );
    const owner = {
      establishmentId: f.hraId,
      sessionDigest: digest,
      token: randomUUID(),
      ownerRunId: f.runId,
      ownerInstanceId: randomUUID(),
    };
    const left = await f.connect();
    const right = await f.connect();
    try {
      await left.query('BEGIN');
      await right.query('BEGIN');
      await left.query("SET LOCAL statement_timeout='1s'");
      await right.query("SET LOCAL statement_timeout='1s'");
      expect((await claimReportGuard(left, owner))?.slot).toBe(1);
      // Left deliberately keeps the initiating transaction open. Same-session
      // acquisition must try-lock and return, never wait for its COMMIT.
      expect(
        await claimReportGuard(right, {
          ...owner,
          token: randomUUID(),
          ownerInstanceId: randomUUID(),
        }),
      ).toBeNull();
      // A different session skips the physically locked first slot.
      expect(
        (
          await claimReportGuard(right, {
            ...owner,
            token: randomUUID(),
            sessionDigest: reportSessionDigest(f.hraId, randomUUID()),
            ownerInstanceId: randomUUID(),
          })
        )?.slot,
      ).toBe(2);
    } finally {
      await left.query('ROLLBACK');
      await right.query('ROLLBACK');
      await left.end();
      await right.end();
    }
    await f.client.query('SET ROLE spec009_api');
    let claimed;
    try {
      for (const sql of [
        'INSERT INTO report_admission_guard(establishment_id,slot) VALUES(gen_random_uuid(),1)',
        'DELETE FROM report_admission_guard',
        'UPDATE report_admission_guard SET token=gen_random_uuid()',
      ]) {
        await expect(f.client.query(sql)).rejects.toMatchObject({ code: '42501' });
      }
      await expect(
        f.client.query('SELECT spec009_bootstrap_report_guards($1::uuid)', [f.hraId]),
      ).rejects.toMatchObject({ code: '42501' });
      claimed = await claimReportGuard(f.client, owner);
      expect(claimed?.slot).toBe(1);
      expect(
        await claimReportGuard(f.client, {
          ...owner,
          token: randomUUID(),
          ownerRunId: randomUUID(),
          ownerInstanceId: randomUUID(),
        }),
      ).toBeNull();
      const occupied = [{ ...owner, slot: claimed.slot }];
      for (let i = 0; i < 3; i++) {
        const next = {
          ...owner,
          token: randomUUID(),
          sessionDigest: reportSessionDigest(f.hraId, randomUUID()),
          ownerInstanceId: randomUUID(),
        };
        const slot = await claimReportGuard(f.client, next);
        expect(slot?.slot).toBe(i + 2);
        occupied.push({ ...next, slot: slot.slot });
      }
      expect(
        await claimReportGuard(f.client, {
          ...owner,
          token: randomUUID(),
          sessionDigest: reportSessionDigest(f.hraId, randomUUID()),
        }),
      ).toBeNull();
      expect(await releaseReportGuard(f.client, { ...occupied[0], token: randomUUID() })).toBe(
        false,
      );
      expect(
        await releaseReportGuard(f.client, { ...occupied[0], ownerInstanceId: randomUUID() }),
      ).toBe(false);
      expect(await releaseReportGuard(f.client, occupied[0])).toBe(true);
      const next = {
        ...owner,
        token: randomUUID(),
        sessionDigest: reportSessionDigest(f.hraId, randomUUID()),
        ownerInstanceId: randomUUID(),
      };
      expect((await claimReportGuard(f.client, next))?.slot).toBe(1);
      expect(await releaseReportGuard(f.client, occupied[0])).toBe(false);
      expect(await releaseReportGuard(f.client, { ...next, slot: 1 })).toBe(true);
      for (const guard of occupied.slice(1))
        expect(await releaseReportGuard(f.client, guard)).toBe(true);
    } finally {
      await f.client.query('RESET ROLE');
    }

    // Constraints are checked as migrator too, independently of API grants.
    for (const sql of [
      'UPDATE report_admission_guard SET token=gen_random_uuid() WHERE slot=1',
      'UPDATE report_admission_guard SET slot=5 WHERE slot=1',
      "UPDATE report_admission_guard SET session_digest=repeat('A',64),token=gen_random_uuid(),owner_run_id=gen_random_uuid(),owner_instance_id=gen_random_uuid(),acquired_at=now() WHERE slot=1",
    ])
      await expect(f.client.query(sql)).rejects.toMatchObject({ code: '23514' });
    await expect(
      f.client.query('INSERT INTO report_admission_guard(establishment_id,slot) VALUES($1,1)', [
        f.hraId,
      ]),
    ).rejects.toMatchObject({ code: '23505' });
    await expect(
      f.client.query('INSERT INTO report_admission_guard(establishment_id,slot) VALUES($1,1)', [
        randomUUID(),
      ]),
    ).rejects.toMatchObject({ code: '23503' });
    await f.client.query(
      'UPDATE report_admission_guard SET token=$1,session_digest=$2,owner_run_id=$3,owner_instance_id=$4,acquired_at=now() WHERE slot=1',
      [owner.token, digest, f.runId, owner.ownerInstanceId],
    );
    await expect(
      f.client.query('UPDATE report_admission_guard SET token=$1 WHERE slot=1', [randomUUID()]),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      f.client.query(
        'UPDATE report_admission_guard SET token=$1,session_digest=$2,owner_run_id=$3,owner_instance_id=$4,acquired_at=now() WHERE slot=2',
        [randomUUID(), digest, f.runId, owner.ownerInstanceId],
      ),
    ).rejects.toMatchObject({ code: '23505' });
    await expect(
      f.client.query(
        'UPDATE report_admission_guard SET token=$1,session_digest=$2,owner_run_id=$3,owner_instance_id=$4,acquired_at=now() WHERE slot=2',
        [owner.token, 'f'.repeat(64), f.runId, owner.ownerInstanceId],
      ),
    ).rejects.toMatchObject({ code: '23505' });
    const before = (await f.client.query('SELECT * FROM report_admission_guard ORDER BY slot'))
      .rows;
    await f.bootstrap(f.hraId);
    expect(
      (await f.client.query('SELECT * FROM report_admission_guard ORDER BY slot')).rows,
    ).toEqual(before);
    await f.client.query('DELETE FROM report_admission_guard WHERE slot=4');
    await expect(assertReportGuardBootstrap(f.client, f.hraId)).rejects.toThrow(
      /incomplete|bootstrap/i,
    );
    await expect(claimReportGuard(f.client, { ...owner, token: randomUUID() })).rejects.toThrow();
    await expect(
      f.client.query('SELECT spec009_bootstrap_report_guards($1::uuid)', [f.hraId]),
    ).rejects.toMatchObject({ code: '23514' });
    // All initiating calls above have acknowledged termination; release only
    // this repository fixture's remaining exact owner before isolated teardown.
    expect(await releaseReportGuard(f.client, { ...owner, slot: 1 })).toBe(true);
  });
}, 120_000);

it('upgrades a populated immutable 0021 and preserves its data and generation values', async () => {
  await withSpec009GenerationDatabase(async (f) => {
    await f.migrate(21);
    await f.client.query(seed, [f.hraId]);
    await f.client.query('SELECT spec009_bootstrap_cache_generations($1::uuid)', [f.hraId]);
    await f.client.query(
      "UPDATE cache_generations SET generation=9007199254740993 WHERE family='rooms'",
    );
    const before = (await f.client.query('SELECT * FROM cache_generations ORDER BY family,shard'))
      .rows;
    await f.migrate(false);
    expect(
      (await f.client.query('SELECT * FROM cache_generations ORDER BY family,shard')).rows,
    ).toEqual(before);
    expect(
      (await f.client.query('SELECT slot FROM report_admission_guard ORDER BY slot')).rows.map(
        (row) => row.slot,
      ),
    ).toEqual([1, 2, 3, 4]);
  });
}, 120_000);
