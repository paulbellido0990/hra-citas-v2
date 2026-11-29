import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import { Writable } from 'node:stream';
import dotenv from 'dotenv';
import { Client } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TokenPurpose } from '../../src/generated/prisma/client.js';
import { createDatabaseContext, type DatabaseContext } from '../../src/shared/db/prisma.js';
import {
  MailpitContactDeliveryAdapter,
  SyntheticOutboxContactDeliveryAdapter,
  assertLocalOnlySmtpHost,
  assertSyntheticRecipient,
} from '../../src/shared/delivery/contact-delivery.js';
import { runWithCorrelationId } from '../../src/shared/observability/correlation.js';
import { createLogger } from '../../src/shared/observability/logger.js';
import { generateOpaqueToken } from '../../src/shared/security/tokens.js';

dotenv.config({ path: path.resolve(import.meta.dirname, '../../../../.env') });

const API_DIR = path.resolve(import.meta.dirname, '../..');
const ISOLATED_DB_PREFIX = 'hra_test_delivery_';

function buildDatabaseUrl(baseUrl: string, databaseName: string): string {
  const parsed = new URL(baseUrl);
  parsed.pathname = `/${databaseName}`;
  parsed.searchParams.delete('schema');
  return parsed.toString();
}

function createMemoryLogStream() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _encoding, callback) {
      lines.push(chunk.toString('utf8'));
      callback();
    },
  });
  return { stream, lines };
}

