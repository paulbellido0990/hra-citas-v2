import { execFileSync, spawnSync } from 'node:child_process';
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = resolve(import.meta.dirname, '../../../..');
const apiRoot = resolve(repoRoot, 'apps/api');
const ciPath = resolve(repoRoot, '.github/workflows/ci.yml');
const vitestConfigPath = resolve(apiRoot, 'vitest.config.ts');
const envDeployExamplePath = resolve(repoRoot, 'docker/.env.deploy.example');

const PINNED_REDIS_IMAGE =
  'redis:8.12.0@sha256:56a1737794e36c3ebe8a4544a8ab421af3ab1a6488fb2238aec228c404933fed';

const REQUIRED_ENV_DEPLOY_KEYS = [
  'DEPLOY_PROFILE',
  'NGINX_HTTP_PORT',
  'NGINX_HTTPS_PORT',
  'TLS_CERT_PATH',
  'TLS_KEY_PATH',
  'WEB_BASE_URL',
  'TRUST_PROXY',
  'COOKIE_SECURE',
  'POSTGRES_USER',
  'POSTGRES_PASSWORD',
  'POSTGRES_DB',
  'CSRF_SECRET',
  'MFA_ENCRYPTION_KEY',
  'REPORT_SEAL_KEY',
  'SYNTHETIC_DATA_ONLY',
] as const;

const EXPECTED_ISOLATED_FILES = [
  'tests/integration/cache-booking-integrity.test.ts',
  'tests/integration/cache-client-deadline.test.ts',
  'tests/integration/cache-pipeline-bounds.test.ts',
  'tests/integration/cache-resilience.test.ts',
  'tests/integration/cache-overload.test.ts',
  'tests/integration/resource-admission.test.ts',
  'tests/integration/report-admission-guard-lifecycle.test.ts',
  'tests/integration/report-global-admission.test.ts',
  'tests/integration/cache-two-api-workers.test.ts',
  'tests/integration/notification-contention.test.ts',
  'tests/integration/cache-sql-accounting.test.ts',
  'tests/integration/cache-pagination-scale.test.ts',
  'tests/integration/spec009-ledger.test.ts',
  'tests/integration/spec009-load-oracle.test.ts',
  'tests/integration/spec009-i4-closures.test.ts',
  'tests/integration/spec009-fixture-validity.test.ts',
  'tests/integration/spec009-runners-real.test.ts',
] as const;

function collectTestFiles(dir: string): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = resolve(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectTestFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.test.ts')) {
      results.push(relative(apiRoot, full).replace(/\\/g, '/'));
    }
  }
  return results.sort();
}

