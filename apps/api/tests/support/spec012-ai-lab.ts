import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import dotenv from 'dotenv';
import { Client } from 'pg';
import type { Logger } from 'pino';
import { seedSyntheticData } from '../../prisma/seeds/synthetic.seed.js';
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
  rpmLimit?: number;
  tpmLimit?: number;
  replica2QuotaOverrides?: Record<string, string>;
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
  api1Pid: number;
  api2Pid: number;
  api2Url: string;
  fastApiUrl: string;
  fastApiPort: number;
  stopFastApi: () => Promise<void>;
  crashFastApi: () => Promise<void>;
  crashApi: (replica: 1 | 2) => Promise<void>;
  setQuotaTime: (iso: string, running?: boolean) => Promise<void>;
  duplicateNextInternalTurn: (replica: 1 | 2) => Promise<void>;
  loseNextQuotaCommitAck: (replica: 1 | 2) => Promise<void>;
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
  if (!process.env.DATABASE_URL) {
    dotenv.config({ path: path.join(REPO_ROOT, 'apps/api/.env') });
  }
  const baseUrl = process.env.DATABASE_URL;
  if (!baseUrl) {
    throw new Error('DATABASE_URL is required for SPEC-012 lab');
  }
  return baseUrl;
}

async function waitForHealth(
  url: string,
  timeoutMs = 15_000,
  healthPath = '/internal/v1/health',
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}${healthPath}`);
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
  const ownedChildren: ChildProcess[] = [];
  try {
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
      ownedChildren.push(fastApiProc);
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
      AI_ASSISTANT_RPM_LIMIT: String(options.rpmLimit ?? 5),
      AI_ASSISTANT_TPM_LIMIT: String(options.tpmLimit ?? 20000),
      AI_ASSISTANT_MAX_CONCURRENCY: String(options.maxConcurrency ?? 2),
      AI_ASSISTANT_TURN_TIMEOUT_MS: String(options.turnTimeoutMs ?? 12000),
      AI_ASSISTANT_HTTP_TIMEOUT_MS: String(options.httpTimeoutMs ?? 10000),
    };

    const env1 = parseEnv(baseEnvInput);
    const replica2Input = { ...baseEnvInput, ...options.replica2QuotaOverrides };
    const env2 = parseEnv(replica2Input);
    const logger = options.logger ?? createSilentLogger();

    const port1 = await allocateFreePort();
    const port2 = await allocateFreePort();
    async function launchApi(port: number, apiEnv: Record<string, string>): Promise<ChildProcess> {
      const processHandle = spawn(
        process.execPath,
        ['--import', 'tsx', path.join(REPO_ROOT, 'apps/api/tests/support/spec012-api-process.ts')],
        {
          cwd: REPO_ROOT,
          env: {
            ...process.env,
            ...apiEnv,
            API_PORT: String(port),
            API_HOST: '127.0.0.1',
            PGAPPNAME: `spec012-express-${port}`,
          },
          stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        },
      );
      ownedChildren.push(processHandle);
      let startupError = '';
      processHandle.stderr?.on('data', (chunk: Buffer) => {
        startupError = (startupError + chunk.toString()).slice(-2000);
      });
      processHandle.on('message', (message: unknown) => {
        const item = message as { type?: string; line?: string };
        if (item.type === 'LOG' && item.line) {
          try {
            logger.info(JSON.parse(item.line));
          } catch {
            logger.error('Invalid synthetic child log');
          }
        }
      });
      try {
        await Promise.race([
          waitForHealth(`http://127.0.0.1:${port}`, 20_000, '/health'),
          new Promise<never>((_resolve, reject) =>
            processHandle.once('exit', (code) =>
              reject(new Error(`Synthetic API startup exited ${code}: ${startupError}`)),
            ),
          ),
        ]);
        return processHandle;
      } catch (error) {
        processHandle.kill('SIGKILL');
        throw error;
      }
    }
    const api1Process = await launchApi(port1, baseEnvInput);
    let api2Process: ChildProcess;
    try {
      api2Process = await launchApi(port2, replica2Input);
    } catch (error) {
      api1Process.kill('SIGKILL');
      throw error;
    }
    const api1Url = `http://127.0.0.1:${port1}`;
    const api2Url = `http://127.0.0.1:${port2}`;
    async function stopApi(child: ChildProcess) {
      if (child.exitCode !== null || child.signalCode !== null) return;
      if (child.connected) child.send({ type: 'STOP' });
      await Promise.race([
        new Promise<void>((resolve) => child.once('exit', () => resolve())),
        delay(5000),
      ]);
      if (child.exitCode === null) {
        child.kill('SIGKILL');
        await new Promise<void>((resolve) => child.once('exit', () => resolve()));
      }
    }

    async function controlApi(child: ChildProcess, command: Record<string, unknown>) {
      await new Promise<void>((resolve, reject) => {
        const id = randomUUID();
        const timer = setTimeout(() => {
          child.off('message', reply);
          reject(new Error('Synthetic API control timeout'));
        }, 3000);
        function reply(value: unknown) {
          const message = value as { type?: string; id?: string };
          if (message.type === 'CONTROL_ACK' && message.id === id) {
            clearTimeout(timer);
            child.off('message', reply);
            resolve();
          }
        }
        child.on('message', reply);
        child.send({ ...command, id });
      });
    }
    async function crash(child: ChildProcess) {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const closed = new Promise<void>((resolve) => child.once('exit', () => resolve()));
      child.kill('SIGKILL');
      await closed;
    }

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
      const roleRow = await db.prisma.role.findUniqueOrThrow({
        where: { code: RoleCode.PACIENTE },
      });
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

    const createAdminDiagnosticsSession = async (
      emailPrefix = 'admin_diag',
    ): Promise<LabSession> => {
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
      api1Pid: api1Process.pid!,
      api2Pid: api2Process.pid!,
      fastApiUrl,
      fastApiPort,
      stopFastApi,
      crashFastApi: async () => {
        if (fastApiProc) {
          await crash(fastApiProc);
          fastApiProc = null;
        }
      },
      crashApi: (replica) => crash(replica === 1 ? api1Process : api2Process),
      setQuotaTime: async (iso, running = false) => {
        await Promise.all(
          [api1Process, api2Process]
            .filter((child) => child.exitCode === null && child.signalCode === null)
            .map((child) => controlApi(child, { type: 'QUOTA_CLOCK', iso, running })),
        );
      },
      duplicateNextInternalTurn: (replica) =>
        controlApi(replica === 1 ? api1Process : api2Process, { type: 'DUPLICATE_INTERNAL_TURN' }),
      loseNextQuotaCommitAck: (replica) =>
        controlApi(replica === 1 ? api1Process : api2Process, { type: 'LOSE_QUOTA_COMMIT_ACK' }),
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
        await Promise.all([stopApi(api1Process), stopApi(api2Process)]);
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
  } catch (error) {
    for (const child of ownedChildren) {
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    await db.disconnect();
    const cleanup = new Client({ connectionString: testMaintenanceUrl(baseUrl).href });
    await cleanup.connect();
    try {
      await cleanup.query(
        'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname=$1 AND pid<>pg_backend_pid()',
        [dbName],
      );
      await cleanup.query(`DROP DATABASE IF EXISTS "${dbName}"`);
    } finally {
      await cleanup.end();
    }
    throw error;
  }
}

