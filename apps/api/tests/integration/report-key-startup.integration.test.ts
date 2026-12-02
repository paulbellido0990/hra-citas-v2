import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { createApp } from '../../src/app.js';
import { parseEnv } from '../../src/config/env.js';
import { createReportHttpFixture } from './report-http-fixture.js';

it('requires a canonical configuration before startup except for legacy TEST', async () => {
  const fixture = await createReportHttpFixture();
  try {
    const source: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'test',
      DATABASE_URL: fixture.app.services.env.DATABASE_URL,
    };
    delete source.REPORT_SEAL_KEY;
    const missing = parseEnv(source);
    expect(() => createApp({ db: fixture.db, env: missing })).not.toThrow();
    expect(() =>
      createApp({ db: fixture.db, env: { ...missing, NODE_ENV: 'development' } }),
    ).toThrow(/REPORT_SEAL_KEY/);
    const valid = randomBytes(32).toString('hex');
    const env = parseEnv({ ...source, REPORT_SEAL_KEY: valid });
    expect(env.REPORT_SEAL_KEY).toBe(valid);
    expect(() =>
      createApp({ db: fixture.db, env: { ...env, NODE_ENV: 'development' } }),
    ).not.toThrow();
    for (const bad of ['bad-private-value', 'A'.repeat(64), 'a'.repeat(63), valid + ' ']) {
      expect(() => parseEnv({ ...source, REPORT_SEAL_KEY: bad })).toThrow(/REPORT_SEAL_KEY/);
    }
    expect(fixture.app.services.env.REPORT_SEAL_KEY).toMatch(/^[0-9a-f]{64}$/);
    const child = spawnSync(
      process.execPath,
      [
        '--import',
        'tsx',
        '--input-type=module',
        '--eval',
        `
      import { once } from 'node:events';
      import { startServer } from './src/server.ts';
      import { getEnv } from './src/config/env.ts';
      import { getDatabaseContext } from './src/shared/db/prisma.ts';
      const started = startServer({ env: { ...getEnv(), API_PORT: 0 }, db: getDatabaseContext() });
      await once(started.server, 'listening');
      try {
        const reply = await fetch('http://127.0.0.1:' + started.server.address().port + '/health');
        if (!reply.ok) process.exitCode = 1;
      } finally {
        await started.close();
      }
    `,
      ],
      {
        env: await fixture.serverEnv({
          ...source,
          NODE_ENV: 'development',
          API_HOST: '127.0.0.1',
          REPORT_SEAL_KEY: valid,
        }),
        encoding: 'utf8',
        timeout: 8_000,
      },
    );
    expect(child.status).toBe(0);
    expect(child.stdout + child.stderr).not.toContain(valid);
  } finally {
    await fixture.dispose();
  }
}, 60_000);

it('rejects malformed configuration in the server process without echoing the private value', async () => {
  const fixture = await createReportHttpFixture();
  try {
    const entry = fileURLToPath(new URL('../../src/server.ts', import.meta.url));
    const tsx = fileURLToPath(
      new URL('../../../../node_modules/tsx/dist/cli.mjs', import.meta.url),
    );
    const sentinel = 'spec008-private-invalid-test-key';
    const result = spawnSync(process.execPath, [tsx, entry], {
      env: await fixture.serverEnv({
        ...process.env,
        DATABASE_URL: fixture.app.services.env.DATABASE_URL,
        NODE_ENV: 'development',
        REPORT_SEAL_KEY: sentinel,
        API_PORT: String(fixture.port),
      }),
      encoding: 'utf8',
      timeout: 5_000,
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('REPORT_SEAL_KEY');
    expect(result.stderr).not.toContain(sentinel);
  } finally {
    await fixture.dispose();
  }
}, 60_000);

it('rejects a missing or unrelated database before preparing a test subprocess', async () => {
  const fixture = await createReportHttpFixture();
  try {
    const expected = fixture.app.services.env.DATABASE_URL;
    const sentinel = new URL('/hra_test_appointments_' + randomBytes(16).toString('hex'), expected);
    sentinel.port = '1';
    for (const DATABASE_URL of [undefined, '', sentinel.href]) {
      await expect(fixture.serverEnv({ ...process.env, DATABASE_URL })).rejects.toThrow(
        'Expected the database created by this TEST fixture.',
      );
    }
  } finally {
    await fixture.dispose();
  }
}, 60_000);
