import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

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

      // 5. Express core independence: stop dni-adapter -> NGINX /edge-health, /api/v1/auth/csrf-token, and api-1/api-2 /ready remain 200
      docker([...composeBase, 'stop', 'dni-adapter']);
      const edgeHealth = await fetch(`http://127.0.0.1:${httpPort}/edge-health`);
      expect(edgeHealth.status).toBe(200);
      const csrfRes = await fetch(`http://127.0.0.1:${httpPort}/api/v1/auth/csrf-token`, {
        headers: { Origin: `http://127.0.0.1:${httpPort}` },
      });
      expect(csrfRes.status).toBe(200);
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
    } finally {
      try {
        docker([...composeBase, 'down', '-v', '--remove-orphans']);
      } catch {
        // best effort cleanup
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 180_000);
});
