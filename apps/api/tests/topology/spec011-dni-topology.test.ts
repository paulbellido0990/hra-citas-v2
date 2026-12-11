import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { describe, expect, it } from 'vitest';
import { encryptTotpSecret, generateTotpCode } from '../../src/shared/security/totp.js';
import { hashPassword } from '../../src/shared/security/password.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../..');
const COMPOSE_FILE = path.join(REPO_ROOT, 'docker/docker-compose.deploy.yml');
const PROJECT_NAME = 'hra-spec011-topo';

function cleanComposeEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of [
    'NODE_ENV',
    'API_NODE_ENV',
    'WEB_BASE_URL',
    'TRUST_PROXY',
    'COOKIE_SECURE',
    'CSRF_SECRET',
    'MFA_ENCRYPTION_KEY',
    'REPORT_SEAL_KEY',
    'DEPLOY_PROFILE',
    'NGINX_HTTP_PORT',
    'NGINX_HTTPS_PORT',
    'NGINX_EDGE_IP',
    'EDGE_SUBNET',
    'TLS_CERT_PATH',
    'TLS_KEY_PATH',
    'SYNTHETIC_DATA_ONLY',
    'POSTGRES_USER',
    'POSTGRES_PASSWORD',
    'POSTGRES_DB',
    'DNI_ADAPTER_MODE',
    'DNI_ADAPTER_BASE_URL',
    'DNI_ADAPTER_INTERNAL_SECRET',
    'DNI_PROVENANCE_SEAL_KEY',
    'AI_ASSISTANT_MODE',
    'AI_ASSISTANT_BASE_URL',
    'AI_ASSISTANT_INTERNAL_SECRET',
  ]) {
    delete env[key];
  }
  return env;
}

