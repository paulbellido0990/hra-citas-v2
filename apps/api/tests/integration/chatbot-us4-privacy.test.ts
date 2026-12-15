import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ChatbotPurgeService } from '../../src/modules/chatbot/chatbot-purge.service.js';
import { createLogger, sanitizeLogValue } from '../../src/shared/observability/logger.js';
import {
  LAB_ORIGIN,
  startSpec012AiLab,
  type LabSession,
  type Spec012AiLab,
} from '../support/spec012-ai-lab.js';

describe('T032/T034 — US4 positive privacy, Pino redaction, no-store, zero message history & purge', () => {
  let lab: Spec012AiLab;
  let patient: LabSession;
  const logs: string[] = [];

  beforeAll(async () => {
    lab = await startSpec012AiLab({
      initialBootAgoSeconds: 70,
      logger: createLogger({
        level: 'info',
        destination: {
          write: (line: string) => {
            logs.push(line);
          },
        },
      }),
    });
    patient = await lab.createPatientSession('pac_us4');
  }, 60_000);

  afterAll(async () => {
    if (lab) await lab.cleanup();
  }, 30_000);

  it('R1 the actual server reconciliation lifecycle purges expired handles and draft parameters without a manual purge call', async () => {
    const session = await lab.db.prisma.session.findFirstOrThrow({
      where: { accountId: patient.accountId },
    });
    const draftId = randomUUID();
    const handle = `slot_${randomUUID().replace(/-/g, '').slice(0, 8)}`;
    await lab.db.prisma.$executeRaw`INSERT INTO chatbot_opaque_handles
      (handle_token,actor_account_id,session_id,session_epoch,resource_type,resource_id,created_at,expires_at)
      VALUES(${handle},${patient.accountId}::uuid,${session.id}::uuid,1,'SLOT',${randomUUID()}::uuid,clock_timestamp()-INTERVAL '6 minutes',clock_timestamp()-INTERVAL '2 minutes')`;
    await lab.db.prisma.$executeRaw`INSERT INTO chatbot_action_drafts
      (id,actor_account_id,session_id,session_epoch,operation_type,params_json,params_sha256,summary_sha256,created_at,expires_at)
      VALUES(${draftId}::uuid,${patient.accountId}::uuid,${session.id}::uuid,1,'CONFIRM_APPOINTMENT','{"syntheticTransient":true}'::jsonb,${'a'.repeat(64)},${'b'.repeat(64)},clock_timestamp()-INTERVAL '6 minutes',clock_timestamp()-INTERVAL '2 minutes')`;
    expect(
      (await lab.db.prisma.chatbotActionDraft.findUniqueOrThrow({ where: { id: draftId } }))
        .paramsJson,
    ).not.toBeNull();
    const deadline = performance.now() + 35000;
    while (performance.now() < deadline) {
      const draft = await lab.db.prisma.chatbotActionDraft.findUniqueOrThrow({
        where: { id: draftId },
      });
      if (draft.status === 'EXPIRED') break;
      await delay(250);
    }
    expect(await lab.db.prisma.chatbotOpaqueHandle.count({ where: { handleToken: handle } })).toBe(
      0,
    );
    const expired = await lab.db.prisma.chatbotActionDraft.findUniqueOrThrow({
      where: { id: draftId },
    });
    expect(expired.status).toBe('EXPIRED');
    expect(expired.paramsJson).toBeNull();
    expect(expired.paramsSha256).toBe('a'.repeat(64));
  }, 45000);

  it('R1 captures actual Express-to-FastAPI payloads and actual Pino output without arbitrary text, PII or cookies', async () => {
    const request = await fetch(`${lab.api1Url}/api/v1/chatbot/turns`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: LAB_ORIGIN,
        cookie: patient.cookieHeader,
        'x-csrf-token': patient.csrfToken,
      },
      body: JSON.stringify({ message: 'Ver requisitos de citas' }),
    });
    expect(request.status).toBe(200);
    const inspection = await fetch(`${lab.fastApiUrl}/__harness/control`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    const state = (await inspection.json()) as {
      fault_state: { request_captures: Array<{ body: string; header_names: string[] }> };
    };
    expect(state.fault_state.request_captures).toHaveLength(1);
    const capture = state.fault_state.request_captures[0]!;
    const outbound = JSON.parse(capture.body);
    expect(Object.keys(outbound).sort()).toEqual([
      'allowedOpaqueHandles',
      'allowedTools',
      'locale',
      'reconstructedQuery',
    ]);
    expect(JSON.stringify(outbound.reconstructedQuery).length).toBeLessThanOrEqual(6000);
    expect(capture.header_names).not.toContain('cookie');
    expect(capture.header_names).not.toContain('authorization');
    expect(capture.body).not.toContain('Ver requisitos de citas');
    for (const value of [
      patient.email,
      patient.accountId,
      patient.cookieHeader,
      patient.csrfToken,
    ]) {
      expect(capture.body).not.toContain(value);
      expect(logs.join('')).not.toContain(value);
    }
    expect(logs.length).toBeGreaterThan(0);
  });

  it('redacts GEMINI_API_KEY, AI_ASSISTANT_INTERNAL_SECRET, hra_sid, userMessage, and DNI in Pino logs', () => {
    const sanitized = sanitizeLogValue({
      GEMINI_API_KEY: 'AIzaSyFakeSyntheticSecret123456',
      AI_ASSISTANT_INTERNAL_SECRET: '7a6b5c4d3e2f1098a7b6c5d4e3f21098',
      'x-hra-internal-response-signature': 'deadbeef'.repeat(8),
      userMessage: 'Mi DNI es 90123456',
      cookie: 'hra_sid=secret-session-cookie',
      reconstructedQuery: { administrativeTopic: 'FAQ' },
      safeField: 'allowed-value',
    }) as Record<string, unknown>;

    expect(sanitized.GEMINI_API_KEY).toBe('[REDACTED]');
    expect(sanitized.AI_ASSISTANT_INTERNAL_SECRET).toBe('[REDACTED]');
    expect(sanitized['x-hra-internal-response-signature']).toBe('[REDACTED]');
    expect(sanitized.userMessage).toBe('[REDACTED]');
    expect(sanitized.cookie).toBe('[REDACTED]');
    expect(sanitized.reconstructedQuery).toBe('[REDACTED]');
    expect(sanitized.safeField).toBe('allowed-value');
  });

  it('rejects unstructured PII locally with no-store and purges old dispatch logs cleanly', async () => {
    const res = await fetch(`${lab.api1Url}/api/v1/chatbot/turns`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: LAB_ORIGIN,
        cookie: patient.cookieHeader,
        'x-csrf-token': patient.csrfToken,
      },
      body: JSON.stringify({
        message: 'Quiero cita para DNI 90887766 correo prueba@synthetic.hra.local',
        locale: 'es',
      }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as { intentCode: string; outcomeCode: string };
    expect(body.intentCode).toBe('PRIVACY_REFORMULATION');
    expect(body.outcomeCode).toBe('REFUSED_PRIVACY');

    // Insert an old >24h dispatch log row and verify ChatbotPurgeService removes it
    const oldId = randomUUID();
    await lab.db.prisma.$executeRaw`
      INSERT INTO chatbot_quota_dispatch_log (id, dispatched_at, reserved_tokens, dispatch_status)
      VALUES (${oldId}::uuid, now() - INTERVAL '25 hours', 512, 'NOT_DISPATCHED'::"ChatbotDispatchStatus")
    `;
    const purge = new ChatbotPurgeService(lab.db.prisma);
    const result = await purge.purgeExpiredOperationalData();
    expect(result.oldDispatchLogsDeleted).toBeGreaterThanOrEqual(1);
  });
});
