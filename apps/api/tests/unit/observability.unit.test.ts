import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { AccountStatus, RoleCode } from '../../src/generated/prisma/client.js';
import { sanitizeAuditMetadata } from '../../src/modules/audit/audit.repository.js';
import { createErrorHandler } from '../../src/shared/http/errors.js';
import {
  CORRELATION_ID_HEADER,
  correlationMiddleware,
  getCorrelationId,
  isValidUuidV4,
  runWithCorrelationId,
} from '../../src/shared/observability/correlation.js';
import { createHttpLogger, createLogger } from '../../src/shared/observability/logger.js';
import { createOperationRegistry } from '../../src/shared/observability/operation-registry.js';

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

describe('Observability: Pino redaction, URL/error sanitization & correlation (T008)', () => {
  it('projects only safe HTTP fields even if an error arrives after headers', async () => {
    const { stream, lines } = createMemoryLogStream();
    const logger = createLogger({ level: 'info', destination: stream });
    const app = express();
    const id = randomUUID();
    app.use(correlationMiddleware);
    app.use((req, res, next) => httpLogger(req, res, next));
    app.get('/destination/:id', () => {
      throw new Error('PII_IN_RAW_ERROR');
    });
    app.get('/partial/:id', (_req, res, next) => {
      res.set('X-Private', 'PRIVATE_RESPONSE_HEADER');
      res.write('partial');
      setImmediate(() => next(new Error('PII_IN_PARTIAL_ERROR')));
    });
    app.use(createErrorHandler());
    const registry = createOperationRegistry([{ router: app.router, prefix: '' }]);
    const httpLogger = createHttpLogger(logger, registry.resolve);

    await request(app)
      .get('/destination/PRIVATE_DESTINATION?raw=PRIVATE_QUERY')
      .set(CORRELATION_ID_HEADER, id)
      .set('Authorization', 'Bearer PRIVATE_CREDENTIAL')
      .expect(500);
    await expect(
      request(app).get('/partial/PRIVATE_DESTINATION').set(CORRELATION_ID_HEADER, id),
    ).rejects.toThrow();
    await vi.waitFor(() => expect(lines).toHaveLength(2));

    const output = lines.join('\n');
    for (const value of [
      'PRIVATE_DESTINATION',
      'PRIVATE_QUERY',
      'PRIVATE_CREDENTIAL',
      'PRIVATE_RESPONSE_HEADER',
      'PII_IN_RAW_ERROR',
      'PII_IN_PARTIAL_ERROR',
    ]) {
      expect(output).not.toContain(value);
    }
    const events = lines.map((line) => JSON.parse(line));
    expect(events).toHaveLength(2);
    expect(events.map((event) => event.operation)).toEqual([
      'DESTINATION.PARAM-ID',
      'PARTIAL.PARAM-ID',
    ]);
    for (const event of events) {
      expect(event).toMatchObject({
        correlationId: id,
        method: 'GET',
        result: 'TECHNICAL_FAILURE',
        durationMs: expect.any(Number),
        status: expect.any(Number),
      });
      expect(Object.keys(event).sort()).toEqual(
        [
          'level',
          'time',
          'service',
          'correlationId',
          'operation',
          'method',
          'durationMs',
          'result',
          'status',
          'errorCode',
        ].sort(),
      );
    }
  });

  it('strips query parameters, bodies, and headers in HTTP logs and redacts deeply nested objects/arrays and errors', async () => {
    const { stream, lines } = createMemoryLogStream();
    const logger = createLogger({ level: 'info', destination: stream });

    const secretValues = [
      'SuperSecretPass!2026',
      'opaque-raw-token-xyz-999',
      'JBSWY3DPEHPK3PXPBASE32',
      'csrf-secret-header-val',
      'otpauth://totp/HRA:user@synthetic.hra.local?secret=JBSWY3DPEHPK3PXP',
      'Bearer secret-bearer-val',
      'hra_sid=raw-cookie-val',
      '90000001',
      'query-secret-token-abc',
      'body-secret-pass-def',
      '$argon2id$v=19$m=19456,t=2,p=1$salt$hashval',
    ];

    runWithCorrelationId(randomUUID(), () => {
      // Deeply nested objects + arrays containing rawToken, secretBase32, password, cookie, body, query
      logger.info(
        {
          deep: {
            level2: {
              level3: {
                items: [
                  {
                    rawToken: secretValues[1],
                    secretBase32: secretValues[2],
                    password: secretValues[0],
                    nestedBody: { body: { secret: secretValues[9] } },
                  },
                ],
                syntheticDni: secretValues[7],
              },
            },
          },
          body: { password: secretValues[9] },
          query: { token: secretValues[8] },
          headers: {
            authorization: secretValues[5],
            cookie: secretValues[6],
            'x-csrf-token': secretValues[3],
          },
          safeField: 'allowed-value',
        },
        `Verify URL /api/v1/auth/verify?token=${secretValues[8]} with password=${secretValues[0]}`,
      );

      // Error carrying secrets and query string in message
      logger.error(
        {
          err: new Error(
            `Failed with ${secretValues[4]} and ${secretValues[10]} at https://hra.local/reset?token=${secretValues[8]}`,
          ),
        },
        `Auth failure token=${secretValues[1]} secretBase32=${secretValues[2]}`,
      );
    });

    const app = express();
    app.use(express.json());
    app.use(correlationMiddleware);
    app.use((req, res, next) => httpLogger(req, res, next));
    app.post('/auth/test', (_req, res) => {
      res.setHeader('Set-Cookie', 'hra_sid=raw-cookie-val; HttpOnly');
      res.status(200).json({ ok: true });
    });
    const registry = createOperationRegistry([{ router: app.router, prefix: '' }]);
    const httpLogger = createHttpLogger(logger, registry.resolve);

    const res = await request(app)
      .post(`/auth/test?token=${secretValues[8]}&dni=${secretValues[7]}`)
      .set('Cookie', 'hra_sid=raw-cookie-val')
      .set('Authorization', 'Bearer secret-bearer-val')
      .set('X-CSRF-Token', 'csrf-secret-header-val')
      .send({ password: secretValues[9], rawToken: secretValues[1] });

    expect(res.status).toBe(200);
    expect(isValidUuidV4(res.headers['x-correlation-id'])).toBe(true);

    const joinedLogs = lines.join('\n');
    expect(joinedLogs).toContain('[REDACTED]');
    expect(joinedLogs).toContain('allowed-value');
    expect(joinedLogs).toContain('"AUTH.TEST"');
    for (const secret of secretValues) {
      expect(joinedLogs).not.toContain(secret);
    }
  });

  it('isolates UUIDv4 correlation IDs across concurrent async flows and HTTP requests', async () => {
    const app = express();
    app.use(correlationMiddleware);
    app.get('/delayed', async (req, res) => {
      const delayMs = Number(req.query.delay ?? 5);
      const before = getCorrelationId();
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      const after = getCorrelationId();
      res.status(200).json({ before, after });
    });

    const expectedIds = Array.from({ length: 8 }, () => randomUUID());
    const responses = await Promise.all(
      expectedIds.map((id, index) =>
        request(app)
          .get(`/delayed?delay=${(8 - index) * 5}`)
          .set(CORRELATION_ID_HEADER, id),
      ),
    );

    responses.forEach((res, index) => {
      const expected = expectedIds[index];
      expect(res.status).toBe(200);
      expect(res.headers['x-correlation-id']).toBe(expected);
      expect(res.body).toEqual({ before: expected, after: expected });
    });

    const invalidRes = await request(app)
      .get('/delayed?delay=1')
      .set(CORRELATION_ID_HEADER, 'not-a-valid-uuid');
    expect(invalidRes.status).toBe(200);
    expect(isValidUuidV4(invalidRes.headers['x-correlation-id'])).toBe(true);
    expect(invalidRes.headers['x-correlation-id']).not.toBe('not-a-valid-uuid');
  });

  it('enforces explicit metadata allowlist excluding free text, PII, tokens, and arbitrary nested fields', () => {
    const sanitized = sanitizeAuditMetadata({
      channel: 'synthetic_email',
      scope: 'login',
      attempt: 5,
      threshold: 5,
      roleCodes: [RoleCode.PACIENTE],
      statusFrom: AccountStatus.PENDING_VERIFICATION,
      statusTo: AccountStatus.ACTIVE,
      // Must ALL be excluded because they are outside the explicit allowlist:
      freeTextNote: 'Paciente Juan Pérez con diagnóstico reservado',
      email: 'paciente@synthetic.hra.local',
      fullName: 'Persona Sintética',
      syntheticDni: '90000001',
      password: 'MustBeStripped!123',
      rawToken: 'opaque-token-123',
      secretBase32: 'JBSWY3DPEHPK3PXP',
      arbitraryNested: { custom: 'free-text-leak' },
    });

    expect(sanitized).toEqual({
      channel: 'synthetic_email',
      scope: 'login',
      attempt: 5,
      threshold: 5,
      roleCodes: [RoleCode.PACIENTE],
      statusFrom: AccountStatus.PENDING_VERIFICATION,
      statusTo: AccountStatus.ACTIVE,
    });

    // Invalid types or non-allowlisted enum values on allowed keys must be rejected
    expect(() => sanitizeAuditMetadata({ channel: 'free-text-channel' })).toThrow();
    expect(() => sanitizeAuditMetadata({ attempt: -1 })).toThrow();
    expect(() => sanitizeAuditMetadata({ scope: 'referring_hospital' })).toThrow();
  });
});