describe('T001–T006 SPEC-010 externalized env template, Vitest project split and CI/CD optimization', () => {
  it('defines all canonical EnvironmentConfigProfile keys in docker/.env.deploy.example without real secrets', () => {
    const raw = readFileSync(envDeployExamplePath, 'utf8');
    const keys = new Set(
      raw
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter((line) => line.length > 0 && !line.startsWith('#') && line.includes('='))
        .map((line) => line.slice(0, line.indexOf('='))),
    );

    for (const key of REQUIRED_ENV_DEPLOY_KEYS) {
      expect(keys.has(key), `Missing ${key} in docker/.env.deploy.example`).toBe(true);
    }

    expect(raw).toContain('TRUST_PROXY=172.28.10.10');
    expect(raw).toContain('SYNTHETIC_DATA_ONLY=true');
    expect(raw).not.toMatch(/^TRUST_PROXY\s*=\s*true$/m);
    expect(raw).toMatch(/POSTGRES_PASSWORD=replace_with_/);
    expect(raw).toMatch(/CSRF_SECRET=replace_with_/);
    expect(raw).toMatch(/MFA_ENCRYPTION_KEY=replace_with_/);
    expect(raw).toMatch(/REPORT_SEAL_KEY=replace_with_/);
  });

  it('splits apps/api/vitest.config.ts into non-overlapping unit, api, and spec009-isolated projects with exact file identity coverage', () => {
    const config = readFileSync(vitestConfigPath, 'utf8');

    expect(config).toContain("name: 'unit'");
    expect(config).toContain("include: ['tests/unit/**/*.test.ts']");
    expect(config).toContain("name: 'api'");
    expect(config).toContain(
      "include: ['tests/contract/**/*.test.ts', 'tests/integration/**/*.test.ts']",
    );
    expect(config).toContain("name: 'spec009-isolated'");
    expect(config).toContain('fileParallelism: false');
    expect(config).toContain('maxWorkers: 1');

    for (const isolatedFile of EXPECTED_ISOLATED_FILES) {
      expect(config).toContain(`'${isolatedFile}'`);
    }

    // Exact file-identity partition audit across apps/api/tests/**/*.test.ts (excluding tests/topology/**)
    const allFiles = collectTestFiles(resolve(apiRoot, 'tests')).filter(
      (file) => !file.startsWith('tests/topology/'),
    );
    const isolatedSet = new Set<string>(EXPECTED_ISOLATED_FILES);

    const unitFiles = allFiles.filter((file) => file.startsWith('tests/unit/'));
    const apiFiles = allFiles.filter(
      (file) =>
        (file.startsWith('tests/contract/') || file.startsWith('tests/integration/')) &&
        !isolatedSet.has(file),
    );
    const isolatedFiles = allFiles.filter((file) => isolatedSet.has(file));

    expect(isolatedFiles.length).toBe(EXPECTED_ISOLATED_FILES.length);

    // Zero duplicates across projects
    const combined = [...unitFiles, ...apiFiles, ...isolatedFiles];
    const uniqueCombined = new Set(combined);
    expect(uniqueCombined.size).toBe(combined.length);

    // Zero omissions compared to disk inventory
    expect([...uniqueCombined].sort()).toEqual(allFiles);
  });

  it('configures parallel CI/CD jobs, sharding, verified caches, concurrency cancellation, and fail-closed ci-summary without omitting coverage', () => {
    const ci = readFileSync(ciPath, 'utf8');

    // Safe concurrency cancellation: only on pull_request (cumulative diff vs main), never canceling code push runs
    expect(ci).toContain('concurrency:');
    expect(ci).toContain("cancel-in-progress: ${{ github.event_name == 'pull_request' }}");

    // fast-checks provides explicit synthetic DATABASE_URL for prisma.config.ts under NODE_ENV=test
    expect(ci).toMatch(/fast-checks:[\s\S]*DATABASE_URL:\s*postgresql:\/\/hra_ci:/);
    // api-regression and spec009-isolated compile apps/api before running dist-dependent suites
    expect(ci).toMatch(/api-regression:[\s\S]*npm run build --workspace apps\/api/);
    expect(ci).toMatch(/spec009-isolated:[\s\S]*npm run build --workspace apps\/api/);

    // Parallel jobs & zero unit test duplication
    expect(ci).toContain('fast-checks:');
    expect(ci).toContain('api-regression:');
    expect(ci).toContain('spec009-isolated:');
    expect(ci).toContain('web-e2e-wcag:');
    expect(ci).toContain('ci-summary:');

    expect(ci).toContain('--project unit');
    expect(ci).toContain('--project api --shard=${{ matrix.shard }}/2');
    expect(ci).toContain('--project spec009-isolated');
    expect(ci).toContain('shard: [1, 2]');

    // Verified caches for k6 (with mandatory sha256sum) and Playwright Chromium
    expect(ci).toContain('actions/cache@v4');
    expect(ci).toContain('5a5ecf23529ccf93135bc7e5b0c1cd5126ecf5f2672e22eed1556a0ab74abb87');
    expect(ci).toContain('sha256sum -c');
    expect(ci).toContain('~/.cache/ms-playwright');

    // Preserved SPEC-009 invariants: pinned Redis digest, migrations, seed idempotency, DA-01, E2E
    expect(ci).toContain(`image: ${PINNED_REDIS_IMAGE}`);
    expect(ci).toContain('npm run db:migrate');
    expect(ci).toContain('npm run db:seed:synthetic');
    expect(ci).toContain('evaluateClockBrackets');
    expect(ci).toContain('npm run test:e2e');

    // Fail-closed ci-summary checking failure/cancelled/unexpected skipped states
    expect(ci).toMatch(/ci-summary:[\s\S]*if:\s*always\(\)/);
    expect(ci).toContain('needs.fast-checks.result');
    expect(ci).toContain('needs.api-regression.result');
    expect(ci).toContain('needs.spec009-isolated.result');
    expect(ci).toContain('needs.web-e2e-wcag.result');
    expect(ci).toContain('needs.docs-checks.result');
  });
});