function docker(args: string[], env = cleanComposeEnv()): string {
  return execFileSync('docker', args, {
    cwd: REPO_ROOT,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

describe('SPEC-011 Docker Topology: identity_net isolation, negative TCP probes, and Express independence (T040)', () => {
  it('verifies identity_net internal=true, zero host ports on dni-adapter, negative TCP probes to postgres/redis/egress, and Express readiness when dni-adapter stops', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec011-topo-'));
    const envFile = path.join(tmpDir, '.env.topo');
    const httpPort = 18180;
    const httpsPort = 18543;
    fs.writeFileSync(
      envFile,
      [
        'DEPLOY_PROFILE=http',
        'API_NODE_ENV=test',
        `NGINX_HTTP_PORT=${httpPort}`,
        `NGINX_HTTPS_PORT=${httpsPort}`,
        'NGINX_EDGE_IP=10.211.11.10',
        'EDGE_SUBNET=10.211.11.0/24',
        `WEB_BASE_URL=http://127.0.0.1:${httpPort}`,
        'TRUST_PROXY=10.211.11.10',
        'COOKIE_SECURE=false',
        'POSTGRES_USER=hra_spec011_topo',
        'POSTGRES_PASSWORD=synthetic_spec011_topo_pg_pass_01',
        'POSTGRES_DB=hra_spec011_topo_db',
        `CSRF_SECRET=${'c'.repeat(48)}`,
        `MFA_ENCRYPTION_KEY=${'a'.repeat(64)}`,
        `REPORT_SEAL_KEY=${'b'.repeat(64)}`,
        'SYNTHETIC_DATA_ONLY=true',
        'DNI_ADAPTER_MODE=stub',
        'DNI_ADAPTER_BASE_URL=http://dni-adapter:8000',
        'DNI_ADAPTER_INTERNAL_SECRET=9f8e7d6c5b4a39281716151413121110a1b2c3d4e5f60718293a4b5c6d7e8f90',
        'DNI_PROVENANCE_SEAL_KEY=e1d2c3b4a5968778695a4b3c2d1e0f102132435465768798a9bacbdcedfe0f1a',
        'DNI_ADAPTER_DAILY_QUOTA=100',
        'DNI_ADAPTER_ABUSE_THRESHOLD=11',
        'DNI_ADAPTER_MAX_CONCURRENCY=8',
        'DNI_ADAPTER_TIMEOUT_MS=3500',
        'AI_ASSISTANT_MODE=stub',
        'AI_ASSISTANT_BASE_URL=http://ai-assistant:8001',
        'AI_ASSISTANT_INTERNAL_SECRET=f0e1d2c3b4a5968778695a4b3c2d1e0f102132435465768798a9bacbdcedfe0f',
      ].join('\n'),
      'utf8',
    );

    const composeBase = ['compose', '-p', PROJECT_NAME, '-f', COMPOSE_FILE, '--env-file', envFile];

    try {
      docker([...composeBase, 'up', '-d', '--build', '--wait']);

      // 1. Inspect identity_net: internal=true, ONLY dni-adapter, api-1, api-2 attached
      const netInspect = JSON.parse(
        docker(['network', 'inspect', `${PROJECT_NAME}_identity_net`]),
      ) as Array<{
        Internal: boolean;
        Containers: Record<string, { Name: string }>;
      }>;
      expect(netInspect[0]?.Internal).toBe(true);
      const attachedNames = Object.values(netInspect[0]!.Containers)
        .map((c) => c.Name)
        .sort();
      expect(attachedNames.length).toBe(3);
      expect(attachedNames.some((n) => n.includes('dni-adapter'))).toBe(true);
      expect(attachedNames.some((n) => n.includes('api-1'))).toBe(true);
      expect(attachedNames.some((n) => n.includes('api-2'))).toBe(true);
      expect(attachedNames.some((n) => n.includes('postgres'))).toBe(false);
      expect(attachedNames.some((n) => n.includes('redis'))).toBe(false);
      expect(attachedNames.some((n) => n.includes('nginx'))).toBe(false);

      // 2. Inspect dni-adapter: 0 host PortBindings, non-root user, ONLY identity_net, 0 DB/Redis env vars
      const adapterId = docker([...composeBase, 'ps', '-q', 'dni-adapter']);
      const adapterInspect = JSON.parse(docker(['inspect', adapterId])) as Array<{
        Config: { User: string; Env: string[] };
        HostConfig: { PortBindings: Record<string, unknown> | null };
        NetworkSettings: {
          Networks: Record<string, unknown>;
          Ports: Record<string, Array<{ HostIp: string; HostPort: string }> | null>;
        };
      }>;
      const adapterInfo = adapterInspect[0]!;
      expect(adapterInfo.Config.User).toBe('appuser');
      expect(Object.keys(adapterInfo.HostConfig.PortBindings ?? {})).toEqual([]);
      const publishedPorts = Object.values(adapterInfo.NetworkSettings.Ports ?? {}).filter(
        (bindings) => Array.isArray(bindings) && bindings.length > 0,
      );
      expect(publishedPorts).toEqual([]);
      expect(Object.keys(adapterInfo.NetworkSettings.Networks)).toEqual([
        `${PROJECT_NAME}_identity_net`,
      ]);
      const envKeys = adapterInfo.Config.Env.map((line) => line.split('=')[0]);
      expect(envKeys).not.toContain('DATABASE_URL');
      expect(envKeys).not.toContain('REDIS_URL');
      expect(envKeys).not.toContain('POSTGRES_PASSWORD');

      // 3. Causal negative TCP connectivity probes from inside dni-adapter to postgres IP:5432, redis IP:6379, and 1.1.1.1:443
      const pgId = docker([...composeBase, 'ps', '-q', 'postgres']);
      const redisId = docker([...composeBase, 'ps', '-q', 'redis']);
      const pgIp = docker([
        'inspect',
        '-f',
        '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}',
        pgId,
      ]);
      const redisIp = docker([
        'inspect',
        '-f',
        '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}',
        redisId,
      ]);
      expect(pgIp).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
      expect(redisIp).toMatch(/^\d+\.\d+\.\d+\.\d+$/);

      const probePy = `
import socket, sys
targets = [
    ("postgres", 5432),
    ("${pgIp}", 5432),
    ("redis", 6379),
    ("${redisIp}", 6379),
    ("1.1.1.1", 443),
]
for host, port in targets:
    try:
        s = socket.create_connection((host, port), timeout=1.5)
        s.close()
        print(f"UNEXPECTED_CONNECT:{host}:{port}")
        sys.exit(1)
    except OSError:
        print(f"BLOCKED_OK:{host}:{port}")
`;
      const probeOut = docker(['exec', adapterId, 'python', '-c', probePy]);
      expect(probeOut).toContain(`BLOCKED_OK:${pgIp}:5432`);
      expect(probeOut).toContain(`BLOCKED_OK:${redisIp}:6379`);
      expect(probeOut).toContain('BLOCKED_OK:1.1.1.1:443');

      // 4. Positive internal health check from api-1 and api-2 over identity_net
      for (const svc of ['api-1', 'api-2']) {
        const apiId = docker([...composeBase, 'ps', '-q', svc]);
        const healthOut = docker([
          'exec',
          apiId,
          'node',
          '-e',
          "fetch('http://dni-adapter:8000/internal/v1/health').then(async r => { console.log(r.status, await r.text()); process.exit(r.status === 200 ? 0 : 1); })",
        ]);
        expect(healthOut).toContain('200 {"status":"ok"}');
      }

      // 5. VAL-011-06: Real balanced DNI lookup through NGINX (respecting real 65s startup quarantine) + manual RF-009/RF-013 continuity with dni-adapter stopped
      const pgIdForSql = docker([...composeBase, 'ps', '-q', 'postgres']);
      const runPsql = (sql: string) =>
        docker([
          'exec',
          pgIdForSql,
          'psql',
          '-U',
          'hra_spec011_topo',
          '-d',
          'hra_spec011_topo_db',
          '-tAc',
          sql,
        ]);

      // Seed minimal establishment, roles, permissions, and an ADMISION_HRA actor with MFA + scopes
      const admRoleId = randomUUID();
      const permDniId = randomUUID();
      const permCreateId = randomUUID();
      const permCorrectId = randomUUID();
      const permLookupId = randomUUID();
      const estId = randomUUID();
      const accId = randomUUID();
      const mfaId = randomUUID();
      const totpSecret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
      const topoPassword = 'Clave-Sintetica-Topo-2026!';
      const pwHash = await hashPassword(topoPassword);
      const encTotp = encryptTotpSecret(totpSecret, 'a'.repeat(64));

      runPsql(`
        INSERT INTO hra_establishment (id, singleton_key, institutional_code, name, address, contact_channel, general_hours, operational_status, is_synthetic, updated_at)
        VALUES ('${estId}', 1, 'HRA-TOPO', 'HRA Topo Sintetico', 'Av. Topo 1', 'topo@synthetic.hra.local', '08:00-17:00', 'OPERATIONAL', true, now())
        ON CONFLICT (singleton_key) DO NOTHING;
        INSERT INTO roles (id, code, description, is_privileged)
        VALUES ('${admRoleId}', 'ADMISION_HRA', 'Admision Topo', true)
        ON CONFLICT (code) DO NOTHING;
        INSERT INTO permissions (id, resource, action) VALUES
          ('${permDniId}', 'hospital_record', 'dni_adapter_lookup'),
          ('${permCreateId}', 'hospital_record', 'create_manual'),
          ('${permCorrectId}', 'hospital_record', 'correct'),
          ('${permLookupId}', 'hospital_record', 'lookup')
        ON CONFLICT (resource, action) DO NOTHING;
        INSERT INTO role_permissions (role_id, permission_id)
        SELECT r.id, p.id FROM roles r, permissions p
        WHERE r.code = 'ADMISION_HRA' AND p.resource = 'hospital_record' AND p.action IN ('dni_adapter_lookup','create_manual','correct','lookup')
        ON CONFLICT DO NOTHING;
        INSERT INTO digital_accounts (id, email, password_hash, status, contact_verified_at, mfa_status, updated_at)
        VALUES ('${accId}', 'adm-topo@synthetic.hra.local', '${pwHash.replaceAll("'", "''")}', 'ACTIVE', now(), 'ENABLED', now());
        INSERT INTO account_roles (account_id, role_id)
        SELECT '${accId}', id FROM roles WHERE code = 'ADMISION_HRA';
        INSERT INTO mfa_factors (id, account_id, secret_ciphertext, secret_iv, secret_auth_tag, key_version, enrolled_at, updated_at)
        VALUES ('${mfaId}', '${accId}', decode('${encTotp.secretCiphertext.toString('hex')}', 'hex'), decode('${encTotp.secretIv.toString('hex')}', 'hex'), decode('${encTotp.secretAuthTag.toString('hex')}', 'hex'), ${encTotp.keyVersion}, now(), now());
        INSERT INTO hospital_record_scopes (account_id, establishment_id, action)
        SELECT '${accId}', id, act FROM hra_establishment, (VALUES ('dni_adapter_lookup'),('create_manual'),('correct'),('lookup')) AS t(act)
        WHERE singleton_key = 1;
      `);

      const edgeBase = `http://127.0.0.1:${httpPort}`;
      const cookies = new Map<string, string>();
      const mergeCookies = (res: Response) => {
        for (const raw of res.headers.getSetCookie()) {
          const pair = raw.split(';', 1)[0];
          const eq = pair?.indexOf('=') ?? -1;
          if (pair && eq > 0) cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
        }
      };
      const cookieHdr = () => [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
      const getCsrf = async () => {
        const r = await fetch(`${edgeBase}/api/v1/auth/csrf-token`, {
          headers: { Origin: edgeBase, ...(cookies.size > 0 ? { Cookie: cookieHdr() } : {}) },
        });
        expect(r.status).toBe(200);
        mergeCookies(r);
        return ((await r.json()) as { csrfToken: string }).csrfToken;
      };

      let csrf = await getCsrf();
      const loginRes = await fetch(`${edgeBase}/api/v1/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: edgeBase,
          Cookie: cookieHdr(),
          'X-CSRF-Token': csrf,
        },
        body: JSON.stringify({ email: 'adm-topo@synthetic.hra.local', password: topoPassword }),
      });
      expect(loginRes.status).toBe(200);
      mergeCookies(loginRes);
      csrf = await getCsrf();

      const mfaRes = await fetch(`${edgeBase}/api/v1/auth/mfa/verify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: edgeBase,
          Cookie: cookieHdr(),
          'X-CSRF-Token': csrf,
        },
        body: JSON.stringify({ code: generateTotpCode(totpSecret) }),
      });
      expect(mfaRes.status).toBe(200);
      mergeCookies(mfaRes);
      csrf = await getCsrf();

      // Respect real 65s startup quarantine: probe and wait conditionally based on Retry-After (bounded <= 80s)
      const waitDeadline = Date.now() + 80_000;
      let quarantineCleared = false;
      let firstMatched = false;
      while (Date.now() < waitDeadline) {
        const probeRes = await fetch(`${edgeBase}/api/v1/admin/hospital-records/dni-lookup`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: edgeBase,
            Cookie: cookieHdr(),
            'X-CSRF-Token': csrf,
          },
          body: JSON.stringify({
            syntheticDni: '91000001',
            purposeCode: 'ADMISSION_NEW_RECORD',
            consentAttestation: {
              attested: true,
              attestationId: randomUUID(),
              basisType: 'SYNTHETIC_EXPLICIT_CONSENT',
              targetScope: 'SINGLE_DNI_LOOKUP',
            },
          }),
        });
        if (probeRes.status === 200) {
          quarantineCleared = true;
          firstMatched = true;
          break;
        }
        expect(probeRes.status).toBe(503);
        const ra = Number(probeRes.headers.get('retry-after') ?? '5');
        await delay(Math.min(Math.max(ra, 1), 66) * 1000 + 300);
      }
      expect(quarantineCleared).toBe(true);
      expect(firstMatched).toBe(true);

      // Execute 5 more real synthetic lookups through NGINX so both api-1 and api-2 participate
      for (let i = 0; i < 5; i++) {
        const r = await fetch(`${edgeBase}/api/v1/admin/hospital-records/dni-lookup`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: edgeBase,
            Cookie: cookieHdr(),
            'X-CSRF-Token': csrf,
          },
          body: JSON.stringify({
            syntheticDni: '91000001',
            purposeCode: 'ADMISSION_NEW_RECORD',
            consentAttestation: {
              attested: true,
              attestationId: randomUUID(),
              basisType: 'SYNTHETIC_EXPLICIT_CONSENT',
              targetScope: 'SINGLE_DNI_LOOKUP',
            },
          }),
        });
        expect(r.status).toBe(200);
        expect(r.headers.get('cache-control')).toBe('no-store');
      }

      // Verify BOTH api-1 and api-2 served /api/v1/admin/hospital-records/dni-lookup behind NGINX via NGINX JSON upstream_addr logs
      const api1Id = docker([...composeBase, 'ps', '-q', 'api-1']);
      const api2Id = docker([...composeBase, 'ps', '-q', 'api-2']);
      const api1EdgeIp = docker([
        'inspect',
        '-f',
        `{{(index .NetworkSettings.Networks "${PROJECT_NAME}_edge_net").IPAddress}}`,
        api1Id,
      ]);
      const api2EdgeIp = docker([
        'inspect',
        '-f',
        `{{(index .NetworkSettings.Networks "${PROJECT_NAME}_edge_net").IPAddress}}`,
        api2Id,
      ]);
      const nginxLogs = docker([...composeBase, 'logs', '--no-color', 'nginx']);
      const dniLogLines = nginxLogs
        .split('\n')
        .filter((line) => line.includes('/api/v1/admin/hospital-records/dni-lookup'));
      expect(dniLogLines.some((line) => line.includes(`${api1EdgeIp}:4000`))).toBe(true);
      expect(dniLogLines.some((line) => line.includes(`${api2EdgeIp}:4000`))).toBe(true);

      const quotaConsumed = Number(
        runPsql('SELECT consumed_count FROM dni_adapter_daily_quota LIMIT 1;'),
      );
      expect(quotaConsumed).toBeGreaterThanOrEqual(6);

      // 6. Express core independence: stop dni-adapter -> NGINX /edge-health, /ready, AND manual RF-009/RF-013 continue working!
      docker([...composeBase, 'stop', 'dni-adapter']);
      const edgeHealth = await fetch(`${edgeBase}/edge-health`);
      expect(edgeHealth.status).toBe(200);
      for (const svc of ['api-1', 'api-2']) {
        const apiId = docker([...composeBase, 'ps', '-q', svc]);
        const readyOut = docker([
          'exec',
          apiId,
          'node',
          '-e',
          "fetch('http://127.0.0.1:4000/ready').then(r => { console.log(r.status); process.exit(r.status === 200 ? 0 : 1); })",
        ]);
        expect(readyOut).toContain('200');
      }

      // Manual RF-009 creation + RF-013 correction through NGINX while dni-adapter is stopped
      const manualCreate = await fetch(`${edgeBase}/api/v1/admin/hospital-records`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: edgeBase,
          Cookie: cookieHdr(),
          'X-CSRF-Token': csrf,
          'Idempotency-Key': `topo-manual-${randomUUID()}`,
        },
        body: JSON.stringify({
          syntheticDni: '91000091',
          hraHistoryCode: 'HRA-SYN-9191',
          fullName: 'PACIENTE CONTINUIDAD TOPO',
          sisCoverageStatus: 'SIS_UNVERIFIED',
        }),
      });
      expect(manualCreate.status).toBe(201);
      const createdRec = (await manualCreate.json()) as { id: string; version: number };

      const manualPatch = await fetch(
        `${edgeBase}/api/v1/admin/hospital-records/${createdRec.id}`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Origin: edgeBase,
            Cookie: cookieHdr(),
            'X-CSRF-Token': csrf,
            'Idempotency-Key': `topo-patch-${randomUUID()}`,
          },
          body: JSON.stringify({
            expectedVersion: createdRec.version,
            reasonCode: 'NAME_TYPO_CORRECTION',
            fullName: 'PACIENTE CONTINUIDAD TOPO CORREGIDO',
          }),
        },
      );
      expect(manualPatch.status).toBe(200);
    } finally {
      try {
        docker([...composeBase, 'down', '-v', '--remove-orphans']);
      } catch {
        // best effort cleanup
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 240_000);
});
