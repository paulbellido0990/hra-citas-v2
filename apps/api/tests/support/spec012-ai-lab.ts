import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import dotenv from 'dotenv';
import { Client } from 'pg';
import type { Logger } from 'pino';
import { seedSyntheticData } from '../../prisma/seeds/synthetic.seed.js';
import { createApp } from '../../src/app.js';
import { parseEnv, type AppEnv } from '../../src/config/env.js';
import { RoleCode } from '../../src/generated/prisma/client.js';
import { createDatabaseContext, type DatabaseContext } from '../../src/shared/db/prisma.js';
import { hashPassword } from '../../src/shared/security/password.js';
import { encryptTotpSecret, generateTotpCode } from '../../src/shared/security/totp.js';
import { testMaintenanceUrl } from './test-database-target.js';

export const REPO_ROOT = path.resolve(import.meta.dirname, '../../../..');
export const LAB_ORIGIN = 'http://127.0.0.1:5173';
export const LAB_PASSWORD = 'Clave-Sintetica-SPEC012-26!';
export const LAB_AI_INTERNAL_SECRET =
  '7a6b5c4d3e2f1098a7b6c5d4e3f21098a7b6c5d4e3f21098a7b6c5d4e3f21098';
export const LAB_DNI_INTERNAL_SECRET =
  '9f8e7d6c5b4a39281716151413121110a1b2c3d4e5f60718293a4b5c6d7e8f90';
export const LAB_DNI_PROVENANCE_KEY =
  'e1d2c3b4a5968778695a4b3c2d1e0f102132435465768798a9bacbdcedfe0f1a';
export const LAB_REPORT_SEAL_KEY =
  'b1c2d3e4f5061728394a5b6c7d8e9f00112233445566778899aabbccddeeff01';
export const LAB_CSRF_SECRET = 'c1d2e3f4a5b60718293a4b5c6d7e8f901122334455667788';
export const LAB_MFA_KEY = 'a'.repeat(64);

