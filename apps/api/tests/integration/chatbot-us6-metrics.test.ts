import { chatbotContract } from '../support/chatbot-contract.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  LAB_ORIGIN,
  startSpec012AiLab,
  type LabSession,
  type Spec012AiLab,
} from '../support/spec012-ai-lab.js';

describe('T038 — US6 anonymized metrics (requireMfa + diagnostics_read, <=31d, limit<=100, usageEstimated, 0 PII)', () => {
  let lab: Spec012AiLab;
  let admin: LabSession;
  let patient: LabSession;

  beforeAll(async () => {
    lab = await startSpec012AiLab({ initialBootAgoSeconds: 70 });
    admin = await lab.createAdminDiagnosticsSession('admin_us6');
    patient = await lab.createPatientSession('pac_us6');

    // Generate 1 real turn so metrics table has an aggregated row
    await fetch(`${lab.api1Url}/api/v1/chatbot/turns`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: LAB_ORIGIN,
        cookie: patient.cookieHeader,
        'x-csrf-token': patient.csrfToken,
      },
      body: JSON.stringify({ message: 'Ver especialidades disponibles', locale: 'es' }),
    });
  }, 60_000);

  afterAll(async () => {
    if (lab) await lab.cleanup();
  }, 30_000);

  it('denies non-admin patient with 403 and enforces 422 REPORT_LIMIT_EXCEEDED for > 31 days', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const denied = await fetch(
      `${lab.api1Url}/api/v1/admin/chatbot/metrics?fromDate=${today}&toDate=${today}`,
      { headers: { cookie: patient.cookieHeader, origin: LAB_ORIGIN } },
    );
    // requireMfa + requirePermission(diagnostics_read) rejects non-MFA/non-admin session fail-closed
    expect([401, 403]).toContain(denied.status);

    const tooWide = await fetch(
      `${lab.api1Url}/api/v1/admin/chatbot/metrics?fromDate=2026-01-01&toDate=2026-03-15`,
      { headers: { cookie: admin.cookieHeader, origin: LAB_ORIGIN } },
    );
    expect(tooWide.status).toBe(422);
    const wideBody = (await tooWide.json()) as { code: string };
    expect(wideBody.code).toBe('REPORT_LIMIT_EXCEEDED');
  });

  it('returns anonymized aggregated intent metrics with usageEstimated flag and zero PII for MFA + diagnostics_read admin', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const res = await fetch(
      `${lab.api1Url}/api/v1/admin/chatbot/metrics?fromDate=${today}&toDate=${today}&limit=50`,
      { headers: { cookie: admin.cookieHeader, origin: LAB_ORIGIN } },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as {
      fromDate: string;
      toDate: string;
      items: Array<{
        intentCode: string;
        operationalMode: string;
        outcomeCode: string;
        usageEstimated: boolean;
        requestCount: number;
      }>;
    };
    expect(chatbotContract('ChatbotMetricsResponse')(body)).toBe(true);
    expect(body.items.length).toBeGreaterThanOrEqual(1);
    expect(typeof body.items[0]!.usageEstimated).toBe('boolean');
    expect(JSON.stringify(body)).not.toContain(patient.email);
  });
});
