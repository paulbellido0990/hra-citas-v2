import { Writable } from 'node:stream';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { HRA_PERMISSIONS } from '../../src/modules/access-control/rbac-policy.js';
import { HRA_ROLE_PERMISSIONS } from '../../prisma/seeds/synthetic.seed.js';
import { parseEnv } from '../../src/config/env.js';
import { sanitizeAuditMetadata } from '../../src/modules/audit/audit.repository.js';
import { correlationMiddleware } from '../../src/shared/observability/correlation.js';
import { createHttpLogger, createLogger } from '../../src/shared/observability/logger.js';
import { createOperationRegistry } from '../../src/shared/observability/operation-registry.js';
import { buildAbusePoliciesFromEnv } from '../../src/shared/security/abuse-protection.js';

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

describe('SPEC-006 foundational RBAC, logger privacy and anti-abuse config (T004)', () => {
  it('registers the 5 new SPEC-006 permissions with least-privilege role separation', () => {
    const all = new Set(HRA_PERMISSIONS.map((p) => `${p.resource}:${p.action}`));
    for (const expected of [
      'notification_consent:read_own',
      'notification_consent:manage_own',
      'hospital_record:create_manual',
      'hospital_record:lookup',
      'hospital_record:correct',
    ]) {
      expect(all.has(expected)).toBe(true);
    }

    const paciente = new Set(HRA_ROLE_PERMISSIONS.PACIENTE.map((p) => `${p.resource}:${p.action}`));
    const admision = new Set(
      HRA_ROLE_PERMISSIONS.ADMISION_HRA.map((p) => `${p.resource}:${p.action}`),
    );
    const adminSeg = new Set(
      HRA_ROLE_PERMISSIONS.ADMIN_SEGURIDAD.map((p) => `${p.resource}:${p.action}`),
    );

    expect(paciente.has('notification_consent:read_own')).toBe(true);
    expect(paciente.has('notification_consent:manage_own')).toBe(true);
    expect(paciente.has('hospital_record:create_manual')).toBe(false);
    expect(paciente.has('hospital_record:lookup')).toBe(false);
    expect(paciente.has('hospital_record:correct')).toBe(false);

    expect(admision.has('hospital_record:create_manual')).toBe(true);
    expect(admision.has('hospital_record:lookup')).toBe(true);
    expect(admision.has('hospital_record:correct')).toBe(true);
    expect(admision.has('notification_consent:read_own')).toBe(false);
    expect(admision.has('notification_consent:manage_own')).toBe(false);

    expect(adminSeg.has('hospital_record:create_manual')).toBe(false);
    expect(adminSeg.has('hospital_record:lookup')).toBe(false);
    expect(adminSeg.has('hospital_record:correct')).toBe(false);
    expect(adminSeg.has('notification_consent:manage_own')).toBe(false);
  });

  it('redacts full names, exact value key and normalizes hospital-records req.path without over-redacting unrelated keys', async () => {
    const { stream, lines } = createMemoryLogStream();
    const logger = createLogger({ level: 'info', destination: stream });

    logger.info(
      {
        fullName: 'Persona Privada Uno',
        full_name: 'Persona Privada Dos',
        previousFullName: 'Nombre Anterior Privado',
        previous_full_name: 'Nombre Anterior Snake',
        newFullName: 'Nombre Nuevo Privado',
        new_full_name: 'Nombre Nuevo Snake',
        value: '90007777',
        safeValueCount: 'non-sensitive-metric-42',
      },
      'patient portal structured log check',
    );

    const app = express();
    app.use(correlationMiddleware);
    app.use((req, res, next) => httpLogger(req, res, next));
    app.get('/api/v1/admin/hospital-records/:id', (_req, res) => {
      res.status(400).json({ ok: false });
    });
    app.get('/api/v1/hospital-records/:id', (_req, res) => {
      res.status(400).json({ ok: false });
    });
    const registry = createOperationRegistry([{ router: app.router, prefix: '' }]);
    const httpLogger = createHttpLogger(logger, registry.resolve);

    await request(app).get('/api/v1/admin/hospital-records/90008888').expect(400);
    await request(app).get('/api/v1/hospital-records/SECRET-SEGMENT-123').expect(400);

    const output = lines.join('\n');
    for (const secret of [
      'Persona Privada Uno',
      'Persona Privada Dos',
      'Nombre Anterior Privado',
      'Nombre Anterior Snake',
      'Nombre Nuevo Privado',
      'Nombre Nuevo Snake',
      '90007777',
      '90008888',
      'SECRET-SEGMENT-123',
    ]) {
      expect(output).not.toContain(secret);
    }
    expect(output).toContain('non-sensitive-metric-42');
    expect(output).toContain('"API.V1.ADMIN.HOSPITAL-RECORDS.PARAM-ID"');
    expect(output).toContain('"API.V1.HOSPITAL-RECORDS.PARAM-ID"');
  });

  it('configures hospital_record_lookup policy reusing ABUSE_REGISTER_* and allows patient_portal audit metadata', () => {
    const env = parseEnv({
      ...process.env,
      DATABASE_URL: 'postgresql://hra:hra@127.0.0.1:5433/hra',
      NODE_ENV: 'test',
      CSRF_SECRET: 'synthetic-test-csrf-secret-32-chars-minimum',
      MFA_ENCRYPTION_KEY: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      ABUSE_REGISTER_THRESHOLD: '7',
      ABUSE_REGISTER_WINDOW_MINUTES: '11',
      ABUSE_REGISTER_BLOCK_MINUTES: '13',
    });
    const policies = buildAbusePoliciesFromEnv(env) as Record<
      string,
      {
        threshold: number;
        windowMinutes: number;
        blockMinutes: number;
        auditScope: string;
        targetResource: string;
      }
    >;
    expect(policies.hospital_record_lookup).toEqual({
      threshold: 7,
      windowMinutes: 11,
      blockMinutes: 13,
      auditScope: 'patient_portal',
      targetResource: 'hospital_record',
    });

    const sanitized = sanitizeAuditMetadata({
      scope: 'patient_portal',
      lookupKind: 'SYNTHETIC_DNI',
      consentGranted: true,
      sisStatusAfter: 'SIS_SIMULATED_ELIGIBLE',
      syntheticDni: '90000001',
      fullName: 'No debe guardarse',
    });
    expect(sanitized).toEqual({
      scope: 'patient_portal',
      lookupKind: 'SYNTHETIC_DNI',
      consentGranted: true,
      sisStatusAfter: 'SIS_SIMULATED_ELIGIBLE',
    });
  });
});