describe('T007–T011 SPEC-010 Docker multi-stage images, NGINX routing/balancing, and isolated topology', () => {
  const apiDockerfilePath = resolve(repoRoot, 'docker/api/Dockerfile');
  const nginxDockerfilePath = resolve(repoRoot, 'docker/nginx/Dockerfile');
  const nginxConfPath = resolve(repoRoot, 'docker/nginx/nginx.conf');
  const httpTemplatePath = resolve(repoRoot, 'docker/nginx/templates/http.conf.template');
  const deployComposePath = resolve(repoRoot, 'docker/docker-compose.deploy.yml');

  it('defines multi-stage Dockerfiles for stateless API (Node 24 LTS, non-root) and NGINX + Web (/api/v1)', () => {
    const apiDocker = readFileSync(apiDockerfilePath, 'utf8');
    expect(apiDocker).toMatch(/FROM node:24/i);
    expect(apiDocker).toContain('AS builder');
    expect(apiDocker).toContain('prisma generate');
    expect(apiDocker).toContain('USER node');
    expect(apiDocker).toContain('dist/index.js');
    expect(apiDocker).not.toContain('.env');

    const nginxDocker = readFileSync(nginxDockerfilePath, 'utf8');
    expect(nginxDocker).toMatch(/FROM node:24/i);
    expect(nginxDocker).toContain('VITE_API_BASE_URL=/api/v1');
    expect(nginxDocker).toMatch(/FROM nginx:1\.27-alpine/i);
    expect(nginxDocker).toContain('/usr/share/nginx/html');
  });

  it('configures NGINX with least_conn, keepalive, no ip_hash, SPA vs API 404 separation, and blocked internal probes', () => {
    const nginxConf = readFileSync(nginxConfPath, 'utf8');
    expect(nginxConf).toContain('server_tokens off;');
    expect(nginxConf).toContain('upstream hra_api_upstream');
    expect(nginxConf).toContain('least_conn;');
    expect(nginxConf).toContain('keepalive 32;');
    expect(nginxConf).not.toContain('ip_hash');
    expect(nginxConf).toContain('upstream_addr');

    const httpTpl = readFileSync(httpTemplatePath, 'utf8');
    expect(httpTpl).toContain('location /api/v1/');
    expect(httpTpl).toContain('proxy_pass http://hra_api_upstream;');
    expect(httpTpl).toContain('location = /edge-health');
    expect(httpTpl).toContain('location = /health');
    expect(httpTpl).toContain('location = /ready');
    expect(httpTpl).toContain('return 404;');
    expect(httpTpl).toContain('try_files $uri $uri/ /index.html;');
  });

  it('isolates api-1, api-2, migrate, postgres (max_connections=80), and pinned Redis behind NGINX in docker-compose.deploy.yml', () => {
    const compose = readFileSync(deployComposePath, 'utf8');
    expect(compose).toContain('nginx:');
    expect(compose).toContain('api-1:');
    expect(compose).toContain('api-2:');
    expect(compose).toContain('migrate:');
    expect(compose).toContain('postgres:');
    expect(compose).toContain('redis:');

    expect(compose).toContain('max_connections=80');
    expect(compose).toContain(`image: ${PINNED_REDIS_IMAGE}`);
    expect(compose).toContain('edge_net:');
    expect(compose).toContain('172.28.10.0/24');
    expect(compose).toContain('172.28.10.10');
    expect(compose).toContain('data_net:');
    expect(compose).toContain('internal: true');
    expect(compose).toContain('TRUST_PROXY: ${TRUST_PROXY:-172.28.10.10}');
    expect(compose).toContain('/ready');

    // Only nginx may declare host port publishing; internal services must never publish ports
    const portDeclarations = compose.match(/^\s+ports:\s*$/gm) ?? [];
    expect(portDeclarations.length).toBe(1);
  });
});

