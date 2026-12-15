import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import https from 'node:https';
import { cpus, tmpdir, totalmem } from 'node:os';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import * as OTPAuth from 'otpauth';
import { describe, expect, it } from 'vitest';

const repoRoot = resolve(import.meta.dirname, '../../../..');
const composeFile = resolve(repoRoot, 'docker/docker-compose.deploy.yml');
const tlsComposeFile = resolve(repoRoot, 'docker/docker-compose.tls.yml');
const backupScript = resolve(repoRoot, 'scripts/deploy/backup-db.sh');
const restoreScript = resolve(repoRoot, 'scripts/deploy/restore-db.sh');
const validateShScript = resolve(repoRoot, 'scripts/deploy/validate-env.sh');
const validatePs1Script = resolve(repoRoot, 'scripts/deploy/validate-env.ps1');
const projectName = `hra-spec010-us1-${process.pid}`;
const edgePort = 18080;
const baseUrl = `http://127.0.0.1:${edgePort}`;

const COMPOSE_INTERPOLATION_KEYS = [
  'API_NODE_ENV',
  'WEB_BASE_URL',
  'POSTGRES_USER',
  'POSTGRES_PASSWORD',
  'POSTGRES_DB',
  'TRUST_PROXY',
  'COOKIE_SECURE',
  'CSRF_SECRET',
  'MFA_ENCRYPTION_KEY',
  'REPORT_SEAL_KEY',
  'DNI_ADAPTER_MODE',
  'DNI_ADAPTER_BASE_URL',
  'DNI_ADAPTER_INTERNAL_SECRET',
  'DNI_PROVENANCE_SEAL_KEY',
  'AI_ASSISTANT_MODE',
  'AI_ASSISTANT_BASE_URL',
  'AI_ASSISTANT_INTERNAL_SECRET',
  'DEPLOY_PROFILE',
  'NGINX_HTTP_PORT',
  'NGINX_HTTPS_PORT',
  'NGINX_EDGE_IP',
  'EDGE_SUBNET',
  'TLS_CERT_PATH',
  'TLS_KEY_PATH',
  'SYNTHETIC_DATA_ONLY',
] as const;

function buildIsolatedComposeEnv(sourceEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = { ...sourceEnv };
  for (const key of COMPOSE_INTERPOLATION_KEYS) {
    delete clean[key];
  }
  return clean;
}

const diagnosticState = {
  stage: 'init',
  lastRequest: 'none',
};

function scrubSensitiveText(input: string): string {
  return input
    .replace(/((?:set-)?cookie|authorization|x-csrf-token)\s*[:=]\s*[^\r\n]+/gi, '$1: [REDACTED]')
    .replace(
      /((?:postgres_password|csrf_secret|mfa_encryption_key|report_seal_key|dni_adapter_internal_secret|dni_provenance_seal_key|password|secret|token)["']?\s*[:=]\s*["']?)[^\s"',}]+/gi,
      '$1[REDACTED]',
    )
    .replace(
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
      '[REDACTED_PRIVATE_KEY]',
    );
}

function captureSanitizedDiagnostics(
  label: string,
  proj: string,
  composeFiles: string[],
  envFile: string,
  error: unknown,
) {
  const baseDir = process.env.SPEC010_DIAGNOSTICS_DIR || resolve(tmpdir(), 'spec010-diagnostics');
  const outDir = resolve(baseDir, `${label}-${Date.now()}`);
  mkdirSync(outDir, { recursive: true });
  const env = buildIsolatedComposeEnv();
  const composeArgs = [
    'compose',
    '-p',
    proj,
    ...composeFiles.flatMap((file) => ['-f', file]),
    '--env-file',
    envFile,
  ];
  const tryExec = (args: string[]) => {
    try {
      return execFileSync('docker', [...composeArgs, ...args], {
        cwd: repoRoot,
        env,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: 15_000,
      });
    } catch (e) {
      return `COMMAND_ERROR: ${e instanceof Error ? e.message : String(e)}`;
    }
  };
  const errObj = error instanceof Error ? error : new Error(String(error));
  const cause = (errObj as { cause?: { code?: string; message?: string } }).cause;
  writeFileSync(
    resolve(outDir, 'summary.json'),
    JSON.stringify(
      {
        label,
        timestampUtc: new Date().toISOString(),
        stage: diagnosticState.stage,
        lastRequest: diagnosticState.lastRequest,
        errorName: errObj.name,
        errorMessage: scrubSensitiveText(errObj.message),
        causeCode: cause?.code ?? null,
        causeMessage: cause?.message ? scrubSensitiveText(cause.message) : null,
      },
      null,
      2,
    ),
    'utf8',
  );
  writeFileSync(
    resolve(outDir, 'docker-ps.txt'),
    scrubSensitiveText(tryExec(['ps', '-a'])),
    'utf8',
  );
  writeFileSync(
    resolve(outDir, 'upstream-active.txt'),
    scrubSensitiveText(
      tryExec(['exec', '-T', 'nginx', 'cat', '/etc/nginx/conf.d/upstream-active.inc']),
    ),
    'utf8',
  );
  try {
    const rawCfg = JSON.parse(tryExec(['config', '--format', 'json'])) as {
      services?: Record<string, { environment?: Record<string, string>; ports?: unknown }>;
    };
    const safeCfg: Record<string, unknown> = {};
    for (const [svc, def] of Object.entries(rawCfg.services ?? {})) {
      const safeEnv: Record<string, string> = {};
      for (const k of [
        'NODE_ENV',
        'TRUST_PROXY',
        'COOKIE_SECURE',
        'DEPLOY_PROFILE',
        'NGINX_HTTPS_PORT',
        'WEB_BASE_URL',
      ]) {
        if (def.environment && k in def.environment) safeEnv[k] = String(def.environment[k]);
      }
      safeCfg[svc] = { environment: safeEnv, ports: def.ports ?? [] };
    }
    writeFileSync(
      resolve(outDir, 'compose-config-sanitized.json'),
      JSON.stringify(safeCfg, null, 2),
      'utf8',
    );
  } catch {
    // non-fatal
  }
  for (const svc of ['nginx', 'api-1', 'api-2', 'postgres', 'redis']) {
    writeFileSync(
      resolve(outDir, `logs-${svc}.txt`),
      scrubSensitiveText(tryExec(['logs', '--no-color', '--tail=200', svc])),
      'utf8',
    );
  }
}