function resolveAiPythonExecutable(): string {
  const candidates = [
    path.join(REPO_ROOT, 'services/ai-assistant/.venv/Scripts/python.exe'),
    path.join(REPO_ROOT, 'services/ai-assistant/.venv/bin/python'),
    'python3',
    'python',
  ];
  for (const candidate of candidates) {
    if (!candidate.includes(path.sep) && !candidate.includes('/')) {
      return candidate;
    }
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return 'python3';
}

async function allocateFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const address = srv.address();
      if (!address || typeof address === 'string') {
        srv.close(() => reject(new Error('Failed to allocate ephemeral port')));
        return;
      }
      const { port } = address;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

/**
 * Harness-only launcher for services/ai-assistant/ allowing injectable clocks and
 * causal fault injection without exposing any bypass in deliverable app.main.
 */
const HARNESS_AI_FASTAPI_SCRIPT = `
import asyncio, sys, time, uvicorn
from fastapi import Request
from fastapi.responses import JSONResponse
from app.config import AiAssistantSettings
from app.main import create_app

port = int(sys.argv[1])
secret = sys.argv[2]
initial_boot_ago = float(sys.argv[3])

clock_state = {"mono_offset": -initial_boot_ago, "wall_offset": -initial_boot_ago}
fault_state = {"delay_ms": 0, "force_status": None, "force_dispatch_status": None}

def wall_clock():
    return time.time() + clock_state["wall_offset"]

def mono_clock():
    return time.monotonic() + clock_state["mono_offset"]

settings = AiAssistantSettings(mode="stub", internal_secret=secret)
app = create_app(
    settings=settings,
    wall_clock=wall_clock,
    monotonic_clock=mono_clock,
    fault_state=fault_state,
)
if initial_boot_ago > 0:
    clock_state["mono_offset"] = 0.0
    clock_state["wall_offset"] = 0.0

@app.post("/__harness/control")
async def harness_control(request: Request):
    data = await request.json()
    if "delay_ms" in data:
        fault_state["delay_ms"] = int(data["delay_ms"])
    if "force_status" in data:
        fault_state["force_status"] = data["force_status"]
    if "force_dispatch_status" in data:
        fault_state["force_dispatch_status"] = data["force_dispatch_status"]
    if "advance_seconds" in data:
        delta = float(data["advance_seconds"])
        clock_state["mono_offset"] += delta
        clock_state["wall_offset"] += delta
    return JSONResponse({"ok": True, "fault_state": fault_state})

uvicorn.run(app, host="127.0.0.1", port=port, workers=1, log_level="warning")
`;

export interface Spec012LabOptions {
  initialBootAgoSeconds?: number;
  dailyQuota?: number;
  maxConcurrency?: number;
  turnTimeoutMs?: number;
  httpTimeoutMs?: number;
  aiMode?: 'stub' | 'faq_fallback';
  startFastApi?: boolean;
  logger?: Logger;
}

export interface LabSession {
  cookieHeader: string;
  csrfToken: string;
  accountId: string;
  email: string;
}

export interface Spec012AiLab {
  databaseUrl: string;
  dbName: string;
  db: DatabaseContext;
  env1: AppEnv;
  env2: AppEnv;
  api1Url: string;
  api2Url: string;
  fastApiUrl: string;
  fastApiPort: number;
  stopFastApi: () => Promise<void>;
  restartFastApi: (bootAgoSeconds?: number) => Promise<void>;
  configureFault: (payload: {
    delay_ms?: number;
    force_status?: number | null;
    force_dispatch_status?: string | null;
    advance_seconds?: number;
  }) => Promise<void>;
  createPatientSession: (emailPrefix?: string) => Promise<LabSession>;
  createAdminDiagnosticsSession: (emailPrefix?: string) => Promise<LabSession>;
  cleanup: () => Promise<void>;
}

function loadBaseDatabaseUrl(): string {
  dotenv.config({ path: path.join(REPO_ROOT, 'apps/api/.env') });
  const baseUrl = process.env.DATABASE_URL;
  if (!baseUrl) {
    throw new Error('DATABASE_URL is required for SPEC-012 lab');
  }
  return baseUrl;
}

async function waitForHealth(url: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/internal/v1/health`);
      if (res.ok) return;
    } catch {
      // retry until ready
    }
    await delay(100);
  }
  throw new Error(`FastAPI ai-assistant did not become healthy at ${url} within ${timeoutMs}ms`);
}

function createSilentLogger(): Logger {
  const noop = () => undefined;
  const logger = {
    level: 'silent',
    fatal: noop,
    error: noop,
    warn: noop,
    info: noop,
    debug: noop,
    trace: noop,
    silent: noop,
    child: () => logger,
  };
  return logger as unknown as Logger;
}

function parseSetCookie(setCookies: string[]): Map<string, string> {
  const jar = new Map<string, string>();
  for (const raw of setCookies) {
    const first = raw.split(';', 1)[0];
    if (!first) continue;
    const eq = first.indexOf('=');
    if (eq <= 0) continue;
    jar.set(first.slice(0, eq).trim(), first.slice(eq + 1).trim());
  }
  return jar;
}

export async function startSpec012AiLab(options: Spec012LabOptions = {}): Promise<Spec012AiLab> {
  const baseUrl = loadBaseDatabaseUrl();
  const dbName = `hra_spec012_lab_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
  const targetUrlObj = new URL(baseUrl);
  targetUrlObj.pathname = `/${dbName}`;
  const databaseUrl = targetUrlObj.toString();

  const adminClient = new Client({ connectionString: testMaintenanceUrl(baseUrl).href });
  await adminClient.connect();
  try {
    await adminClient.query(`CREATE DATABASE "${dbName}"`);
  } finally {
    await adminClient.end();
  }

  execFileSync(
    process.execPath,
    [path.join(REPO_ROOT, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'],
    {
      cwd: path.join(REPO_ROOT, 'apps/api'),
      env: { ...process.env, NODE_ENV: 'test', DATABASE_URL: databaseUrl },
      stdio: 'pipe',
    },
  );

  const db = createDatabaseContext(databaseUrl);
  await seedSyntheticData(db.prisma);

  const fastApiPort = await allocateFreePort();
  const fastApiUrl = `http://127.0.0.1:${fastApiPort}`;
  let fastApiProc: ChildProcess | null = null;

  const launchFastApi = async (bootAgoSeconds: number): Promise<void> => {
    const py = resolveAiPythonExecutable();
    fastApiProc = spawn(
      py,
      [
        '-c',
        HARNESS_AI_FASTAPI_SCRIPT,
        String(fastApiPort),
        LAB_AI_INTERNAL_SECRET,
        String(bootAgoSeconds),
      ],
      {
        cwd: path.join(REPO_ROOT, 'services/ai-assistant'),
        env: { ...process.env, PYTHONUNBUFFERED: '1' },
        stdio: 'pipe',
      },
    );
    await waitForHealth(fastApiUrl);
  };

  if (options.startFastApi !== false) {
    await launchFastApi(options.initialBootAgoSeconds ?? 70);
  }

  const baseEnvInput: Record<string, string> = {
    NODE_ENV: 'test',
    DATABASE_URL: databaseUrl,
    WEB_BASE_URL: LAB_ORIGIN,
    TRUST_PROXY: 'false',
    COOKIE_SECURE: 'false',
    CSRF_SECRET: LAB_CSRF_SECRET,
    MFA_ENCRYPTION_KEY: LAB_MFA_KEY,
    REPORT_SEAL_KEY: LAB_REPORT_SEAL_KEY,
    DNI_ADAPTER_MODE: 'stub',
    DNI_ADAPTER_BASE_URL: 'http://127.0.0.1:8000',
    DNI_ADAPTER_INTERNAL_SECRET: LAB_DNI_INTERNAL_SECRET,
    DNI_PROVENANCE_SEAL_KEY: LAB_DNI_PROVENANCE_KEY,
    AI_ASSISTANT_MODE: options.aiMode ?? 'stub',
    AI_ASSISTANT_BASE_URL: fastApiUrl,
    AI_ASSISTANT_INTERNAL_SECRET: LAB_AI_INTERNAL_SECRET,
    AI_ASSISTANT_DAILY_QUOTA: String(options.dailyQuota ?? 20),
    AI_ASSISTANT_MAX_CONCURRENCY: String(options.maxConcurrency ?? 2),
    AI_ASSISTANT_TURN_TIMEOUT_MS: String(options.turnTimeoutMs ?? 12000),
    AI_ASSISTANT_HTTP_TIMEOUT_MS: String(options.httpTimeoutMs ?? 10000),
  };

  const env1 = parseEnv(baseEnvInput);
  const env2 = parseEnv(baseEnvInput);
  const logger = options.logger ?? createSilentLogger();

  const app1Bundle = createApp({ env: env1, db, logger });
  const app2Bundle = createApp({ env: env2, db, logger });

  const port1 = await allocateFreePort();
  const port2 = await allocateFreePort();
  const srv1 = http.createServer(app1Bundle.app);
  const srv2 = http.createServer(app2Bundle.app);
  await new Promise<void>((resolve) => srv1.listen(port1, '127.0.0.1', resolve));
  await new Promise<void>((resolve) => srv2.listen(port2, '127.0.0.1', resolve));

  const api1Url = `http://127.0.0.1:${port1}`;
  const api2Url = `http://127.0.0.1:${port2}`;

  const stopFastApi = async (): Promise<void> => {
    if (!fastApiProc) return;
    const proc = fastApiProc;
    fastApiProc = null;
    proc.kill('SIGTERM');
    await Promise.race([
      new Promise<void>((resolve) => proc.once('exit', () => resolve())),
      delay(3000),
    ]);
    if (proc.exitCode === null) {
      proc.kill('SIGKILL');
    }
  };

  const createPatientSession = async (emailPrefix = 'pac_chatbot'): Promise<LabSession> => {
    const suffix = randomUUID().slice(0, 8);
    const email = `${emailPrefix}_${suffix}@synthetic.hra.local`;
    const roleRow = await db.prisma.role.findUniqueOrThrow({ where: { code: RoleCode.PACIENTE } });
    const passwordHash = await hashPassword(LAB_PASSWORD);
    const account = await db.prisma.digitalAccount.create({
      data: {
        email,
        passwordHash,
        status: 'ACTIVE',
        contactVerifiedAt: new Date(),
        mfaStatus: 'NOT_REQUIRED',
        accountRoles: { create: { roleId: roleRow.id } },
      },
    });
    const cookies = new Map<string, string>();
    const csrf1Res = await fetch(`${api1Url}/api/v1/auth/csrf-token`, {
      headers: { origin: LAB_ORIGIN },
    });
    for (const [k, v] of parseSetCookie(csrf1Res.headers.getSetCookie())) cookies.set(k, v);
    const csrf1 = (await csrf1Res.json()) as { csrfToken: string };
    const loginRes = await fetch(`${api1Url}/api/v1/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: LAB_ORIGIN,
        cookie: Array.from(cookies.entries())
          .map(([k, v]) => `${k}=${v}`)
          .join('; '),
        'x-csrf-token': csrf1.csrfToken,
      },
      body: JSON.stringify({ email, password: LAB_PASSWORD }),
    });
    if (!loginRes.ok) {
      throw new Error(`Patient login failed (${loginRes.status}): ${await loginRes.text()}`);
    }
    for (const [k, v] of parseSetCookie(loginRes.headers.getSetCookie())) cookies.set(k, v);
    const csrfRes = await fetch(`${api1Url}/api/v1/auth/csrf-token`, {
      headers: {
        cookie: Array.from(cookies.entries())
          .map(([k, v]) => `${k}=${v}`)
          .join('; '),
        origin: LAB_ORIGIN,
      },
    });
    for (const [k, v] of parseSetCookie(csrfRes.headers.getSetCookie())) cookies.set(k, v);
    const cookieHeader = Array.from(cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
    const csrfBody = (await csrfRes.json()) as { csrfToken: string };
    return { cookieHeader, csrfToken: csrfBody.csrfToken, accountId: account.id, email };
  };

  const createAdminDiagnosticsSession = async (emailPrefix = 'admin_diag'): Promise<LabSession> => {
    const suffix = randomUUID().slice(0, 8);
    const email = `${emailPrefix}_${suffix}@synthetic.hra.local`;
    const roleRow = await db.prisma.role.findUniqueOrThrow({
      where: { code: RoleCode.ADMIN_SEGURIDAD },
    });
    const est = await db.prisma.hraEstablishment.findFirstOrThrow();
    const passwordHash = await hashPassword(LAB_PASSWORD);
    const totpSecret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
    const encryptedTotp = encryptTotpSecret(totpSecret, LAB_MFA_KEY);
    const account = await db.prisma.digitalAccount.create({
      data: {
        email,
        passwordHash,
        status: 'ACTIVE',
        contactVerifiedAt: new Date(),
        mfaStatus: 'ENABLED',
        accountRoles: { create: { roleId: roleRow.id } },
        mfaFactor: {
          create: {
            secretCiphertext: new Uint8Array(encryptedTotp.secretCiphertext),
            secretIv: new Uint8Array(encryptedTotp.secretIv),
            secretAuthTag: new Uint8Array(encryptedTotp.secretAuthTag),
            keyVersion: encryptedTotp.keyVersion,
            enrolledAt: new Date(),
          },
        },
      },
    });
    await db.prisma.reportScope.create({
      data: {
        accountId: account.id,
        establishmentId: est.id,
        action: 'diagnostics_read',
        generation: randomUUID(),
        updatedAt: new Date(),
      },
    });
    const cookies = new Map<string, string>();
    const csrf0Res = await fetch(`${api1Url}/api/v1/auth/csrf-token`, {
      headers: { origin: LAB_ORIGIN },
    });
    for (const [k, v] of parseSetCookie(csrf0Res.headers.getSetCookie())) cookies.set(k, v);
    const csrf0 = (await csrf0Res.json()) as { csrfToken: string };
    const loginRes = await fetch(`${api1Url}/api/v1/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: LAB_ORIGIN,
        cookie: Array.from(cookies.entries())
          .map(([k, v]) => `${k}=${v}`)
          .join('; '),
        'x-csrf-token': csrf0.csrfToken,
      },
      body: JSON.stringify({ email, password: LAB_PASSWORD }),
    });
    for (const [k, v] of parseSetCookie(loginRes.headers.getSetCookie())) cookies.set(k, v);
    const csrf1Res = await fetch(`${api1Url}/api/v1/auth/csrf-token`, {
      headers: {
        cookie: Array.from(cookies.entries())
          .map(([k, v]) => `${k}=${v}`)
          .join('; '),
        origin: LAB_ORIGIN,
      },
    });
    for (const [k, v] of parseSetCookie(csrf1Res.headers.getSetCookie())) cookies.set(k, v);
    const csrf1 = (await csrf1Res.json()) as { csrfToken: string };
    const mfaRes = await fetch(`${api1Url}/api/v1/auth/mfa/verify`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: Array.from(cookies.entries())
          .map(([k, v]) => `${k}=${v}`)
          .join('; '),
        'x-csrf-token': csrf1.csrfToken,
        origin: LAB_ORIGIN,
      },
      body: JSON.stringify({ code: generateTotpCode(totpSecret) }),
    });
    if (!mfaRes.ok) {
      throw new Error(`Admin MFA failed (${mfaRes.status}): ${await mfaRes.text()}`);
    }
    for (const [k, v] of parseSetCookie(mfaRes.headers.getSetCookie())) cookies.set(k, v);
    const csrf2Res = await fetch(`${api1Url}/api/v1/auth/csrf-token`, {
      headers: {
        cookie: Array.from(cookies.entries())
          .map(([k, v]) => `${k}=${v}`)
          .join('; '),
        origin: LAB_ORIGIN,
      },
    });
    for (const [k, v] of parseSetCookie(csrf2Res.headers.getSetCookie())) cookies.set(k, v);
    const cookieHeader = Array.from(cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
    const csrf2 = (await csrf2Res.json()) as { csrfToken: string };
    return { cookieHeader, csrfToken: csrf2.csrfToken, accountId: account.id, email };
  };

  return {
    databaseUrl,
    dbName,
    db,
    env1,
    env2,
    api1Url,
    api2Url,
    fastApiUrl,
    fastApiPort,
    stopFastApi,
    restartFastApi: async (bootAgoSeconds = 70) => {
      await stopFastApi();
      await launchFastApi(bootAgoSeconds);
    },
    configureFault: async (payload) => {
      const res = await fetch(`${fastApiUrl}/__harness/control`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error(`Harness control failed: ${res.status}`);
    },
    createPatientSession,
    createAdminDiagnosticsSession,
    cleanup: async () => {
      await stopFastApi();
      await new Promise<void>((resolve) => srv1.close(() => resolve()));
      await new Promise<void>((resolve) => srv2.close(() => resolve()));
      await db.disconnect();
      const dropClient = new Client({ connectionString: testMaintenanceUrl(baseUrl).href });
      await dropClient.connect();
      try {
        await dropClient.query(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
          [dbName],
        );
        await dropClient.query(`DROP DATABASE IF EXISTS "${dbName}"`);
      } finally {
        await dropClient.end();
      }
    },
  };
}
