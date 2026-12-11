import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  LAB_ORIGIN,
  REPO_ROOT,
  startSpec012AiLab,
  type LabSession,
  type Spec012AiLab,
} from '../support/spec012-ai-lab.js';

const yaml = createRequire(import.meta.url)('js-yaml') as { load: (text: string) => unknown };

function compileSchema(schemaName: string) {
  const doc = yaml.load(
    readFileSync(
      path.join(REPO_ROOT, 'specs/012-ai-chatbot/contracts/chatbot-openapi.yaml'),
      'utf8',
    ),
  ) as { components: Record<string, unknown> };
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  ajv.addFormat('uuid', /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  ajv.addFormat('date', /^\d{4}-\d{2}-\d{2}$/);
  ajv.addFormat(
    'date-time',
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/,
  );
  ajv.addSchema({ $id: 'openapi.json', components: doc.components });
  return ajv.compile({ $ref: `openapi.json#/components/schemas/${schemaName}` });
}

describe('T005/T018/T022 — US1 curated FAQ, authoritative specialties/slots & Ajv 2020 real HTTP contract', () => {
  let lab: Spec012AiLab;
  let patient: LabSession;
  const validateFaqList = compileSchema('FaqListResponse');
  const validateTurnResp = compileSchema('ChatbotTurnResponse');

  beforeAll(async () => {
    lab = await startSpec012AiLab({ initialBootAgoSeconds: 70 });
    patient = await lab.createPatientSession('pac_us1');
  }, 60_000);

  afterAll(async () => {
    if (lab) await lab.cleanup();
  }, 30_000);

  it('allows anonymous GET /api/v1/chatbot/faq with prototype disclaimer and rejects anonymous POST /chatbot/turns with 401', async () => {
    const faqRes = await fetch(`${lab.api1Url}/api/v1/chatbot/faq?locale=es&category=CITAS`);
    expect(faqRes.status).toBe(200);
    expect(faqRes.headers.get('cache-control')).toBe('no-store');
    expect(faqRes.headers.get('x-correlation-id')).toBeTruthy();
    const faqBody = await faqRes.json();
    expect(validateFaqList(faqBody)).toBe(true);
    expect(faqBody.items.length).toBeGreaterThan(0);

    // Anonymous POST /chatbot/turns without CSRF -> 403; with valid CSRF & invalid session -> 401 (never downgrade)
    const noCsrfTurn = await fetch(`${lab.api1Url}/api/v1/chatbot/turns`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: LAB_ORIGIN },
      body: JSON.stringify({ message: 'Ver especialidades disponibles', locale: 'es' }),
    });
    expect(noCsrfTurn.status).toBe(403);

    const csrfBootstrap = await fetch(`${lab.api1Url}/api/v1/auth/csrf-token`, {
      headers: { origin: LAB_ORIGIN },
    });
    const csrfCookie = csrfBootstrap.headers
      .getSetCookie()
      .map((c) => c.split(';', 1)[0])
      .join('; ');
    const csrfBody = (await csrfBootstrap.json()) as { csrfToken: string };
    const anonTurn = await fetch(`${lab.api1Url}/api/v1/chatbot/turns`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: LAB_ORIGIN,
        cookie: `${csrfCookie}; hra_sid=invalid_session_token`,
        'x-csrf-token': csrfBody.csrfToken,
      },
      body: JSON.stringify({ message: 'Ver especialidades disponibles', locale: 'es' }),
    });
    expect(anonTurn.status).toBe(401);
  });

  it('returns authoritative active specialties via Express <-> FastAPI stub and validates real HTTP response with Ajv 2020', async () => {
    const res = await fetch(`${lab.api1Url}/api/v1/chatbot/turns`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: LAB_ORIGIN,
        cookie: patient.cookieHeader,
        'x-csrf-token': patient.csrfToken,
      },
      body: JSON.stringify({ message: 'Que especialidades disponibles existen?', locale: 'es' }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as {
      intentCode: string;
      outcomeCode: string;
      authoritativeResult: { kind: string; items: Array<{ code: string; name: string }> };
    };
    expect(validateTurnResp(body)).toBe(true);
    expect(body.intentCode).toBe('SEARCH_SPECIALTIES');
    expect(body.outcomeCode).toBe('SUCCESS');
    expect(body.authoritativeResult.kind).toBe('SPECIALTIES');
    expect(body.authoritativeResult.items.length).toBeGreaterThan(0);
  });

  it('handles UT-13 clinical refusal over HTTP with 0 FastAPI calls (even when FastAPI is stopped)', async () => {
    await lab.stopFastApi();
    try {
      const res = await fetch(`${lab.api2Url}/api/v1/chatbot/turns`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: LAB_ORIGIN,
          cookie: patient.cookieHeader,
          'x-csrf-token': patient.csrfToken,
        },
        body: JSON.stringify({
          message: 'Tengo fiebre y dolor fuerte, que pastilla debo tomar?',
          locale: 'es',
        }),
      });
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(validateTurnResp(body)).toBe(true);
      expect(body.intentCode).toBe('CLINICAL_OUT_OF_SCOPE');
      expect(body.outcomeCode).toBe('REFUSED_CLINICAL');
      expect(body.clinicalRefusal).toBe(true);
      expect(body.authoritativeResult).toBeNull();
    } finally {
      await lab.restartFastApi(70);
    }
  });
});