describe('T013–T016 SPEC-010 real /ready watcher, DNS re-resolution, write non-retry, and error pass-through', () => {
  const watcherPath = resolve(repoRoot, 'docker/nginx/readiness-watcher.sh');
  const entrypointPath = resolve(repoRoot, 'docker/nginx/entrypoint.sh');
  const nginxConfPath = resolve(repoRoot, 'docker/nginx/nginx.conf');
  const httpTemplatePath = resolve(repoRoot, 'docker/nginx/templates/http.conf.template');

  it('implements POSIX /ready watcher with dynamic DNS resolution, 2-check re-entry, atomic reload, and zero-ready fallback', () => {
    const watcher = readFileSync(watcherPath, 'utf8');
    expect(watcher).toContain('getent hosts');
    expect(watcher).toContain('/ready');
    expect(watcher).toContain('"ready"');
    expect(watcher).toContain('upstream-active.inc');
    expect(watcher).toContain('nginx -t');
    expect(watcher).toContain('nginx -s reload');
    expect(watcher).toContain('server 127.0.0.1:1 down;');

    const entrypoint = readFileSync(entrypointPath, 'utf8');
    expect(entrypoint).toContain('readiness-watcher.sh');
    expect(entrypoint).toContain('nginx -g');
  });

  it('enforces proxy_intercept_errors off, proxy_next_upstream off for all writes, no http_503/non_idempotent, and bounded timeouts', () => {
    const nginxConf = readFileSync(nginxConfPath, 'utf8');
    expect(nginxConf).toContain('include /etc/nginx/conf.d/upstream-active.inc;');

    const httpTpl = readFileSync(httpTemplatePath, 'utf8');
    expect(httpTpl).toContain('proxy_intercept_errors off;');
    expect(httpTpl).toContain('location @api_write');
    expect(httpTpl).toContain('proxy_next_upstream off;');
    expect(httpTpl).toContain('proxy_next_upstream error timeout http_502 http_504;');
    expect(httpTpl).not.toContain('non_idempotent');
    expect(httpTpl).not.toContain('http_503');
    expect(httpTpl).toContain('proxy_connect_timeout 2s;');
    expect(httpTpl).toContain('proxy_send_timeout 10s;');
    expect(httpTpl).toContain('proxy_read_timeout 15s;');
    expect(httpTpl).toContain('location @api_unavailable');
  });
});

