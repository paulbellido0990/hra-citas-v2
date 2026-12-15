import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../..');
const COMPOSE_FILE = path.join(REPO_ROOT, 'docker/docker-compose.deploy.yml');
const PROJECT_NAME = 'hra-spec012-topo';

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
    'GEMINI_API_KEY',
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

describe('SPEC-012 Docker Topology: ai_net isolation, negative TCP probes, NGINX 15s compatibility & core continuity (T047)', () => {
  it('verifies ai_net internal=true, zero host ports on ai-assistant, negative TCP probes to postgres/redis/internet, identity_net preserved, and core /health+/ready+FAQ continuity with ai-assistant stopped', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec012-topo-'));
    const envFile = path.join(tmpDir, '.env.topo');
    const httpPort = 18280;
    const httpsPort = 18643;
    fs.writeFileSync(
      envFile,
      [
        'DEPLOY_PROFILE=http',
        'API_NODE_ENV=test',
        `NGINX_HTTP_PORT=${httpPort}`,
        `NGINX_HTTPS_PORT=${httpsPort}`,
        'NGINX_EDGE_IP=10.212.12.10',
        'EDGE_SUBNET=10.212.12.0/24',
        `WEB_BASE_URL=http://127.0.0.1:${httpPort}`,
        'TRUST_PROXY=10.212.12.10',
        'COOKIE_SECURE=false',
        'POSTGRES_USER=hra_spec012_topo',
        'POSTGRES_PASSWORD=synthetic_spec012_topo_pg_pass_01',
        'POSTGRES_DB=hra_spec012_topo_db',
        `CSRF_SECRET=${'c'.repeat(48)}`,
        `MFA_ENCRYPTION_KEY=${'a'.repeat(64)}`,
        `REPORT_SEAL_KEY=${'b'.repeat(64)}`,
        'SYNTHETIC_DATA_ONLY=true',
        'DNI_ADAPTER_MODE=stub',
        'DNI_ADAPTER_BASE_URL=http://dni-adapter:8000',
        'DNI_ADAPTER_INTERNAL_SECRET=9f8e7d6c5b4a39281716151413121110a1b2c3d4e5f60718293a4b5c6d7e8f90',
        'DNI_PROVENANCE_SEAL_KEY=e1d2c3b4a5968778695a4b3c2d1e0f102132435465768798a9bacbdcedfe0f1a',
        'AI_ASSISTANT_MODE=stub',
        'AI_ASSISTANT_BASE_URL=http://ai-assistant:8001',
        'AI_ASSISTANT_INTERNAL_SECRET=445566778899aabbccddeeff00112233445566778899aabbccddeeff00112233',
      ].join('\n'),
      'utf8',
    );

    const composeBase = ['compose', '-p', PROJECT_NAME, '-f', COMPOSE_FILE, '--env-file', envFile];

    try {
      docker([...composeBase, 'up', '-d', '--build', '--wait']);

      // 1. ai_net is internal=true with ONLY ai-assistant, api-1, api-2 attached
      const aiNetInspect = JSON.parse(
        docker(['network', 'inspect', `${PROJECT_NAME}_ai_net`]),
      ) as Array<{ Internal: boolean; Containers: Record<string, { Name: string }> }>;
      expect(aiNetInspect[0]?.Internal).toBe(true);
      const aiAttached = Object.values(aiNetInspect[0]!.Containers)
        .map((c) => c.Name)
        .sort();
      expect(aiAttached.length).toBe(3);
      expect(aiAttached.some((n) => n.includes('ai-assistant'))).toBe(true);
      expect(aiAttached.some((n) => n.includes('api-1'))).toBe(true);
      expect(aiAttached.some((n) => n.includes('api-2'))).toBe(true);
      expect(aiAttached.some((n) => n.includes('postgres'))).toBe(false);
      expect(aiAttached.some((n) => n.includes('redis'))).toBe(false);
      expect(aiAttached.some((n) => n.includes('nginx'))).toBe(false);
      expect(aiAttached.some((n) => n.includes('dni-adapter'))).toBe(false);

      // 2. ai-assistant: 0 host PortBindings, non-root user, ONLY ai_net, 0 DB/Redis/GEMINI_API_KEY env vars
      const aiContainerId = docker([...composeBase, 'ps', '-q', 'ai-assistant']);
      const aiInspect = JSON.parse(docker(['inspect', aiContainerId])) as Array<{
        Config: { User: string; Env: string[] };
        HostConfig: { PortBindings: Record<string, unknown> | null };
        NetworkSettings: { Networks: Record<string, unknown> };
      }>;
      expect(aiInspect[0]?.Config.User).toBeTruthy();
      expect(aiInspect[0]?.Config.User).not.toBe('0');
      expect(aiInspect[0]?.Config.User).not.toBe('root');
      expect(Object.keys(aiInspect[0]?.HostConfig.PortBindings ?? {})).toHaveLength(0);
      expect(Object.keys(aiInspect[0]?.NetworkSettings.Networks ?? {})).toEqual([
        `${PROJECT_NAME}_ai_net`,
      ]);
      const aiEnv = aiInspect[0]?.Config.Env ?? [];
      expect(aiEnv.some((e) => e.startsWith('DATABASE_URL='))).toBe(false);
      expect(aiEnv.some((e) => e.startsWith('REDIS_URL='))).toBe(false);
      expect(aiEnv.some((e) => e.startsWith('GEMINI_API_KEY='))).toBe(false);

      // 3. Negative TCP probes from ai-assistant to postgres:5432, redis:6379, dni-adapter:8000, and 1.1.1.1:443
      const probeScript = [
        'import socket, sys',
        "targets = [('postgres', 5432), ('redis', 6379), ('dni-adapter', 8000), ('1.1.1.1', 443)]",
        'reachable = []',
        'for h, p in targets:',
        '    try:',
        '        s = socket.create_connection((h, p), timeout=1.5)',
        '        s.close()',
        '        reachable.append(f"{h}:{p}")',
        '    except OSError:',
        '        pass',
        "print(','.join(reachable) if reachable else 'ALL_BLOCKED')",
      ].join('\n');
      const probeOut = docker([
        ...composeBase,
        'exec',
        '-T',
        'ai-assistant',
        'python',
        '-c',
        probeScript,
      ]);
      expect(probeOut).toBe('ALL_BLOCKED');

      // 4. identity_net (dni-adapter) still has zero egress and zero ai-assistant access
      const dniProbeOut = docker([
        ...composeBase,
        'exec',
        '-T',
        'dni-adapter',
        'python',
        '-c',
        "import socket\ntry:\n s=socket.create_connection(('ai-assistant',8001),timeout=1.5); s.close(); print('OPEN')\nexcept OSError:\n print('BLOCKED')",
      ]);
      expect(dniProbeOut).toBe('BLOCKED');

      // 5. NGINX proxy_read_timeout 15s compatibility check + FAQ endpoint reachable behind NGINX
      const httpTemplate = fs.readFileSync(
        path.join(REPO_ROOT, 'docker/nginx/templates/http.conf.template'),
        'utf8',
      );
      expect(httpTemplate).toContain('proxy_read_timeout 15s;');

      const faqRes = await fetch(`http://127.0.0.1:${httpPort}/api/v1/chatbot/faq?locale=es`);
      expect(faqRes.status).toBe(200);
      expect(faqRes.headers.get('cache-control')).toBe('no-store');

      // 6. Stop ai-assistant -> NGINX /edge-health, api-1/api-2 /ready, and FAQ remain 200 OK
      docker([...composeBase, 'stop', 'ai-assistant']);
      const edgeHealthRes = await fetch(`http://127.0.0.1:${httpPort}/edge-health`);
      expect(edgeHealthRes.status).toBe(200);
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
      const faqDownRes = await fetch(`http://127.0.0.1:${httpPort}/api/v1/chatbot/faq?locale=es`);
      expect(faqDownRes.status).toBe(200);
    } finally {
      try {
        docker([...composeBase, 'down', '-v', '--remove-orphans']);
      } catch {
        // Best-effort Stop/Clean
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 300_000);
});
