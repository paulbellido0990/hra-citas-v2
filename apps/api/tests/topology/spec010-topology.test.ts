import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = resolve(import.meta.dirname, '../../../..');
const composeFile = resolve(repoRoot, 'docker/docker-compose.deploy.yml');
const projectName = `hra-spec010-us1-${process.pid}`;
const edgePort = 18080;
const baseUrl = `http://127.0.0.1:${edgePort}`;

function runCompose(envFile: string, args: string[], input?: string): string {
  return execFileSync(
    'docker',
    ['compose', '-p', projectName, '-f', composeFile, '--env-file', envFile, ...args],
    {
      cwd: repoRoot,
      encoding: 'utf8',
      input,
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 240_000,
    },
  );
}

function runPsql(envFile: string, sql: string): string {
  return runCompose(
    envFile,
    [
      'exec',
      '-T',
      'postgres',
      'psql',
      '-U',
      'hra_deploy_synthetic',
      '-d',
      'hra_citas_v2_deploy',
      '-v',
      'ON_ERROR_STOP=1',
      '-tA',
    ],
    sql,
  ).trim();
}

async function fetchCsrfContext(sessionCookie: string) {
  const res = await fetch(`${baseUrl}/api/v1/auth/csrf-token`, {
    headers: { Origin: baseUrl, Cookie: sessionCookie },
    signal: AbortSignal.timeout(8000),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { csrfToken: string };
  const csrfCookies = res.headers.getSetCookie().map((c) => c.split(';')[0]);
  expect(csrfCookies.length).toBeGreaterThan(0);
  return {
    csrfToken: body.csrfToken,
    cookieHeader: [sessionCookie, ...csrfCookies].join('; '),
  };
}

async function edgeWrite(
  sessionCookie: string,
  route: string,
  method: 'POST' | 'PUT',
  payload: unknown,
) {
  const ctx = await fetchCsrfContext(sessionCookie);
  const res = await fetch(`${baseUrl}/api/v1${route}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Origin: baseUrl,
      Cookie: ctx.cookieHeader,
      'x-csrf-token': ctx.csrfToken,
      'Idempotency-Key': `spec010-${randomUUID()}`,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(10_000),
  });
  const body = (await res.json()) as Record<string, unknown>;
  return { status: res.status, body };
}

describe('SPEC-010 Phase 3 (US1 MVP): NGINX edge, stateless 2-replica balancing, and 100-contender booking integrity', () => {
  it('T008/T012 serves SPA + balances stateless sessions/RBAC/MFA/CSRF across api-1 & api-2 with 1x201 + 99x409 contention and isolated internal services', async () => {
    const envFile = resolve(tmpdir(), `hra-spec010-${randomUUID()}.env`);
    const syntheticEnv = [
      'DEPLOY_PROFILE=http',
      `NGINX_HTTP_PORT=${edgePort}`,
      'NGINX_HTTPS_PORT=18443',
      'TLS_CERT_PATH=',
      'TLS_KEY_PATH=',
      `WEB_BASE_URL=${baseUrl}`,
      'EDGE_SUBNET=10.210.10.0/24',
      'NGINX_EDGE_IP=10.210.10.10',
      'TRUST_PROXY=10.210.10.10',
      'COOKIE_SECURE=false',
      'API_NODE_ENV=test',
      'POSTGRES_USER=hra_deploy_synthetic',
      'POSTGRES_PASSWORD=synthetic_spec010_password_only',
      'POSTGRES_DB=hra_citas_v2_deploy',
      'CSRF_SECRET=synthetic_spec010_csrf_secret_minimum_32_chars_ok',
      'MFA_ENCRYPTION_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      'REPORT_SEAL_KEY=fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
      'SYNTHETIC_DATA_ONLY=true',
    ].join('\n');
    writeFileSync(envFile, syntheticEnv, 'utf8');

    try {
      runCompose(envFile, ['config', '-q']);
      runCompose(envFile, ['up', '-d', '--build', '--wait']);

      // 1. Network isolation: zero host ports published for api-1, api-2, postgres, redis
      for (const internalService of ['api-1', 'api-2', 'postgres', 'redis']) {
        let published = '';
        try {
          const port =
            internalService === 'postgres' ? '5432' : internalService === 'redis' ? '6379' : '4000';
          published = runCompose(envFile, ['port', internalService, port]).trim();
        } catch {
          published = '';
        }
        expect(
          published === '' || published === ':0',
          `${internalService} must not publish host ports (got "${published}")`,
        ).toBe(true);
      }
      const nginxPublished = runCompose(envFile, ['port', 'nginx', '8080']).trim();
      expect(nginxPublished).toContain(`:${edgePort}`);

      // 2. Edge health, SPA vs API 404 separation, and blocked internal probes
      const edgeHealth = await fetch(`${baseUrl}/edge-health`);
      expect(edgeHealth.status).toBe(200);
      expect(await edgeHealth.json()).toEqual({ status: 'ok' });

      for (const blocked of ['/health', '/ready']) {
        const res = await fetch(`${baseUrl}${blocked}`);
        expect(res.status).toBe(404);
      }

      const spaRoot = await fetch(`${baseUrl}/`);
      expect(spaRoot.status).toBe(200);
      expect(spaRoot.headers.get('content-type') ?? '').toContain('text/html');

      const spaDeep = await fetch(`${baseUrl}/login`);
      expect(spaDeep.status).toBe(200);
      expect(spaDeep.headers.get('content-type') ?? '').toContain('text/html');

      const apiMissing = await fetch(`${baseUrl}/api/v1/does-not-exist-spec010`);
      expect(apiMissing.status).toBe(404);
      expect(apiMissing.headers.get('content-type') ?? '').toContain('application/json');

      // 3. Seed official synthetic data + 100 synthetic patients + admin-MFA + admission-MFA via migrate container
      runCompose(envFile, [
        'run',
        '--rm',
        '-T',
        '--no-deps',
        '-e',
        'CSRF_SECRET=synthetic_spec010_csrf_secret_minimum_32_chars_ok',
        '-e',
        'MFA_ENCRYPTION_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
        '-e',
        'REPORT_SEAL_KEY=fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
        '-e',
        'COOKIE_SECURE=false',
        'migrate',
        'npm',
        'run',
        'db:seed:synthetic',
        '--workspace',
        'apps/api',
      ]);

      const seedScript = `
        import { Pool } from 'pg';
        import { PrismaPg } from '@prisma/adapter-pg';
        import { PrismaClient } from './apps/api/dist/generated/prisma/client.js';
        import { generateOpaqueToken } from './apps/api/dist/shared/security/tokens.js';
        import { hashPassword } from './apps/api/dist/shared/security/password.js';

        const pool = new Pool({ connectionString: process.env.DATABASE_URL });
        const prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
        const passwordHash = await hashPassword('Synthetic-spec010-only-password!');

        const makeActor = async (role, tag) => {
          const account = await prisma.digitalAccount.create({
            data: {
              email: tag + '@synthetic.hra.local',
              passwordHash,
              status: 'ACTIVE',
              contactVerifiedAt: new Date(),
              mfaStatus: role === 'PACIENTE' ? 'NOT_REQUIRED' : 'ENABLED',
              accountRoles: { create: { role: { connect: { code: role } } } },
            },
          });
          const token = generateOpaqueToken();
          await prisma.session.create({
            data: {
              accountId: account.id,
              tokenHash: token.tokenHash,
              authLevel: role === 'PACIENTE' ? 'STANDARD' : 'MFA_VERIFIED',
              idleExpiresAt: new Date(Date.now() + 1800000),
              absoluteExpiresAt: new Date(Date.now() + 14400000),
            },
          });
          return { accountId: account.id, cookie: 'hra_sid=' + token.rawToken };
        };

        const admin = await makeActor('ADMIN_SEGURIDAD', 'spec010-admin');
        const admission = await makeActor('ADMISION_HRA', 'spec010-admission');
        const patientCookies = [];
        for (let i = 0; i < 100; i++) {
          const p = await makeActor('PACIENTE', 'spec010-pat-' + i);
          const rec = await prisma.hospitalRecord.create({
            data: {
              syntheticDni: '97' + String(i).padStart(6, '0'),
              hraHistoryCode: 'HRA-SYN-S010-' + i,
              fullName: 'Paciente Sintetico S10 ' + i,
              isSynthetic: true,
              dataSource: 'DEMO_SEED',
            },
          });
          await prisma.accountHospitalLink.create({
            data: {
              accountId: p.accountId,
              hospitalRecordId: rec.id,
              linkedByAccountId: admission.accountId,
              reason: 'Fixture SPEC-010 sintetica',
            },
          });
          await prisma.$executeRaw\`INSERT INTO appointment_demo_eligibility(id,patient_id,modality,decision,valid_from,fixture_ref) VALUES(gen_random_uuid(),\${rec.id}::uuid,'SIS','ELIGIBLE',clock_timestamp()-interval '1 day','SPEC010_TEST')\`;
          patientCookies.push(p.cookie);
        }

        const room = await prisma.consultationRoom.findFirstOrThrow({ where: { code: 'CONS-101', isActive: true } });
        const [{ day }] = await prisma.$queryRaw\`WITH d AS(SELECT (clock_timestamp() AT TIME ZONE 'America/Lima')::date+1 AS at) SELECT (CASE WHEN extract(isodow FROM at)=7 THEN at+1 ELSE at END)::text AS day FROM d\`;
        console.log('SPEC010_SEED_JSON=' + JSON.stringify({
          adminCookie: admin.cookie,
          admissionCookie: admission.cookie,
          patientCookies,
          roomId: room.id,
          specialtyId: room.specialtyId,
          day,
        }));
        await prisma.$disconnect();
        await pool.end();
      `;

      const seedOutput = runCompose(envFile, [
        'run',
        '--rm',
        '-T',
        '--no-deps',
        'migrate',
        'node',
        '--input-type=module',
        '-e',
        seedScript,
      ]);
      const seedLine = seedOutput
        .split(/\r?\n/)
        .find((line) => line.startsWith('SPEC010_SEED_JSON='));
      expect(seedLine, `Seed output missing JSON: ${seedOutput}`).toBeTruthy();
      const seeded = JSON.parse(seedLine!.slice('SPEC010_SEED_JSON='.length)) as {
        adminCookie: string;
        admissionCookie: string;
        patientCookies: string[];
        roomId: string;
        specialtyId: string;
        day: string;
      };

      // Publish 1 single-capacity synthetic offer through NGINX using ADMISION_HRA + MFA + CSRF
      const physician = await edgeWrite(
        seeded.admissionCookie,
        '/admin/scheduling/physicians',
        'POST',
        {
          code: 'MED-SYN-S010',
          displayName: 'Medico Sintetico SPEC010',
          specialtyIds: [seeded.specialtyId],
        },
      );
      expect(physician.status).toBe(201);

      const avail = await edgeWrite(
        seeded.admissionCookie,
        `/admin/scheduling/physicians/${String(physician.body.id)}/availability`,
        'PUT',
        {
          expectedVersion: physician.body.version,
          reasonCode: 'SCHEDULE_CORRECTION',
          windows: [{ date: seeded.day, startLocal: '08:00', endLocal: '12:00' }],
        },
      );
      expect(avail.status).toBe(200);

      const draft = await edgeWrite(seeded.admissionCookie, '/admin/scheduling/schedules', 'POST', {
        date: seeded.day,
        shiftCode: 'AM',
        physicianId: physician.body.id,
        specialtyId: seeded.specialtyId,
        roomId: seeded.roomId,
        startLocal: '08:00',
        endLocal: '09:00',
        capacity: 1,
      });
      expect(draft.status).toBe(201);

      const published = await edgeWrite(
        seeded.admissionCookie,
        `/admin/scheduling/schedules/${String(draft.body.id)}/publish`,
        'POST',
        { expectedVersion: draft.body.version, reasonCode: 'SCHEDULE_CORRECTION' },
      );
      expect(published.status).toBe(200);

      const slotId = runPsql(
        envFile,
        `SELECT id FROM availability_slots WHERE schedule_id = '${String(draft.body.id)}' ORDER BY starts_at, id LIMIT 1;`,
      );
      expect(slotId).toMatch(/^[0-9a-f-]{36}$/i);

      // 4. Stateless sessions, RBAC, MFA, and CSRF across both replicas
      const patientHits = await Promise.all(
        Array.from({ length: 24 }, () =>
          fetch(`${baseUrl}/api/v1/catalogs/specialties`, {
            headers: { Cookie: seeded.patientCookies[0]! },
          }),
        ),
      );
      for (const res of patientHits) expect(res.status).toBe(200);

      // RBAC: patient denied on admin endpoint; admin with MFA allowed
      const patientAdminDenied = await fetch(`${baseUrl}/api/v1/admin/audit-logs/actions`, {
        headers: { Cookie: seeded.patientCookies[0]! },
      });
      expect(patientAdminDenied.status).toBe(403);

      const adminMfaAllowed = await fetch(`${baseUrl}/api/v1/admin/audit-logs/actions`, {
        headers: { Cookie: seeded.adminCookie },
      });
      expect(adminMfaAllowed.status).toBe(200);

      // CSRF: mutating request without token is rejected
      const missingCsrf = await fetch(`${baseUrl}/api/v1/appointments`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: seeded.patientCookies[0]!,
        },
        body: JSON.stringify({ targetSlotId: slotId, modality: 'SIS', confirmed: true }),
      });
      expect(missingCsrf.status).toBe(403);

      // Verify NGINX distributed traffic across BOTH api-1 and api-2 (via structured JSON upstream_addr logs)
      const nginxLogs = runCompose(envFile, ['logs', '--no-color', 'nginx']);
      const upstreams = new Set<string>();
      for (const line of nginxLogs.split(/\r?\n/)) {
        const match = line.match(/"upstream_addr":"([^"]+)"/);
        if (match?.[1] && match[1] !== '-') {
          upstreams.add(match[1]);
        }
      }
      expect(
        upstreams.size,
        `Expected traffic distributed across 2 replicas, saw: ${[...upstreams].join(', ')}`,
      ).toBeGreaterThanOrEqual(2);

      // 5. 100 concurrent contenders through NGINX for 1 slot -> exactly 1x201 + 99x409, 0x5xx
      const csrfContexts = await Promise.all(
        seeded.patientCookies.map((cookie) => fetchCsrfContext(cookie)),
      );
      const bookingReplies = await Promise.all(
        csrfContexts.map((ctx, idx) =>
          fetch(`${baseUrl}/api/v1/appointments`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Origin: baseUrl,
              Cookie: ctx.cookieHeader,
              'x-csrf-token': ctx.csrfToken,
              'Idempotency-Key': `spec010-contender-${idx}-${randomUUID()}`,
            },
            body: JSON.stringify({ targetSlotId: slotId, modality: 'SIS', confirmed: true }),
            signal: AbortSignal.timeout(15_000),
          }),
        ),
      );

      const counts = new Map<number, number>();
      for (const reply of bookingReplies) {
        counts.set(reply.status, (counts.get(reply.status) ?? 0) + 1);
      }
      expect(counts.get(201) ?? 0, `Status breakdown: ${JSON.stringify([...counts])}`).toBe(1);
      expect(counts.get(409) ?? 0, `Status breakdown: ${JSON.stringify([...counts])}`).toBe(99);

      const appointmentCount = Number(runPsql(envFile, 'SELECT count(*)::int FROM appointments;'));
      expect(appointmentCount).toBe(1);
    } finally {
      try {
        runCompose(envFile, ['down', '-v', '--remove-orphans']);
      } finally {
        rmSync(envFile, { force: true });
      }
    }
  }, 300_000);
});