describe('T018–T021 SPEC-010 supervised watcher, TLS 1.2/1.3, HSTS, 64KB 413 JSON, anti-spoofing & security headers', () => {
  const watcherPath = resolve(repoRoot, 'docker/nginx/readiness-watcher.sh');
  const entrypointPath = resolve(repoRoot, 'docker/nginx/entrypoint.sh');
  const nginxConfPath = resolve(repoRoot, 'docker/nginx/nginx.conf');
  const httpTemplatePath = resolve(repoRoot, 'docker/nginx/templates/http.conf.template');
  const tlsTemplatePath = resolve(repoRoot, 'docker/nginx/templates/tls.conf.template');

  it('supervises watcher and nginx fail-closed and fails closed on nginx -t / reload error', () => {
    const watcher = readFileSync(watcherPath, 'utf8');
    expect(watcher).toContain('exit 1');
    expect(watcher).toContain('READINESS_RELOAD_FAILED');

    const entrypoint = readFileSync(entrypointPath, 'utf8');
    expect(entrypoint).toContain('DEPLOY_PROFILE');
    expect(entrypoint).toContain('NGINX_PID');
    expect(entrypoint).toContain('WATCHER_PID');
    expect(entrypoint).toContain('kill -0');
  });

  it('enforces safe X-Correlation-Id map, 64KB 413 JSON, web security headers, TLS 1.2/1.3, HSTS, and HTTP->HTTPS 301', () => {
    const nginxConf = readFileSync(nginxConfPath, 'utf8');
    expect(nginxConf).toContain('map $http_x_correlation_id $hra_correlation_id');
    expect(nginxConf).toContain('default $request_id;');

    const httpTpl = readFileSync(httpTemplatePath, 'utf8');
    expect(httpTpl).toContain('error_page 413 = @api_payload_too_large;');
    expect(httpTpl).toContain('PAYLOAD_TOO_LARGE');
    expect(httpTpl).toContain('proxy_set_header X-Correlation-Id $hra_correlation_id;');
    expect(httpTpl).toContain('X-Content-Type-Options');
    expect(httpTpl).toContain('X-Frame-Options');
    expect(httpTpl).toContain('Referrer-Policy');
    expect(httpTpl).toContain('Permissions-Policy');
    expect(httpTpl).toContain('Content-Security-Policy');

    const tlsTpl = readFileSync(tlsTemplatePath, 'utf8');
    expect(tlsTpl).toContain('ssl_protocols TLSv1.2 TLSv1.3;');
    expect(tlsTpl).toContain('Strict-Transport-Security');
    expect(tlsTpl).toContain('return 301 https://');
    expect(tlsTpl).toContain('client_max_body_size 64k;');
    expect(tlsTpl).toContain('PAYLOAD_TOO_LARGE');
    expect(tlsTpl).toContain('proxy_set_header X-Forwarded-For $remote_addr;');
    expect(tlsTpl).toContain('proxy_set_header X-Correlation-Id $hra_correlation_id;');
    expect(tlsTpl).toContain('proxy_intercept_errors off;');
    expect(tlsTpl).toContain('proxy_next_upstream off;');
    expect(tlsTpl).not.toContain('non_idempotent');
    expect(tlsTpl).not.toContain('http_503');
  });
});