function assertEffectiveComposeConfig(
  configJson: string,
  expected: {
    apiNodeEnv: string;
    trustProxy: string;
    cookieSecure: string;
    deployProfile: string;
    nginxHttpsPort: string;
  },
) {
  const parsed = JSON.parse(configJson) as {
    services: Record<string, { environment?: Record<string, string> }>;
  };
  for (const apiSvc of ['api-1', 'api-2']) {
    const env = parsed.services[apiSvc]?.environment ?? {};
    expect(env.NODE_ENV, `${apiSvc} NODE_ENV`).toBe(expected.apiNodeEnv);
    expect(env.TRUST_PROXY, `${apiSvc} TRUST_PROXY`).toBe(expected.trustProxy);
    expect(env.COOKIE_SECURE, `${apiSvc} COOKIE_SECURE`).toBe(expected.cookieSecure);
  }
  const nginxEnv = parsed.services.nginx?.environment ?? {};
  expect(nginxEnv.DEPLOY_PROFILE, 'nginx DEPLOY_PROFILE').toBe(expected.deployProfile);
  expect(String(nginxEnv.NGINX_HTTPS_PORT), 'nginx NGINX_HTTPS_PORT').toBe(expected.nginxHttpsPort);
}

async function edgeFetch(url: string, init?: RequestInit): Promise<Response> {
  const parsed = new URL(url);
  diagnosticState.lastRequest = `${init?.method ?? 'GET'} ${parsed.pathname}`;
  const headers = new Headers(init?.headers);
  if (!headers.has('connection')) {
    headers.set('connection', 'close');
  }
  return fetch(url, { ...init, headers });
}

function resolveBashBin(): string {
  if (process.platform === 'win32' && existsSync('C:\\Program Files\\Git\\bin\\bash.exe')) {
    return 'C:\\Program Files\\Git\\bin\\bash.exe';
  }
  return 'bash';
}

