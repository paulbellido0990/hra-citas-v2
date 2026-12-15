import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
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
export const LAB_PASSWORD = 'Clave-Sintetica-SPEC011-26!';
export const LAB_INTERNAL_SECRET =
  '9f8e7d6c5b4a39281716151413121110a1b2c3d4e5f60718293a4b5c6d7e8f90';
export const LAB_PROVENANCE_KEY =
  'e1d2c3b4a5968778695a4b3c2d1e0f102132435465768798a9bacbdcedfe0f1a';
export const LAB_REPORT_SEAL_KEY =
  'b1c2d3e4f5061728394a5b6c7d8e9f00112233445566778899aabbccddeeff01';
export const LAB_CSRF_SECRET = 'c1d2e3f4a5b60718293a4b5c6d7e8f901122334455667788';
export const LAB_MFA_KEY = 'a'.repeat(64);

function resolvePythonExecutable(): string {
  const candidates = [
    path.join(REPO_ROOT, 'services/dni-adapter/.venv/Scripts/python.exe'),
    path.join(REPO_ROOT, 'services/dni-adapter/.venv/bin/python'),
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
 * Test-only Python launcher that injects a programmatic monotonic clock into
 * `app.main.create_app(...)` without adding any env-var bypass to deliverable code (A-02).
 */
const HARNESS_FASTAPI_SCRIPT = `
import os, sys, time, uvicorn
from fastapi import Request
from fastapi.responses import JSONResponse
from app.config import DniAdapterSettings
from app.main import create_app

port = int(sys.argv[1])
secret = sys.argv[2]
initial_boot_ago = float(sys.argv[3])

clock_state = {"mono_offset": -initial_boot_ago, "wall_offset": -initial_boot_ago}

def wall_clock():
    return time.time() + clock_state["wall_offset"]

def mono_clock():
    return time.monotonic() + clock_state["mono_offset"]

settings = DniAdapterSettings(mode="stub", internal_secret=secret)
app = create_app(settings=settings, wall_clock=wall_clock, monotonic_clock=mono_clock)
if initial_boot_ago > 0:
    clock_state["mono_offset"] = 0.0
    clock_state["wall_offset"] = 0.0

# Harness-only clock control endpoint (never present in deliverable app.main)
@app.post("/__harness/clock")
async def harness_clock(request: Request):
    data = await request.json()
    if "mono_offset" in data:
        clock_state["mono_offset"] = float(data["mono_offset"])
    if "advance_seconds" in data:
        delta = float(data["advance_seconds"])
        clock_state["mono_offset"] += delta
        clock_state["wall_offset"] += delta
    if "simulate_boot_elapsed_seconds" in data:
        # Rebuild app with guard booted N seconds ago in lockstep so real Date.now() stays in sync
        elapsed = float(data["simulate_boot_elapsed_seconds"])
        clock_state["mono_offset"] = -elapsed
        clock_state["wall_offset"] = -elapsed
        new_app = create_app(settings=settings, wall_clock=wall_clock, monotonic_clock=mono_clock)
        clock_state["mono_offset"] = 0.0
        clock_state["wall_offset"] = 0.0
        app.router.routes[:] = [r for r in new_app.router.routes] + [r for r in app.router.routes if getattr(r, "path", "") == "/__harness/clock"]
    return JSONResponse({"ok": True, "mono_offset": clock_state["mono_offset"]})

uvicorn.run(app, host="127.0.0.1", port=port, workers=1, log_level="warning")
`;

export interface Spec011LabOptions {
  label?: string;
  initialQuarantineElapsed?: boolean;
  dailyQuotaReplica1?: number;
  dailyQuotaReplica2?: number;
  timeoutMs?: number;
  maxConcurrency?: number;
  logger?: Logger;
}

export interface AuthenticatedActor {
  accountId: string;
  email: string;
  cookieHeader: string;
  csrfToken: string;
  sessionId: string;
}

export class Spec011DniLab {
  readonly dbName: string;
  readonly databaseUrl: string;
  readonly fastApiUrl: string;
  readonly api1Url: string;
  readonly api2Url: string;
  readonly db: DatabaseContext;
  readonly env1: AppEnv;
  readonly env2: AppEnv;

  private readonly adminClient: Client;
  private readonly fastApiProc: ChildProcess;
  private readonly server1: http.Server;
  private readonly server2: http.Server;
  private readonly drain1: () => Promise<void>;
  private readonly drain2: () => Promise<void>;
  private readonly db2: DatabaseContext;
  private stopped = false;

  private constructor(init: {
    dbName: string;
    databaseUrl: string;
    fastApiUrl: string;
    api1Url: string;
    api2Url: string;
    db: DatabaseContext;
    db2: DatabaseContext;
    env1: AppEnv;
    env2: AppEnv;
    adminClient: Client;
    fastApiProc: ChildProcess;
    server1: http.Server;
    server2: http.Server;
    drain1: () => Promise<void>;
    drain2: () => Promise<void>;
  }) {
    this.dbName = init.dbName;
    this.databaseUrl = init.databaseUrl;
    this.fastApiUrl = init.fastApiUrl;
    this.api1Url = init.api1Url;
    this.api2Url = init.api2Url;
    this.db = init.db;
    this.db2 = init.db2;
    this.env1 = init.env1;
    this.env2 = init.env2;
    this.adminClient = init.adminClient;
    this.fastApiProc = init.fastApiProc;
    this.server1 = init.server1;
    this.server2 = init.server2;
    this.drain1 = init.drain1;
    this.drain2 = init.drain2;
  }

  static async start(options: Spec011LabOptions = {}): Promise<Spec011DniLab> {
    if (!process.env.DATABASE_URL) {
      dotenv.config({ path: path.join(REPO_ROOT, '.env') });
    }
    const maintUrl = testMaintenanceUrl(process.env.DATABASE_URL);
    const dbName = `hra_test_spec011_${(options.label ?? 'lab').replace(/[^a-z0-9_]/gi, '').toLowerCase()}_${randomBytes(6).toString('hex')}`;
    const targetUrl = new URL(maintUrl.href);
    targetUrl.pathname = `/${dbName}`;

    const adminClient = new Client({ connectionString: maintUrl.href });
    await adminClient.connect();
    let createdDb = false;
    let fastApiProc: ChildProcess | null = null;
    let db1: DatabaseContext | null = null;
    let db2: DatabaseContext | null = null;
    let server1: http.Server | null = null;
    let server2: http.Server | null = null;

    try {
      await adminClient.query(`CREATE DATABASE "${dbName}"`);
      createdDb = true;

      execFileSync(
        process.execPath,
        [path.join(REPO_ROOT, 'node_modules/prisma/build/index.js'), 'migrate', 'deploy'],
        {
          cwd: path.join(REPO_ROOT, 'apps/api'),
          env: { ...process.env, DATABASE_URL: targetUrl.href },
          stdio: 'pipe',
        },
      );

      db1 = createDatabaseContext(targetUrl.href);
      await seedSyntheticData(db1.prisma);
      db2 = createDatabaseContext(targetUrl.href);

      const fastApiPort = await allocateFreePort();
      const fastApiUrl = `http://127.0.0.1:${fastApiPort}`;
      const pyExe = resolvePythonExecutable();
      const initialBootAgo = options.initialQuarantineElapsed === false ? '0' : '70';
      fastApiProc = spawn(
        pyExe,
        ['-c', HARNESS_FASTAPI_SCRIPT, String(fastApiPort), LAB_INTERNAL_SECRET, initialBootAgo],
        {
          cwd: path.join(REPO_ROOT, 'services/dni-adapter'),
          env: {
            ...process.env,
            PYTHONUNBUFFERED: '1',
            DNI_ADAPTER_MODE: 'stub',
            DNI_ADAPTER_INTERNAL_SECRET: LAB_INTERNAL_SECRET,
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        },
      );

      let stderrBuf = '';
      fastApiProc.stderr?.on('data', (chunk) => {
        stderrBuf += String(chunk);
      });

      const deadline = Date.now() + 15_000;
      let healthy = false;
      while (Date.now() < deadline) {
        if (fastApiProc.exitCode !== null) {
          throw new Error(`FastAPI exited prematurely (${fastApiProc.exitCode}): ${stderrBuf}`);
        }
        try {
          const res = await fetch(`${fastApiUrl}/internal/v1/health`);
          if (res.status === 200) {
            healthy = true;
            break;
          }
        } catch {
          // retry until ready
        }
        await delay(100);
      }
      if (!healthy) {
        throw new Error(`FastAPI health timeout on ${fastApiUrl}: ${stderrBuf}`);
      }

      const makeEnv = (dailyQuota: number): AppEnv =>
        parseEnv({
          ...process.env,
          NODE_ENV: 'test',
          DATABASE_URL: targetUrl.href,
          COOKIE_SECURE: 'false',
          WEB_BASE_URL: LAB_ORIGIN,
          TRUST_PROXY: 'false',
          CSRF_SECRET: LAB_CSRF_SECRET,
          MFA_ENCRYPTION_KEY: LAB_MFA_KEY,
          REPORT_SEAL_KEY: LAB_REPORT_SEAL_KEY,
          DNI_ADAPTER_MODE: 'stub',
          DNI_ADAPTER_BASE_URL: fastApiUrl,
          DNI_ADAPTER_INTERNAL_SECRET: LAB_INTERNAL_SECRET,
          DNI_PROVENANCE_SEAL_KEY: LAB_PROVENANCE_KEY,
          DNI_ADAPTER_DAILY_QUOTA: String(dailyQuota),
          DNI_ADAPTER_ABUSE_THRESHOLD: '11',
          DNI_ADAPTER_MAX_CONCURRENCY: String(options.maxConcurrency ?? 8),
          DNI_ADAPTER_TIMEOUT_MS: String(options.timeoutMs ?? 3500),
        });

      const env1 = makeEnv(options.dailyQuotaReplica1 ?? 100);
      const env2 = makeEnv(options.dailyQuotaReplica2 ?? options.dailyQuotaReplica1 ?? 100);

      const app1Bundle = createApp({ env: env1, db: db1, logger: options.logger });
      const app2Bundle = createApp({ env: env2, db: db2, logger: options.logger });

      const port1 = await allocateFreePort();
      const port2 = await allocateFreePort();

      server1 = http.createServer(app1Bundle.app);
      server2 = http.createServer(app2Bundle.app);

      await new Promise<void>((resolve, reject) => {
        server1!.once('error', reject);
        server1!.listen(port1, '127.0.0.1', () => resolve());
      });
      await new Promise<void>((resolve, reject) => {
        server2!.once('error', reject);
        server2!.listen(port2, '127.0.0.1', () => resolve());
      });

      return new Spec011DniLab({
        dbName,
        databaseUrl: targetUrl.href,
        fastApiUrl,
        api1Url: `http://127.0.0.1:${port1}`,
        api2Url: `http://127.0.0.1:${port2}`,
        db: db1,
        db2,
        env1,
        env2,
        adminClient,
        fastApiProc,
        server1,
        server2,
        drain1: app1Bundle.drainBackgroundWork,
        drain2: app2Bundle.drainBackgroundWork,
      });
    } catch (error) {
      if (server1) server1.close();
      if (server2) server2.close();
      if (fastApiProc && fastApiProc.exitCode === null) fastApiProc.kill('SIGKILL');
      if (db1) await db1.disconnect().catch(() => undefined);
      if (db2) await db2.disconnect().catch(() => undefined);
      if (createdDb) {
        await adminClient
          .query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`)
          .catch(() => undefined);
      }
      await adminClient.end().catch(() => undefined);
      throw error;
    }
  }

  async advanceFastApiClock(seconds: number): Promise<void> {
    const res = await fetch(`${this.fastApiUrl}/__harness/clock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ simulate_boot_elapsed_seconds: seconds }),
    });
    if (!res.ok) {
      throw new Error(`Failed to advance FastAPI harness clock: ${res.status}`);
    }
  }

  async createActor(params: {
    localName: string;
    role: RoleCode;
    enableMfa?: boolean;
    scopes?: Array<'create_manual' | 'lookup' | 'correct' | 'dni_adapter_lookup'>;
    apiUrl?: string;
  }): Promise<AuthenticatedActor> {
    const email = `${params.localName}-${randomBytes(3).toString('hex')}@${this.env1.SYNTHETIC_EMAIL_DOMAIN}`;
    const roleRow = await this.db.prisma.role.findUniqueOrThrow({ where: { code: params.role } });
    const est = await this.db.prisma.hraEstablishment.findFirstOrThrow();

    const totpSecret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
    const encryptedTotp = encryptTotpSecret(totpSecret, this.env1.MFA_ENCRYPTION_KEY);
    const account = await this.db.prisma.digitalAccount.create({
      data: {
        email,
        passwordHash: await hashPassword(LAB_PASSWORD),
        status: 'ACTIVE',
        contactVerifiedAt: new Date(),
        mfaStatus:
          roleRow.isPrivileged && params.enableMfa !== false
            ? 'ENABLED'
            : roleRow.isPrivileged
              ? 'REQUIRED_UNCONFIGURED'
              : 'NOT_REQUIRED',
        accountRoles: { create: { roleId: roleRow.id } },
        ...(roleRow.isPrivileged && params.enableMfa !== false
          ? {
              mfaFactor: {
                create: {
                  secretCiphertext: new Uint8Array(encryptedTotp.secretCiphertext),
                  secretIv: new Uint8Array(encryptedTotp.secretIv),
                  secretAuthTag: new Uint8Array(encryptedTotp.secretAuthTag),
                  keyVersion: encryptedTotp.keyVersion,
                  enrolledAt: new Date(),
                },
              },
            }
          : {}),
      },
    });

    for (const action of params.scopes ?? []) {
      await this.db.prisma.hospitalRecordScope.create({
        data: {
          accountId: account.id,
          establishmentId: est.id,
          action,
        },
      });
    }

    const baseUrl = params.apiUrl ?? this.api1Url;
    const fetchCsrf = async () => {
      const r = await fetch(`${baseUrl}/api/v1/auth/csrf-token`, {
        method: 'GET',
        headers: {
          Origin: LAB_ORIGIN,
          ...(cookies.size > 0 ? { Cookie: this.formatCookieHeader(cookies) } : {}),
        },
      });
      if (r.status !== 200) {
        throw new Error(`Lab CSRF bootstrap failed: ${r.status}`);
      }
      const body = (await r.json()) as { csrfToken?: string };
      for (const [k, v] of this.extractCookies(r.headers.getSetCookie())) {
        cookies.set(k, v);
      }
      return body.csrfToken ?? '';
    };

    const cookies = new Map<string, string>();
    let csrfToken = await fetchCsrf();

    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: LAB_ORIGIN,
        Cookie: this.formatCookieHeader(cookies),
        'X-CSRF-Token': csrfToken,
      },
      body: JSON.stringify({ email, password: LAB_PASSWORD }),
    });
    if (loginRes.status !== 200) {
      throw new Error(`Lab login failed for ${email}: ${loginRes.status} ${await loginRes.text()}`);
    }
    for (const [k, v] of this.extractCookies(loginRes.headers.getSetCookie())) {
      cookies.set(k, v);
    }
    csrfToken = await fetchCsrf();

    if (roleRow.isPrivileged && params.enableMfa !== false) {
      const code = generateTotpCode(totpSecret);
      const mfaRes = await fetch(`${baseUrl}/api/v1/auth/mfa/verify`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: LAB_ORIGIN,
          Cookie: this.formatCookieHeader(cookies),
          'X-CSRF-Token': csrfToken,
        },
        body: JSON.stringify({ code }),
      });
      if (mfaRes.status !== 200) {
        throw new Error(`Lab MFA verify failed: ${mfaRes.status} ${await mfaRes.text()}`);
      }
      for (const [k, v] of this.extractCookies(mfaRes.headers.getSetCookie())) {
        cookies.set(k, v);
      }
      csrfToken = await fetchCsrf();
    }

    const session = await this.db.prisma.session.findFirstOrThrow({
      where: { accountId: account.id, status: 'ACTIVE' },
      orderBy: { createdAt: 'desc' },
    });

    return {
      accountId: account.id,
      email,
      cookieHeader: this.formatCookieHeader(cookies),
      csrfToken,
      sessionId: session.id,
    };
  }

  private extractCookies(setCookies: string[]): Map<string, string> {
    const map = new Map<string, string>();
    for (const raw of setCookies) {
      const pair = raw.split(';', 1)[0];
      if (!pair) continue;
      const eq = pair.indexOf('=');
      if (eq <= 0) continue;
      map.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
    }
    return map;
  }

  private formatCookieHeader(cookies: Map<string, string>): string {
    return [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;

    await Promise.allSettled([
      new Promise<void>((resolve) => this.server1.close(() => resolve())),
      new Promise<void>((resolve) => this.server2.close(() => resolve())),
    ]);

    if (this.fastApiProc.exitCode === null) {
      this.fastApiProc.kill('SIGTERM');
      await delay(150);
      if (this.fastApiProc.exitCode === null) {
        this.fastApiProc.kill('SIGKILL');
      }
    }

    await Promise.allSettled([this.drain1(), this.drain2()]);
    await Promise.allSettled([this.db.disconnect(), this.db2.disconnect()]);

    try {
      await this.adminClient.query(`DROP DATABASE IF EXISTS "${this.dbName}" WITH (FORCE)`);
    } finally {
      await this.adminClient.end().catch(() => undefined);
    }
  }
}

export function newSyntheticAttestationId(): string {
  return randomUUID();
}