describe('T023–T027 SPEC-010 reproducible TLS compose, fail-closed env validators, and RF-062 scripts', () => {
  const tlsComposePath = resolve(repoRoot, 'docker/docker-compose.tls.yml');
  const validateShPath = resolve(repoRoot, 'scripts/deploy/validate-env.sh');
  const validatePs1Path = resolve(repoRoot, 'scripts/deploy/validate-env.ps1');
  const backupShPath = resolve(repoRoot, 'scripts/deploy/backup-db.sh');
  const restoreShPath = resolve(repoRoot, 'scripts/deploy/restore-db.sh');
  const wrapperPs1Path = resolve(repoRoot, 'scripts/deploy/db-backup-restore.ps1');

  it('mounts external TLS_CERT_PATH and TLS_KEY_PATH read-only in docker/docker-compose.tls.yml', () => {
    const tlsCompose = readFileSync(tlsComposePath, 'utf8');
    expect(tlsCompose).toContain('TLS_CERT_PATH');
    expect(tlsCompose).toContain('/etc/nginx/certs/tls.crt:ro');
    expect(tlsCompose).toContain('TLS_KEY_PATH');
    expect(tlsCompose).toContain('/etc/nginx/certs/tls.key:ro');
  });

  it('provides fail-closed env validators and RF-062 stage-verify-swap backup/restore scripts', () => {
    const valSh = readFileSync(validateShPath, 'utf8');
    const valPs1 = readFileSync(validatePs1Path, 'utf8');
    for (const content of [valSh, valPs1]) {
      expect(content).toContain('DEPLOY_PROFILE');
      expect(content).toContain('TRUST_PROXY');
      expect(content).toContain('COOKIE_SECURE');
      expect(content).toContain('SYNTHETIC_DATA_ONLY');
      expect(content).toContain('MFA_ENCRYPTION_KEY');
      expect(content).toContain('REPORT_SEAL_KEY');
    }

    const backup = readFileSync(backupShPath, 'utf8');
    expect(backup).toContain('pg_dump');
    expect(backup).toContain('--format=custom');
    expect(backup).toContain('pg_export_snapshot');
    expect(backup).toContain('--snapshot=');
    expect(backup).toContain('pg_restore --list');
    expect(backup).toContain('sha256sum');
    expect(backup).toContain('syntheticOnly');

    const restore = readFileSync(restoreShPath, 'utf8');
    expect(restore).toContain('hra_restore_staging_');
    expect(restore).toContain('hra_rollback_');
    expect(restore).toContain('--single-transaction');
    expect(restore).toContain('ALTER DATABASE');
    expect(restore).toContain('FLUSHDB');
    expect(restore).toContain('RESTORE_ROLLBACK_UNPROVEN');
    expect(restore).toContain('/ready');

    const wrapper = readFileSync(wrapperPs1Path, 'utf8');
    expect(wrapper).toContain('backup-db.sh');
    expect(wrapper).toContain('restore-db.sh');
  });

  it('executes fail-closed env validator rejecting placeholders, TRUST_PROXY=true, TLS mismatches, and never echoing secrets', () => {
    const runValidator = (envContent: string) => {
      const tempEnv = resolve(
        tmpdir(),
        `spec010-val-${Date.now()}-${Math.random().toString(36).slice(2)}.env`,
      );
      writeFileSync(tempEnv, envContent, 'utf8');
      try {
        if (process.platform === 'win32') {
          return spawnSync(
            'powershell.exe',
            [
              '-NoProfile',
              '-ExecutionPolicy',
              'Bypass',
              '-File',
              validatePs1Path,
              '-EnvFile',
              tempEnv,
            ],
            { encoding: 'utf8' },
          );
        }
        return spawnSync('bash', [validateShPath, '--env-file', tempEnv], { encoding: 'utf8' });
      } finally {
        rmSync(tempEnv, { force: true });
      }
    };

    const secretMarker = 'super_secret_synthetic_token_9876543210_never_echo';
    const dniInternalSecretMarker = 'unit_test_dni_internal_secret_9876543210_never_echo';
    const dniSealKeyMarker = '11223344556677889900aabbccddeeff11223344556677889900aabbccddeeff';
    const validHttp = [
      'DEPLOY_PROFILE=http',
      'NGINX_HTTP_PORT=8080',
      'NGINX_HTTPS_PORT=8443',
      'TLS_CERT_PATH=',
      'TLS_KEY_PATH=',
      'WEB_BASE_URL=http://127.0.0.1:8080',
      'TRUST_PROXY=172.28.10.10',
      'COOKIE_SECURE=false',
      'POSTGRES_USER=hra_deploy_synthetic',
      'POSTGRES_PASSWORD=synthetic_password_val_ok',
      'POSTGRES_DB=hra_citas_v2_deploy',
      `CSRF_SECRET=${secretMarker}`,
      'MFA_ENCRYPTION_KEY=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      'REPORT_SEAL_KEY=fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
      'DNI_ADAPTER_MODE=stub',
      'DNI_ADAPTER_BASE_URL=http://dni-adapter:8000',
      `DNI_ADAPTER_INTERNAL_SECRET=${dniInternalSecretMarker}`,
      `DNI_PROVENANCE_SEAL_KEY=${dniSealKeyMarker}`,
      'AI_ASSISTANT_MODE=stub',
      'AI_ASSISTANT_BASE_URL=http://ai-assistant:8001',
      'AI_ASSISTANT_INTERNAL_SECRET=445566778899aabbccddeeff00112233445566778899aabbccddeeff00112233',
      'SYNTHETIC_DATA_ONLY=true',
    ].join('\n');

    const ok = runValidator(validHttp);
    expect(ok.status, ok.stderr).toBe(0);
    expect(ok.stdout + ok.stderr).not.toContain(secretMarker);
    expect(ok.stdout + ok.stderr).not.toContain(dniInternalSecretMarker);
    expect(ok.stdout + ok.stderr).not.toContain(dniSealKeyMarker);

    const bad = runValidator(
      validHttp
        .replace('TRUST_PROXY=172.28.10.10', 'TRUST_PROXY=true')
        .replace('DEPLOY_PROFILE=http', 'DEPLOY_PROFILE=tls')
        .replace('SYNTHETIC_DATA_ONLY=true', 'SYNTHETIC_DATA_ONLY=false')
        .replace('POSTGRES_PASSWORD=synthetic_password_val_ok', 'POSTGRES_PASSWORD=change_me_now'),
    );
    expect(bad.status).toBe(2);
    expect(bad.stdout + bad.stderr).not.toContain(secretMarker);
    expect(bad.stdout + bad.stderr).not.toContain(dniInternalSecretMarker);
    expect(bad.stdout + bad.stderr).not.toContain(dniSealKeyMarker);
    expect(bad.stderr).toContain('TRUST_PROXY');
    expect(bad.stderr).toContain('COOKIE_SECURE');
    expect(bad.stderr).toContain('SYNTHETIC_DATA_ONLY');

    // Missing DNI secrets must fail closed without exposing other secrets
    const missingDni = runValidator(
      validHttp
        .replace(`DNI_ADAPTER_INTERNAL_SECRET=${dniInternalSecretMarker}`, '')
        .replace(`DNI_PROVENANCE_SEAL_KEY=${dniSealKeyMarker}`, ''),
    );
    expect(missingDni.status).toBe(2);
    expect(missingDni.stderr).toContain('DNI_ADAPTER_INTERNAL_SECRET');
    expect(missingDni.stderr).toContain('DNI_PROVENANCE_SEAL_KEY');
    expect(missingDni.stdout + missingDni.stderr).not.toContain(secretMarker);

    // Invalid/placeholder or reused DNI secrets must fail closed without echoing values
    const placeholderSecret = 'replace_with_32_char_placeholder_secret_never_echo';
    const invalidOrReusedDni = runValidator(
      validHttp
        .replace(
          `DNI_ADAPTER_INTERNAL_SECRET=${dniInternalSecretMarker}`,
          `DNI_ADAPTER_INTERNAL_SECRET=${placeholderSecret}`,
        )
        .replace(
          `DNI_PROVENANCE_SEAL_KEY=${dniSealKeyMarker}`,
          'DNI_PROVENANCE_SEAL_KEY=fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
        ),
    );
    expect(invalidOrReusedDni.status).toBe(2);
    expect(invalidOrReusedDni.stderr).toContain('DNI_ADAPTER_INTERNAL_SECRET');
    expect(invalidOrReusedDni.stderr).toContain('DNI_PROVENANCE_SEAL_KEY');
    expect(invalidOrReusedDni.stdout + invalidOrReusedDni.stderr).not.toContain(placeholderSecret);
    expect(invalidOrReusedDni.stdout + invalidOrReusedDni.stderr).not.toContain(
      'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
    );
    // Keep execFileSync reference unused warning avoided
    expect(typeof execFileSync).toBe('function');
  });

  it('wires spec010-topology job with always() Docker cleanup into ci.yml and fail-closed ci-summary', () => {
    const ci = readFileSync(ciPath, 'utf8');
    expect(ci).toContain('spec010-topology:');
    expect(ci).toContain('vitest.topology.config.ts');
    expect(ci).toContain('docker-compose.deploy.yml');
    expect(ci).toContain('docker-compose.tls.yml');
    expect(ci).toContain('needs.spec010-topology.result');
    expect(ci).toMatch(/spec010-topology:[\s\S]*DATABASE_URL:\s*postgresql:\/\/hra_ci:/);
    expect(ci).toMatch(/spec010-topology:[\s\S]*if:\s*always\(\)/);
  });
});