export async function createSpec012BookingFixture(lab: Spec012AiLab, patientA: LabSession) {
  // Link patientA to a synthetic HospitalRecord
  const dniNum = `9${Math.floor(1000000 + Math.random() * 8999999)}`;
  const recordA = await lab.db.prisma.hospitalRecord.create({
    data: {
      id: randomUUID(),
      syntheticDni: dniNum,
      hraHistoryCode: `HCL-US3-${dniNum.slice(-5)}`,
      fullName: 'Paciente Sintetico US3 A',
      isSynthetic: true,
      dataSource: 'DEMO_SEED',
    },
  });
  await lab.db.prisma.$executeRaw`
      INSERT INTO account_hospital_links (id, account_id, hospital_record_id, linked_by_account_id, reason, linked_at)
      VALUES (${randomUUID()}::uuid, ${patientA.accountId}::uuid, ${recordA.id}::uuid, ${patientA.accountId}::uuid, 'SPEC-012 synthetic US3 test', now())
    `;
  await lab.db.prisma.$executeRaw`
      INSERT INTO appointment_demo_eligibility (id, patient_id, modality, decision, fixture_ref, valid_from, valid_until)
      VALUES (${randomUUID()}::uuid, ${recordA.id}::uuid, 'PARTICULAR'::"AppointmentModality", 'ELIGIBLE', 'SPEC012-US3-SYNTHETIC', now() - INTERVAL '1 day', now() + INTERVAL '30 days')
    `;

  // Create a future published synthetic schedule + bookable slot
  const est = await lab.db.prisma.hraEstablishment.findFirstOrThrow();
  const room = await lab.db.prisma.consultationRoom.findFirstOrThrow({
    where: { isActive: true, specialty: { isActive: true } },
    include: { specialty: true },
  });
  const spec = room.specialty;
  const policy = await lab.db.prisma.schedulingPolicyRevision.findFirstOrThrow({
    where: { effectiveUntil: null },
    include: { shifts: true },
  });
  const shift = policy.shifts[0]!;
  const physician = await lab.db.prisma.physician.create({
    data: {
      id: randomUUID(),
      establishmentId: est.id,
      codeNormalized: 'MED-US3-01',
      displayName: 'Medico Sintetico US3',
      isActive: true,
      specialties: { create: { specialtyId: spec.id, isActive: true } },
    },
  });
  const futureDay = new Date(Date.now() + 4 * 24 * 60 * 60 * 1000);
  while (futureDay.getUTCDay() === 0 || futureDay.getUTCDay() === 6) {
    futureDay.setUTCDate(futureDay.getUTCDate() + 1);
  }
  const localDate = new Date(
    Date.UTC(futureDay.getUTCFullYear(), futureDay.getUTCMonth(), futureDay.getUTCDate()),
  );
  // 08:00 America/Lima = 13:00 UTC, duration = policy.slotMinutes
  const startsAt = new Date(localDate.getTime() + 13 * 60 * 60 * 1000);
  const endsAt = new Date(startsAt.getTime() + policy.slotMinutes * 60 * 1000);
  const scheduleId = randomUUID();
  const revisionId = randomUUID();
  const slotId = randomUUID();
  await lab.db.prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SET CONSTRAINTS ALL DEFERRED`;
    await tx.$executeRaw`
        INSERT INTO schedules (id, establishment_id, version, current_revision_id, state)
        VALUES (${scheduleId}::uuid, ${est.id}::uuid, 1, ${revisionId}::uuid, 'PUBLISHED'::"ScheduleState")
      `;
    await tx.$executeRaw`
        INSERT INTO schedule_revisions (id, schedule_id, revision, policy_id, shift_id, physician_id, specialty_id, room_id, local_date, starts_at, ends_at, capacity)
        VALUES (${revisionId}::uuid, ${scheduleId}::uuid, 1, ${policy.id}::uuid, ${shift.id}::uuid, ${physician.id}::uuid, ${spec.id}::uuid, ${room.id}::uuid, ${localDate}::date, ${startsAt}::timestamptz, ${endsAt}::timestamptz, 1)
      `;
    await tx.$executeRaw`
        INSERT INTO availability_slots (id, schedule_id, physician_id, specialty_id, room_id, starts_at, ends_at)
        VALUES (${slotId}::uuid, ${scheduleId}::uuid, ${physician.id}::uuid, ${spec.id}::uuid, ${room.id}::uuid, ${startsAt}::timestamptz, ${endsAt}::timestamptz)
      `;
    await tx.$executeRaw`
        INSERT INTO physician_availability (id, physician_id, local_date, starts_at, ends_at, is_active)
        VALUES (${randomUUID()}::uuid, ${physician.id}::uuid, ${localDate}::date, ${startsAt}::timestamptz, ${endsAt}::timestamptz, true)
      `;
    await tx.$executeRaw`
        INSERT INTO schedule_occupancies (schedule_id, physician_id, room_id, starts_at, ends_at)
        VALUES (${scheduleId}::uuid, ${physician.id}::uuid, ${room.id}::uuid, ${startsAt}::timestamptz, ${endsAt}::timestamptz)
      `;
    await tx.$executeRaw`
        INSERT INTO schedule_revision_slots (schedule_id, revision_id, slot_id, ordinal)
        VALUES (${scheduleId}::uuid, ${revisionId}::uuid, ${slotId}::uuid, 1)
      `;
  });
  return {
    slotId,
    specialtyName: spec.name,
    specialtyId: spec.id,
    date: startsAt.toISOString().slice(0, 10),
  };
}