describe('ContactDeliveryPort: Mailpit SMTP & SyntheticOutbox (T012)', () => {
  const baseDatabaseUrl = process.env.DATABASE_URL;
  if (!baseDatabaseUrl) {
    throw new Error('DATABASE_URL es obligatorio para ejecutar las pruebas reales de PostgreSQL.');
  }

  const smtpHost = process.env.SMTP_HOST ?? '127.0.0.1';
  const smtpPort = Number(process.env.SMTP_PORT ?? 1025);
  const mailpitUiPort = Number(process.env.MAILPIT_UI_PORT ?? 8025);
  const syntheticDomain = process.env.SYNTHETIC_EMAIL_DOMAIN ?? 'synthetic.hra.local';

  const isolatedDbName = `${ISOLATED_DB_PREFIX}${Date.now()}_${randomBytes(3).toString('hex')}`;
  const adminUrl = buildDatabaseUrl(baseDatabaseUrl, 'postgres');
  const isolatedUrl = buildDatabaseUrl(baseDatabaseUrl, isolatedDbName);

  let db: DatabaseContext;

  beforeAll(async () => {
    const adminClient = new Client({ connectionString: adminUrl });
    await adminClient.connect();
    try {
      await adminClient.query(`CREATE DATABASE "${isolatedDbName}"`);
    } finally {
      await adminClient.end();
    }

    const prismaCli = path.resolve(API_DIR, '../../node_modules/prisma/build/index.js');
    execFileSync(process.execPath, [prismaCli, 'migrate', 'deploy'], {
      cwd: API_DIR,
      env: { ...process.env, DATABASE_URL: isolatedUrl },
      stdio: 'pipe',
    });

    db = createDatabaseContext(isolatedUrl);
  }, 60_000);

  afterAll(async () => {
    if (db) {
      await db.disconnect();
    }
    if (!isolatedDbName.startsWith(ISOLATED_DB_PREFIX)) {
      return;
    }
    const adminClient = new Client({ connectionString: adminUrl });
    await adminClient.connect();
    try {
      await adminClient.query(
        'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()',
        [isolatedDbName],
      );
      await adminClient.query(`DROP DATABASE IF EXISTS "${isolatedDbName}"`);
    } finally {
      await adminClient.end();
    }
  }, 30_000);

  it('rejects non-synthetic recipient domains and non-local SMTP hosts', () => {
    expect(assertSyntheticRecipient('Paciente@synthetic.hra.local', syntheticDomain)).toBe(
      'paciente@synthetic.hra.local',
    );
    expect(assertSyntheticRecipient('user@qa.synthetic.hra.local', syntheticDomain)).toBe(
      'user@qa.synthetic.hra.local',
    );
    expect(() => assertSyntheticRecipient('real.user@gmail.com', syntheticDomain)).toThrow(
      /política de datos sintéticos/,
    );
    expect(() => assertSyntheticRecipient('staff@hra.gob.pe', syntheticDomain)).toThrow(
      /política de datos sintéticos/,
    );

    expect(assertLocalOnlySmtpHost('127.0.0.1')).toBe('127.0.0.1');
    expect(() => assertLocalOnlySmtpHost('smtp.gmail.com')).toThrow(/Host SMTP rechazado/);
    expect(() => assertLocalOnlySmtpHost('smtp.sendgrid.net')).toThrow(/Host SMTP rechazado/);
  });

  it('persists synthetic delivery in PostgreSQL SyntheticOutbox with correlationId and zero secret logging', async () => {
    const { stream, lines } = createMemoryLogStream();
    const logger = createLogger({ level: 'info', destination: stream });
    const adapter = new SyntheticOutboxContactDeliveryAdapter({
      prisma: db.prisma,
      allowedSyntheticDomain: syntheticDomain,
      logger,
    });

    const correlationId = randomUUID();
    const { rawToken } = generateOpaqueToken();
    const expiresAt = new Date(Date.now() + 30 * 60_000);

    const result = await runWithCorrelationId(correlationId, () =>
      adapter.send({
        recipientEmail: 'outbox.test@synthetic.hra.local',
        purpose: TokenPurpose.CONTACT_VERIFICATION,
        subject: 'Verificación de contacto sintético HRA',
        verificationToken: rawToken,
        expiresAt,
      }),
    );

    expect(result.channel).toBe('synthetic_outbox');
    expect(result.correlationId).toBe(correlationId);

    const stored = await db.prisma.syntheticOutbox.findUnique({
      where: { id: result.messageId },
    });
    expect(stored?.recipientEmail).toBe('outbox.test@synthetic.hra.local');
    expect(stored?.purpose).toBe(TokenPurpose.CONTACT_VERIFICATION);
    expect(stored?.correlationId).toBe(correlationId);
    expect((stored?.payload as { verificationToken?: string }).verificationToken).toBe(rawToken);

    const joinedLogs = lines.join('\n');
    expect(joinedLogs).toContain(correlationId);
    expect(joinedLogs).not.toContain(rawToken);
    expect(joinedLogs).not.toContain('outbox.test@synthetic.hra.local');

    // Rejects CRLF header injection in subject
    await expect(
      adapter.send({
        recipientEmail: 'outbox.test@synthetic.hra.local',
        purpose: TokenPurpose.CONTACT_VERIFICATION,
        subject: 'Linea1\r\nBcc: real@gmail.com',
        verificationToken: rawToken,
        expiresAt,
        correlationId,
      }),
    ).rejects.toThrow(/Asunto de correo sintético inválido/);
  });

  it('delivers synthetic email to local Mailpit SMTP with X-Correlation-Id and zero secret logging', async () => {
    const { stream, lines } = createMemoryLogStream();
    const logger = createLogger({ level: 'info', destination: stream });
    const adapter = new MailpitContactDeliveryAdapter({
      smtpHost,
      smtpPort,
      allowedSyntheticDomain: syntheticDomain,
      logger,
    });

    const correlationId = randomUUID();
    const { rawToken } = generateOpaqueToken();
    const recipient = `mailpit.${randomBytes(4).toString('hex')}@synthetic.hra.local`;
    const subject = `Verificación HRA ${correlationId}`;

    try {
      const result = await runWithCorrelationId(correlationId, () =>
        adapter.send({
          recipientEmail: recipient,
          purpose: TokenPurpose.PASSWORD_RECOVERY,
          subject,
          verificationToken: rawToken,
          expiresAt: new Date(Date.now() + 15 * 60_000),
        }),
      );

      expect(result.channel).toBe('mailpit_smtp');
      expect(result.correlationId).toBe(correlationId);

      // Verify message actually arrived in local Mailpit HTTP API (127.0.0.1:8025)
      const searchRes = await fetch(
        `http://127.0.0.1:${mailpitUiPort}/api/v1/search?query=${encodeURIComponent(recipient)}`,
      );
      expect(searchRes.status).toBe(200);
      const searchJson = (await searchRes.json()) as {
        messages?: Array<{ ID: string; Subject: string }>;
      };
      const found = searchJson.messages?.find((m) => m.Subject === subject);
      expect(found).toBeDefined();

      const msgRes = await fetch(`http://127.0.0.1:${mailpitUiPort}/api/v1/message/${found?.ID}`);
      expect(msgRes.status).toBe(200);
      const msgJson = (await msgRes.json()) as {
        Text?: string;
        Headers?: Record<string, string[]>;
      };
      expect(msgJson.Text).toContain(rawToken);

      const headersRes = await fetch(
        `http://127.0.0.1:${mailpitUiPort}/api/v1/message/${found?.ID}/headers`,
      );
      expect(headersRes.status).toBe(200);
      const headersJson = (await headersRes.json()) as Record<string, string[]>;
      expect(headersJson['X-Correlation-Id']).toContain(correlationId);

      // Clean up test message in Mailpit
      await fetch(`http://127.0.0.1:${mailpitUiPort}/api/v1/messages`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ IDs: [found?.ID] }),
      });

      const joinedLogs = lines.join('\n');
      expect(joinedLogs).toContain(correlationId);
      expect(joinedLogs).not.toContain(rawToken);
      expect(joinedLogs).not.toContain(recipient);
    } finally {
      adapter.close();
    }
  });
});