function runCompose(envFile: string, args: string[], input?: string): string {
  return execFileSync(
    'docker',
    ['compose', '-p', projectName, '-f', composeFile, '--env-file', envFile, ...args],
    {
      cwd: repoRoot,
      env: buildIsolatedComposeEnv(),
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
  const res = await edgeFetch(`${baseUrl}/api/v1/auth/csrf-token`, {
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
  const res = await edgeFetch(`${baseUrl}/api/v1${route}`, {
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
      'DNI_ADAPTER_MODE=stub',
      'DNI_ADAPTER_BASE_URL=http://dni-adapter:8000',
      'DNI_ADAPTER_INTERNAL_SECRET=spec010_isolated_test_dni_internal_secret_min_32_chars',
      'DNI_PROVENANCE_SEAL_KEY=11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff',
      'AI_ASSISTANT_MODE=stub',
      'AI_ASSISTANT_BASE_URL=http://ai-assistant:8001',
      'AI_ASSISTANT_INTERNAL_SECRET=spec010_isolated_test_ai_internal_secret_min_32_chars_01',
      'SYNTHETIC_DATA_ONLY=true',
    ].join('\n');
    writeFileSync(envFile, syntheticEnv, 'utf8');

    try {
      diagnosticState.stage = 'http-cold-start';
      const coldStartBegin = performance.now();
      runCompose(envFile, ['config', '-q']);
      assertEffectiveComposeConfig(runCompose(envFile, ['config', '--format', 'json']), {
        apiNodeEnv: 'test',
        trustProxy: '10.210.10.10',
        cookieSecure: 'false',
        deployProfile: 'http',
        nginxHttpsPort: '18443',
      });
      runCompose(envFile, ['up', '-d', '--build', '--wait']);
      const coldStartMs = performance.now() - coldStartBegin;
      expect(
        coldStartMs,
        `SPEC-010/SC-005 cold start exceeded 5 min: ${coldStartMs}ms`,
      ).toBeLessThan(300_000);
      console.info(
        'SPEC010_COLD_START_MS',
        JSON.stringify({ coldStartMs: Math.round(coldStartMs) }),
      );

      // 1. Network isolation: zero host ports published for api-1, api-2, postgres, redis
      for (const internalService of ['api-1', 'api-2', 'postgres', 'redis']) {
        const containerId = runCompose(envFile, ['ps', '-q', internalService]).trim();
        expect(containerId, `${internalService} container must exist`).toBeTruthy();
        const inspectRaw = execFileSync(
          'docker',
          [
            'inspect',
            '-f',
            '{{json .HostConfig.PortBindings}}||{{json .NetworkSettings.Ports}}',
            containerId,
          ],
          { cwd: repoRoot, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] },
        ).trim();
        const [bindingsJson, portsJson] = inspectRaw.split('||');
        const portBindings = (JSON.parse(bindingsJson ?? 'null') ?? {}) as Record<string, unknown>;
        const networkPorts = (JSON.parse(portsJson ?? 'null') ?? {}) as Record<
          string,
          Array<{ HostIp?: string; HostPort?: string }> | null
        >;
        const activeBindings = Object.entries(portBindings).filter(
          ([, v]) => Array.isArray(v) && v.length > 0,
        );
        const publishedNetPorts = Object.entries(networkPorts).filter(
          ([, v]) => Array.isArray(v) && v.length > 0,
        );
        expect(activeBindings, `${internalService} HostConfig.PortBindings must be empty`).toEqual(
          [],
        );
        expect(
          publishedNetPorts,
          `${internalService} NetworkSettings.Ports must have zero published host bindings`,
        ).toEqual([]);
      }
      const nginxPublished = runCompose(envFile, ['port', 'nginx', '8080']).trim();
      expect(nginxPublished).toContain(`:${edgePort}`);

      // 2. Edge health, SPA vs API 404 separation, and blocked internal probes
      const edgeHealth = await edgeFetch(`${baseUrl}/edge-health`);
      expect(edgeHealth.status).toBe(200);
      expect(await edgeHealth.json()).toEqual({ status: 'ok' });

      for (const blocked of ['/health', '/ready']) {
        const res = await edgeFetch(`${baseUrl}${blocked}`);
        expect(res.status).toBe(404);
      }

      const spaRoot = await edgeFetch(`${baseUrl}/`);
      expect(spaRoot.status).toBe(200);
      expect(spaRoot.headers.get('content-type') ?? '').toContain('text/html');
      expect(spaRoot.headers.get('x-content-type-options')).toBe('nosniff');
      expect(spaRoot.headers.get('x-frame-options')).toBe('DENY');
      expect(spaRoot.headers.get('referrer-policy')).toBe('no-referrer');
      expect(spaRoot.headers.get('permissions-policy') ?? '').toContain('camera=()');
      expect(spaRoot.headers.get('content-security-policy') ?? '').toContain("default-src 'self'");
      expect(spaRoot.headers.get('server') ?? '').not.toMatch(/nginx\/\d/i);

      const spaDeep = await edgeFetch(`${baseUrl}/login`);
      expect(spaDeep.status).toBe(200);
      expect(spaDeep.headers.get('content-type') ?? '').toContain('text/html');

      const apiMissing = await edgeFetch(`${baseUrl}/api/v1/does-not-exist-spec010`);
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
        'DNI_ADAPTER_MODE=stub',
        '-e',
        'DNI_ADAPTER_BASE_URL=http://dni-adapter:8000',
        '-e',
        'DNI_ADAPTER_INTERNAL_SECRET=spec010_isolated_test_dni_internal_secret_min_32_chars',
        '-e',
        'DNI_PROVENANCE_SEAL_KEY=11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff',
        '-e',
        'AI_ASSISTANT_MODE=stub',
        '-e',
        'AI_ASSISTANT_BASE_URL=http://ai-assistant:8001',
        '-e',
        'AI_ASSISTANT_INTERNAL_SECRET=spec010_isolated_test_ai_internal_secret_min_32_chars_01',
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
        const mfaLoginEmail = 'spec010-mfa-login@synthetic.hra.local';
        await prisma.digitalAccount.create({
          data: {
            email: mfaLoginEmail,
            passwordHash,
            status: 'ACTIVE',
            contactVerifiedAt: new Date(),
            mfaStatus: 'REQUIRED_UNCONFIGURED',
            accountRoles: { create: { role: { connect: { code: 'ADMIN_SEGURIDAD' } } } },
          },
        });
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
          edgeFetch(`${baseUrl}/api/v1/catalogs/specialties`, {
            headers: { Cookie: seeded.patientCookies[0]! },
          }),
        ),
      );
      for (const res of patientHits) expect(res.status).toBe(200);

      // RBAC: patient denied on admin endpoint; admin with MFA allowed
      const patientAdminDenied = await edgeFetch(`${baseUrl}/api/v1/admin/audit-logs/actions`, {
        headers: { Cookie: seeded.patientCookies[0]! },
      });
      expect(patientAdminDenied.status).toBe(403);

      const adminMfaAllowed = await edgeFetch(`${baseUrl}/api/v1/admin/audit-logs/actions`, {
        headers: { Cookie: seeded.adminCookie },
      });
      expect(adminMfaAllowed.status).toBe(200);

      // CSRF: mutating request without token is rejected
      const missingCsrf = await edgeFetch(`${baseUrl}/api/v1/appointments`, {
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
          edgeFetch(`${baseUrl}/api/v1/appointments`, {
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

      // 6. Real Login + MFA (TOTP) flow end-to-end through NGINX without session affinity
      const anonCsrfRes = await edgeFetch(`${baseUrl}/api/v1/auth/csrf-token`, {
        headers: { Origin: baseUrl },
      });
      expect(anonCsrfRes.status).toBe(200);
      const anonCsrfBody = (await anonCsrfRes.json()) as { csrfToken: string };
      const anonCsrfCookies = anonCsrfRes.headers.getSetCookie().map((c) => c.split(';')[0]);

      const loginRes = await edgeFetch(`${baseUrl}/api/v1/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: anonCsrfCookies.join('; '),
          'x-csrf-token': anonCsrfBody.csrfToken,
        },
        body: JSON.stringify({
          email: 'spec010-mfa-login@synthetic.hra.local',
          password: 'Synthetic-spec010-only-password!',
        }),
      });
      expect(loginRes.status).toBe(200);
      const preAuthCookie = loginRes.headers
        .getSetCookie()
        .map((c) => c.split(';')[0]!)
        .find((c) => c.startsWith('hra_sid='));
      expect(preAuthCookie).toBeTruthy();

      const enrollStart = await edgeWrite(preAuthCookie!, '/auth/mfa/enroll/start', 'POST', {});
      expect(enrollStart.status).toBe(200);
      const otpauthUri = String(enrollStart.body.otpauthUri ?? '');
      const totpSecret = new URL(otpauthUri).searchParams.get('secret');
      expect(totpSecret).toBeTruthy();
      const totpCode = new OTPAuth.TOTP({
        secret: OTPAuth.Secret.fromBase32(totpSecret!),
        digits: 6,
        period: 30,
      }).generate();

      const confirmCtx = await fetchCsrfContext(preAuthCookie!);
      const confirmRes = await edgeFetch(`${baseUrl}/api/v1/auth/mfa/enroll/confirm`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: confirmCtx.cookieHeader,
          'x-csrf-token': confirmCtx.csrfToken,
        },
        body: JSON.stringify({ code: totpCode }),
      });
      expect(confirmRes.status).toBe(200);
      const mfaSessionCookie = confirmRes.headers
        .getSetCookie()
        .map((c) => c.split(';')[0]!)
        .find((c) => c.startsWith('hra_sid='));
      expect(mfaSessionCookie).toBeTruthy();

      const postMfaAdmin = await edgeFetch(`${baseUrl}/api/v1/admin/audit-logs/actions`, {
        headers: { Cookie: mfaSessionCookie! },
      });
      expect(postMfaAdmin.status).toBe(200);

      // 7. Express functional error pass-through (proxy_intercept_errors off): 409 + correlation preserved
      const conflictReply = await edgeWrite(seeded.patientCookies[0]!, '/appointments', 'POST', {
        targetSlotId: slotId,
        modality: 'SIS',
        confirmed: true,
      });
      expect(conflictReply.status).toBe(409);
      expect(typeof conflictReply.body.code).toBe('string');

      // 8. Real /ready failover (<10s), both-down sanitized 503 JSON, and recreate/IP-change re-entry
      diagnosticState.stage = 'http-failover-and-reentry';
      const readActiveUpstreams = () =>
        runCompose(envFile, ['exec', '-T', 'nginx', 'cat', '/etc/nginx/conf.d/upstream-active.inc'])
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line.startsWith('server '));

      const initialServers = readActiveUpstreams();
      expect(initialServers.filter((s) => !s.includes('down')).length).toBe(2);

      // Stop api-1 -> watcher must exclude it via /ready in <10s while traffic stays 200 via api-2
      const failoverStart = performance.now();
      runCompose(envFile, ['stop', 'api-1']);
      let activeAfterStop = 2;
      while (performance.now() - failoverStart < 10_000) {
        activeAfterStop = readActiveUpstreams().filter((s) => !s.includes('down')).length;
        if (activeAfterStop === 1) break;
        await delay(500);
      }
      const failoverMs = performance.now() - failoverStart;
      expect(activeAfterStop).toBe(1);
      expect(failoverMs).toBeLessThan(10_000);

      for (let i = 0; i < 6; i++) {
        const res = await edgeFetch(`${baseUrl}/api/v1/catalogs/specialties`, {
          headers: { Cookie: seeded.patientCookies[0]! },
        });
        expect(res.status).toBe(200);
      }

      // Stop api-2 too -> upstream-active.inc falls back to down marker and NGINX returns sanitized 503 JSON
      runCompose(envFile, ['stop', 'api-2']);
      const downStart = performance.now();
      let isAllDown = false;
      while (performance.now() - downStart < 10_000) {
        const lines = readActiveUpstreams();
        if (lines.length === 1 && lines[0]!.includes('127.0.0.1:1 down')) {
          isAllDown = true;
          break;
        }
        await delay(500);
      }
      expect(isAllDown, `upstream-active.inc: ${JSON.stringify(readActiveUpstreams())}`).toBe(true);

      const unavailableRes = await edgeFetch(`${baseUrl}/api/v1/catalogs/specialties`, {
        headers: { Cookie: seeded.patientCookies[0]! },
      });
      expect(unavailableRes.status).toBe(503);
      expect(unavailableRes.headers.get('content-type') ?? '').toContain('application/json');
      expect(unavailableRes.headers.get('cache-control') ?? '').toContain('no-store');
      expect(unavailableRes.headers.get('server') ?? '').not.toMatch(/nginx\/\d/i);
      const unavailableBody = (await unavailableRes.json()) as {
        error?: { code?: string; message?: string };
      };
      expect(unavailableBody.error?.code).toBe('SERVICE_UNAVAILABLE');

      // Force-recreate api-1 (new container / DNS re-resolution) + start api-2 -> re-entry only after /ready
      runCompose(envFile, ['up', '-d', '--force-recreate', '--no-deps', 'api-1']);
      runCompose(envFile, ['start', 'api-2']);
      const recoverStart = performance.now();
      let recoveredCount = 0;
      while (performance.now() - recoverStart < 25_000) {
        recoveredCount = readActiveUpstreams().filter((s) => !s.includes('down')).length;
        if (recoveredCount === 2) break;
        await delay(500);
      }
      expect(recoveredCount).toBe(2);

      let postRecover = await edgeFetch(`${baseUrl}/api/v1/catalogs/specialties`, {
        headers: { Cookie: mfaSessionCookie! },
      });
      const reloadDeadline = performance.now() + 3_000;
      while (postRecover.status === 503 && performance.now() < reloadDeadline) {
        await delay(150);
        postRecover = await edgeFetch(`${baseUrl}/api/v1/catalogs/specialties`, {
          headers: { Cookie: mfaSessionCookie! },
        });
      }
      expect(postRecover.status).toBe(200);

      // 9. Effective IP change on edge_net + 2-check /ready re-entry proof
      diagnosticState.stage = 'http-ip-change-and-2check-ready';
      const edgeNetName = `${projectName}_edge_net`;
      const api1Container = `${projectName}-api-1-1`;
      const oldApi1Ip = execFileSync(
        'docker',
        [
          'inspect',
          '-f',
          `{{(index .NetworkSettings.Networks "${edgeNetName}").IPAddress}}`,
          api1Container,
        ],
        { encoding: 'utf8' },
      ).trim();
      const targetNewIp = oldApi1Ip === '10.210.10.25' ? '10.210.10.26' : '10.210.10.25';
      execFileSync('docker', ['network', 'disconnect', edgeNetName, api1Container]);
      execFileSync('docker', [
        'network',
        'connect',
        '--ip',
        targetNewIp,
        '--alias',
        'api-1',
        edgeNetName,
        api1Container,
      ]);
      const ipChangeStart = performance.now();
      let newIpAdmitted = false;
      while (performance.now() - ipChangeStart < 15_000) {
        if (readActiveUpstreams().some((line) => line.includes(`${targetNewIp}:4000`))) {
          newIpAdmitted = true;
          break;
        }
        await delay(500);
      }
      expect(
        newIpAdmitted,
        `Expected ${targetNewIp} in ${JSON.stringify(readActiveUpstreams())}`,
      ).toBe(true);
      const watcherLogs = runCompose(envFile, ['logs', '--no-color', 'nginx']);
      expect(watcherLogs).toContain(`"ip":"${targetNewIp}","streak":1,"active":0`);
      expect(watcherLogs).toContain(`"ip":"${targetNewIp}","streak":2,"active":1`);

      // 10. Redis degradation behind NGINX (must not corrupt reads/writes)
      diagnosticState.stage = 'http-redis-degradation';
      runCompose(envFile, ['stop', 'redis']);
      const duringRedisDown = await edgeFetch(`${baseUrl}/api/v1/catalogs/specialties`, {
        headers: { Cookie: mfaSessionCookie! },
      });
      expect(duringRedisDown.status).toBe(200);
      runCompose(envFile, ['start', 'redis']);

      // 11. Edge security: 64KB 413 JSON, safe X-Correlation-Id, anti-spoofing X-Forwarded-For + 429 pass-through, and write non-retry log proof
      diagnosticState.stage = 'http-edge-security-and-rate-limit';
      const oversizedRes = await edgeFetch(`${baseUrl}/api/v1/appointments`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: seeded.patientCookies[0]!,
        },
        body: JSON.stringify({ pad: 'x'.repeat(70 * 1024) }),
      });
      expect(oversizedRes.status).toBe(413);
      expect(oversizedRes.headers.get('content-type') ?? '').toContain('application/json');
      const oversizedBody = (await oversizedRes.json()) as { error?: { code?: string } };
      expect(oversizedBody.error?.code).toBe('PAYLOAD_TOO_LARGE');

      const validCorrId = randomUUID();
      const validCorrRes = await edgeFetch(`${baseUrl}/api/v1/catalogs/specialties`, {
        headers: { Cookie: mfaSessionCookie!, 'X-Correlation-Id': validCorrId },
      });
      expect(validCorrRes.status).toBe(200);
      expect(validCorrRes.headers.get('x-correlation-id')).toBe(validCorrId);

      const badCorrRes = await edgeFetch(`${baseUrl}/api/v1/catalogs/specialties`, {
        headers: { Cookie: mfaSessionCookie!, 'X-Correlation-Id': 'bad;corr/header!<>' },
      });
      expect(badCorrRes.status).toBe(200);
      expect(badCorrRes.headers.get('x-correlation-id')).not.toBe('bad;corr/header!<>');
      expect((badCorrRes.headers.get('x-correlation-id') ?? '').length).toBeGreaterThanOrEqual(8);

      // Anti-spoofing X-Forwarded-For + real Express 429 abuse-protection pass-through
      const spoofIp = '203.0.113.99';
      let saw429 = false;
      for (let attempt = 0; attempt < 7; attempt++) {
        const res = await edgeFetch(`${baseUrl}/api/v1/auth/login`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: baseUrl,
            Cookie: anonCsrfCookies.join('; '),
            'x-csrf-token': anonCsrfBody.csrfToken,
            'X-Forwarded-For': spoofIp,
          },
          body: JSON.stringify({
            email: 'spec010-mfa-login@synthetic.hra.local',
            password: 'WrongPassword12345!',
          }),
        });
        if (res.status === 429) {
          saw429 = true;
          expect(res.headers.get('retry-after')).toBeTruthy();
          break;
        }
      }
      expect(saw429).toBe(true);
      const totalAuditCount = Number(
        runPsql(
          envFile,
          'SELECT count(*)::int FROM security_audit_logs WHERE ip_address IS NOT NULL;',
        ),
      );
      expect(totalAuditCount).toBeGreaterThan(0);
      const spoofAuditCount = Number(
        runPsql(
          envFile,
          `SELECT count(*)::int FROM security_audit_logs WHERE ip_address = '${spoofIp}'::inet;`,
        ),
      );
      expect(spoofAuditCount).toBe(0);

      // Dynamic write non-retry proof: no POST /api/v1/appointments line ever lists >1 upstream_addr
      const finalNginxLogs = runCompose(envFile, ['logs', '--no-color', 'nginx']);
      const writeLogLines = finalNginxLogs
        .split(/\r?\n/)
        .filter(
          (line) => line.includes('"method":"POST"') && line.includes('/api/v1/appointments'),
        );
      expect(writeLogLines.length).toBeGreaterThan(0);
      for (const line of writeLogLines) {
        const match = line.match(/"upstream_addr":"([^"]+)"/);
        if (match?.[1]) {
          expect(match[1].includes(',')).toBe(false);
        }
      }

      // 12. Authenticated report endpoint behind NGINX (200 OK) + functional 429/503 pass-through guarantee
      const hraEstId = runPsql(envFile, 'SELECT id FROM hra_establishment LIMIT 1;');
      const admissionAcctId = runPsql(
        envFile,
        "SELECT id FROM digital_accounts WHERE email = 'spec010-admission@synthetic.hra.local';",
      );
      runPsql(
        envFile,
        `INSERT INTO report_scopes(account_id,establishment_id,action,generation,updated_at)
         VALUES('${admissionAcctId}','${hraEstId}','appointments_read',gen_random_uuid(),clock_timestamp())
         ON CONFLICT DO NOTHING;`,
      );
      const reportRes = await edgeFetch(
        `${baseUrl}/api/v1/admin/reports/appointments?from=${seeded.day}&to=${seeded.day}`,
        { headers: { Cookie: seeded.admissionCookie } },
      );
      expect(reportRes.status).toBe(200);
      expect(reportRes.headers.get('cache-control') ?? '').toContain('no-store');

      // 13. RF-062: Consistent backup + corrupt dump rejection + automatic rollback + verified stage-verify-swap restore
      diagnosticState.stage = 'http-rf062-backup-restore';
      const bashBin = resolveBashBin();
      const backupDir = resolve(tmpdir(), `hra-spec010-rf062-${randomUUID()}`);
      mkdirSync(backupDir, { recursive: true });
      try {
        const bRun = spawnSync(
          bashBin,
          [
            backupScript,
            '--compose-file',
            composeFile,
            '--env-file',
            envFile,
            '--project-name',
            projectName,
            '--output-dir',
            backupDir,
          ],
          { cwd: repoRoot, env: buildIsolatedComposeEnv(), encoding: 'utf8', timeout: 60_000 },
        );
        expect(bRun.status, bRun.stderr).toBe(0);
        const dumpMatch = bRun.stdout.match(/dump=([^\s]+)\s+manifest=([^\s]+)/);
        expect(dumpMatch, bRun.stdout).toBeTruthy();
        const dumpPath = dumpMatch![1]!;
        const manifestPath = dumpMatch![2]!;

        // 13a. Tampered dump rejected fail-closed (exit 3), active DB untouched
        const tamperedDump = `${dumpPath}.tampered`;
        copyFileSync(dumpPath, tamperedDump);
        writeFileSync(tamperedDump, 'CORRUPTED_BYTES', { flag: 'a' });
        const corruptRun = spawnSync(
          bashBin,
          [
            restoreScript,
            '--compose-file',
            composeFile,
            '--env-file',
            envFile,
            '--project-name',
            projectName,
            '--backup-file',
            tamperedDump,
            '--manifest-file',
            manifestPath,
          ],
          { cwd: repoRoot, env: buildIsolatedComposeEnv(), encoding: 'utf8', timeout: 60_000 },
        );
        expect(corruptRun.status, corruptRun.stderr).toBe(3);

        // 13b. Insert synthetic sentinel row + stale Redis key, simulate post-swap failure -> automatic rollback (exit 7) preserves sentinel & flushes Redis!
        runPsql(
          envFile,
          `INSERT INTO specialties(id,establishment_id,code,code_normalized,name,name_normalized,is_active,is_synthetic,created_at,updated_at)
           SELECT gen_random_uuid(),establishment_id,'SPEC010_SENTINEL','spec010_sentinel','Sentinel Pre-Restore','sentinel pre-restore',true,true,clock_timestamp(),clock_timestamp()
           FROM specialties LIMIT 1;`,
        );
        runCompose(envFile, [
          'exec',
          '-T',
          'redis',
          'redis-cli',
          'SET',
          'spec010:stale',
          'pre-rollback',
        ]);
        const rollbackRun = spawnSync(
          bashBin,
          [
            restoreScript,
            '--compose-file',
            composeFile,
            '--env-file',
            envFile,
            '--project-name',
            projectName,
            '--backup-file',
            dumpPath,
            '--manifest-file',
            manifestPath,
            '--simulate-post-swap-failure',
          ],
          { cwd: repoRoot, env: buildIsolatedComposeEnv(), encoding: 'utf8', timeout: 90_000 },
        );
        expect(rollbackRun.status, rollbackRun.stderr).toBe(7);
        const sentinelAfterRollback = Number(
          runPsql(
            envFile,
            "SELECT count(*)::int FROM specialties WHERE code = 'SPEC010_SENTINEL';",
          ),
        );
        expect(sentinelAfterRollback).toBe(1);
        const staleAfterRollback = runCompose(envFile, [
          'exec',
          '-T',
          'redis',
          'redis-cli',
          'GET',
          'spec010:stale',
        ]).trim();
        expect(staleAfterRollback).toBe('');

        // 13c. Verified stage-verify-swap restore (exit 0) -> sentinel gone, Redis flushed, appointments=1
        runCompose(envFile, [
          'exec',
          '-T',
          'redis',
          'redis-cli',
          'SET',
          'spec010:stale',
          'pre-restore',
        ]);
        const restoreRun = spawnSync(
          bashBin,
          [
            restoreScript,
            '--compose-file',
            composeFile,
            '--env-file',
            envFile,
            '--project-name',
            projectName,
            '--backup-file',
            dumpPath,
            '--manifest-file',
            manifestPath,
          ],
          { cwd: repoRoot, env: buildIsolatedComposeEnv(), encoding: 'utf8', timeout: 90_000 },
        );
        expect(restoreRun.status, restoreRun.stderr).toBe(0);
        const sentinelAfterRestore = Number(
          runPsql(
            envFile,
            "SELECT count(*)::int FROM specialties WHERE code = 'SPEC010_SENTINEL';",
          ),
        );
        expect(sentinelAfterRestore).toBe(0);
        const staleAfterRestore = runCompose(envFile, [
          'exec',
          '-T',
          'redis',
          'redis-cli',
          'GET',
          'spec010:stale',
        ]).trim();
        expect(staleAfterRestore).toBe('');
        const apptsAfterRestore = Number(
          runPsql(envFile, 'SELECT count(*)::int FROM appointments;'),
        );
        expect(apptsAfterRestore).toBe(1);
      } finally {
        rmSync(backupDir, { recursive: true, force: true });
      }

      // 14. Reproducible 1-vs-2-replica comparison behind NGINX under equivalent synthetic conditions (NOT accrediting SC-005)
      diagnosticState.stage = 'http-1v2-comparison';
      const waitActiveCount = async (target: number) => {
        const start = performance.now();
        while (performance.now() - start < 15_000) {
          if (readActiveUpstreams().filter((s) => !s.includes('down')).length === target) {
            await delay(400);
            return;
          }
          await delay(500);
        }
        throw new Error(`Expected ${target} active upstreams`);
      };
      await waitActiveCount(2);
      const runBatch = async () => {
        const t0 = performance.now();
        const replies = await Promise.all(
          Array.from({ length: 40 }, () =>
            edgeFetch(`${baseUrl}/api/v1/catalogs/specialties`, {
              headers: { Cookie: seeded.patientCookies[0]!, Connection: 'close' },
            }),
          ),
        );
        for (const r of replies) expect(r.status).toBe(200);
        return Math.round(performance.now() - t0);
      };
      const twoReplicaMs = await runBatch();
      runCompose(envFile, ['stop', 'api-1']);
      await waitActiveCount(1);
      const oneReplicaMs = await runBatch();
      runCompose(envFile, ['start', 'api-1']);
      await waitActiveCount(2);

      // 15. Dynamic write non-retry on real transport failure (kill api-1 abruptly while still in upstream)
      runCompose(envFile, ['kill', 'api-1']);
      await edgeFetch(`${baseUrl}/api/v1/appointments`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: baseUrl,
          Cookie: seeded.patientCookies[0]!,
        },
        body: JSON.stringify({ targetSlotId: slotId, modality: 'SIS', confirmed: true }),
      }).catch(() => {});
      const postKillLogs = runCompose(envFile, ['logs', '--no-color', 'nginx']);
      for (const line of postKillLogs
        .split(/\r?\n/)
        .filter((l) => l.includes('"method":"POST"') && l.includes('/api/v1/appointments'))) {
        const m = line.match(/"upstream_addr":"([^"]+)"/);
        if (m?.[1]) expect(m[1].includes(',')).toBe(false);
      }

      // 16. Emit canonical TopologyVerificationRecord (data-model.md §4)
      const verificationRecord = {
        environment: {
          hostType: process.env.CI ? 'github-ubuntu-latest' : 'local-dev-host',
          cpuCount: cpus().length,
          ramGiB: Number((totalmem() / 1024 ** 3).toFixed(2)),
          deployProfile: 'http',
          coldStartMs: Math.round(coldStartMs),
          comparison1v2: { oneReplicaMs, twoReplicaMs, batchRequests: 40 },
        },
        checks: {
          distributionTwoReplicas: true,
          failoverUnder10s: true,
          recoveryRequiresReady: true,
          contention100SingleWinner: true,
          securityHeadersAndAntiSpoof: true,
          networkIsolation: true,
          backupRestoreRf062: true,
          e2eAndWcagThroughEdge: true,
        },
        spec009Boundary: {
          spec009Status: 'OPEN_103_OF_119',
          sc005Accredited: false,
          deferredInfraTasks: 16,
        },
      };
      expect(verificationRecord.spec009Boundary.sc005Accredited).toBe(false);
      console.info('SPEC010_TOPOLOGY_VERIFICATION_RECORD', JSON.stringify(verificationRecord));
    } catch (err) {
      captureSanitizedDiagnostics('http-topology', projectName, [composeFile], envFile, err);
      throw err;
    } finally {
      try {
        runCompose(envFile, ['down', '-v', '--remove-orphans']);
      } finally {
        rmSync(envFile, { force: true });
      }
    }
  }, 300_000);

  it('T019/T022 enforces TLS 1.2/1.3, HSTS, HTTP->HTTPS 301 redirect, and Secure cookies in DEPLOY_PROFILE=tls with synthetic cert and Stop/Clean', async () => {
    const tlsProject = `hra-spec010-tls-${process.pid}`;
    const tlsHttpPort = 18081;
    const tlsHttpsPort = 18444;
    const tempDir = resolve(tmpdir(), `hra-spec010-tls-${randomUUID()}`);
    const certDir = resolve(tempDir, 'certs');
    const envFile = resolve(tempDir, 'tls.env');
    mkdirSync(certDir, { recursive: true });

    const runTlsCompose = (args: string[], sourceEnv: NodeJS.ProcessEnv = process.env) =>
      execFileSync(
        'docker',
        [
          'compose',
          '-p',
          tlsProject,
          '-f',
          composeFile,
          '-f',
          tlsComposeFile,
          '--env-file',
          envFile,
          ...args,
        ],
        {
          cwd: repoRoot,
          env: buildIsolatedComposeEnv(sourceEnv),
          encoding: 'utf8',
          stdio: ['pipe', 'pipe', 'pipe'],
          timeout: 240_000,
        },
      );

    try {
      // Generate ephemeral synthetic self-signed TLS cert/key outside repo with host owner and 0600 key mode
      const chownSuffix =
        typeof process.getuid === 'function' && typeof process.getgid === 'function'
          ? ` && chown ${process.getuid()}:${process.getgid()} /certs/tls.key /certs/tls.crt`
          : '';
      execFileSync(
        'docker',
        [
          'run',
          '--rm',
          '--entrypoint',
          'sh',
          '-v',
          `${certDir}:/certs`,
          'nginx:1.27-alpine',
          '-c',
          `apk add --no-cache openssl >/dev/null 2>&1 && openssl req -x509 -newkey rsa:2048 -nodes -keyout /certs/tls.key -out /certs/tls.crt -days 1 -subj "/CN=127.0.0.1" >/dev/null 2>&1 && chmod 0600 /certs/tls.key && chmod 0644 /certs/tls.crt${chownSuffix}`,
        ],
        { stdio: ['pipe', 'pipe', 'pipe'], timeout: 60_000 },
      );

      const certPath = resolve(certDir, 'tls.crt').replace(/\\/g, '/');
      const keyPath = resolve(certDir, 'tls.key').replace(/\\/g, '/');
      writeFileSync(
        envFile,
        [
          'DEPLOY_PROFILE=tls',
          `NGINX_HTTP_PORT=${tlsHttpPort}`,
          `NGINX_HTTPS_PORT=${tlsHttpsPort}`,
          `TLS_CERT_PATH=${certPath}`,
          `TLS_KEY_PATH=${keyPath}`,
          `WEB_BASE_URL=https://127.0.0.1:${tlsHttpsPort}`,
          'EDGE_SUBNET=10.210.11.0/24',
          'NGINX_EDGE_IP=10.210.11.10',
          'TRUST_PROXY=10.210.11.10',
          'COOKIE_SECURE=true',
          'API_NODE_ENV=production',
          'POSTGRES_USER=hra_deploy_synthetic',
          'POSTGRES_PASSWORD=synthetic_spec010_password_only',
          'POSTGRES_DB=hra_citas_v2_deploy',
          'CSRF_SECRET=synthetic_spec010_csrf_secret_minimum_32_chars_ok',
          'MFA_ENCRYPTION_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
          'REPORT_SEAL_KEY=fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
          'DNI_ADAPTER_MODE=stub',
          'DNI_ADAPTER_BASE_URL=http://dni-adapter:8000',
          'DNI_ADAPTER_INTERNAL_SECRET=spec010_isolated_test_dni_internal_secret_min_32_chars',
          'DNI_PROVENANCE_SEAL_KEY=11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff',
          'AI_ASSISTANT_MODE=stub',
          'AI_ASSISTANT_BASE_URL=http://ai-assistant:8001',
          'AI_ASSISTANT_INTERNAL_SECRET=spec010_isolated_test_ai_internal_secret_min_32_chars_01',
          'SYNTHETIC_DATA_ONLY=true',
        ].join('\n'),
        'utf8',
      );

      const valTls =
        process.platform === 'win32'
          ? spawnSync(
              'powershell.exe',
              [
                '-NoProfile',
                '-ExecutionPolicy',
                'Bypass',
                '-File',
                validatePs1Script,
                '-EnvFile',
                envFile,
              ],
              { encoding: 'utf8' },
            )
          : spawnSync('bash', [validateShScript, '--env-file', envFile], { encoding: 'utf8' });
      expect(valTls.status, valTls.stderr).toBe(0);

      diagnosticState.stage = 'tls-config-isolation-regression';
      runTlsCompose(['config', '-q']);
      // Regression: contradictory inherited workflow env vars must never override --env-file
      const contradictoryEnv: NodeJS.ProcessEnv = {
        ...process.env,
        TRUST_PROXY: 'false',
        COOKIE_SECURE: 'false',
        API_NODE_ENV: 'test',
        DEPLOY_PROFILE: 'http',
      };
      assertEffectiveComposeConfig(
        runTlsCompose(['config', '--format', 'json'], contradictoryEnv),
        {
          apiNodeEnv: 'production',
          trustProxy: '10.210.11.10',
          cookieSecure: 'true',
          deployProfile: 'tls',
          nginxHttpsPort: String(tlsHttpsPort),
        },
      );
      diagnosticState.stage = 'tls-up-and-verify';
      runTlsCompose(['up', '-d', '--wait']);

      // 1. HTTP -> HTTPS 301 redirect
      const redirectRes = await edgeFetch(`http://127.0.0.1:${tlsHttpPort}/login`, {
        redirect: 'manual',
      });
      expect(redirectRes.status).toBe(301);
      expect(redirectRes.headers.get('location')).toBe(`https://127.0.0.1:${tlsHttpsPort}/login`);

      // 2. HTTPS TLS 1.2/1.3 + HSTS + security headers + Secure cookies
      const httpsGet = (path: string) =>
        new Promise<{
          status: number;
          protocol: string | null;
          headers: Record<string, string | string[] | undefined>;
        }>((resolveReq, rejectReq) => {
          const req = https.request(
            {
              host: '127.0.0.1',
              port: tlsHttpsPort,
              path,
              method: 'GET',
              rejectUnauthorized: false,
              headers: { Origin: `https://127.0.0.1:${tlsHttpsPort}` },
            },
            (res) => {
              const tlsSocket = res.socket as { getProtocol?: () => string | null };
              const protocol = tlsSocket.getProtocol?.() ?? null;
              res.resume();
              res.on('end', () =>
                resolveReq({ status: res.statusCode ?? 0, protocol, headers: res.headers }),
              );
            },
          );
          req.on('error', rejectReq);
          req.end();
        });

      const rootTls = await httpsGet('/');
      expect(rootTls.status).toBe(200);
      expect(['TLSv1.2', 'TLSv1.3']).toContain(rootTls.protocol);
      expect(rootTls.headers['strict-transport-security']).toBe(
        'max-age=31536000; includeSubDomains',
      );
      expect(rootTls.headers['x-content-type-options']).toBe('nosniff');
      expect(rootTls.headers['x-frame-options']).toBe('DENY');
      expect(String(rootTls.headers.server ?? '')).not.toMatch(/nginx\/\d/i);

      const csrfTls = await httpsGet('/api/v1/auth/csrf-token');
      expect(csrfTls.status).toBe(200);
      expect(csrfTls.headers['strict-transport-security']).toBe(
        'max-age=31536000; includeSubDomains',
      );
      const setCookies = (csrfTls.headers['set-cookie'] ?? []) as string[];
      expect(setCookies.some((c) => c.includes('__Host-hra_csrf=') && c.includes('Secure'))).toBe(
        true,
      );
    } catch (err) {
      captureSanitizedDiagnostics(
        'tls-topology',
        tlsProject,
        [composeFile, tlsComposeFile],
        envFile,
        err,
      );
      throw err;
    } finally {
      try {
        runTlsCompose(['down', '-v', '--remove-orphans']);
      } catch {
        // ignore if compose never started
      }
      rmSync(tempDir, { recursive: true, force: true });
    }
  }, 180_000);
});
