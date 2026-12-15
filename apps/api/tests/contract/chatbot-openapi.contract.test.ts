import { createHmac, createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import {
  AiAdapterClient,
  INTERNAL_RESPONSE_VERSION,
} from '../../src/modules/chatbot/ai-adapter.client.js';

const yaml = createRequire(import.meta.url)('js-yaml') as { load: (text: string) => unknown };
const REPO_ROOT = path.resolve(import.meta.dirname, '../../../..');
const OPENAPI_PATH = path.join(REPO_ROOT, 'specs/012-ai-chatbot/contracts/chatbot-openapi.yaml');

it.each([
  ['INTERNAL_CLOCK_ANOMALY', false, 'DISPATCH_UNCERTAIN'],
  ['INTERNAL_STARTUP_QUARANTINE', false, 'DISPATCH_UNCERTAIN'],
  ['INTERNAL_CLOCK_ANOMALY', true, 'DISPATCH_UNCERTAIN'],
  ['PROVIDER_UNAVAILABLE', false, 'DISPATCH_UNCERTAIN'],
  ['INTERNAL_DEADLINE_INVALID', false, 'DISPATCH_UNCERTAIN'],
  ['INTERNAL_VALIDATION_ERROR', false, 'DISPATCH_UNCERTAIN'],
  ['INTERNAL_REPLAY_DETECTED', false, 'DISPATCH_UNCERTAIN'],
])(
  'EST-012-01: %s cannot prove termination of prior admission (tampered=%s)',
  async (code, tampered, expected) => {
    const secret = 'a1b2c3d4'.repeat(8);
    let calls = 0;
    const client = new AiAdapterClient({
      baseUrl: 'http://127.0.0.1:8012',
      internalSecret: secret,
      maxHttpTimeoutMs: 10000,
      fetchImpl: async (url, init) => {
        if (String(url).endsWith('/internal/v1/health')) return new Response('{}');
        calls++;
        const h = init!.headers as Record<string, string>;
        const raw = JSON.stringify({
          code,
          message: 'Controlled pre-dispatch rejection',
          dispatchStatus: 'NOT_DISPATCHED',
        });
        const sig = createHmac('sha256', secret)
          .update(
            [
              INTERNAL_RESPONSE_VERSION,
              '503',
              h['x-correlation-id'],
              h['x-hra-internal-nonce'],
              'NOT_DISPATCHED',
              createHash('sha256').update(raw).digest('hex'),
              createHash('sha256')
                .update(tampered ? 'different request' : (init!.body as Buffer))
                .digest('hex'),
            ].join('\n'),
          )
          .digest('hex');
        return new Response(raw, {
          status: 503,
          headers: { 'x-hra-internal-response-signature': sig },
        });
      },
    });
    const result = await client.invokeTurn({
      payload: {
        locale: 'es',
        reconstructedQuery: {
          administrativeTopic: 'FAQ',
          normalizedTerms: ['citas'],
          validatedParams: {},
        },
        allowedTools: ['get_help_article'],
        allowedOpaqueHandles: [],
      },
      correlationId: 'demo-01-signed-rejection',
      remainingTurnBudgetMs: 12000,
    });
    expect(result.ok).toBe(false);
    expect(result.dispatchStatus).toBe(expected);
    expect(calls).toBe(1);
  },
);

it.each([
  'negative-usage',
  'inconsistent-total',
  'unknown-tool',
  'extra-argument',
  'intent-tool-mismatch',
  'request-tool-mismatch',
  'truncation',
  'extra-field',
  'oversized',
  'malformed-json',
])('R1 authenticated internal response fails closed at runtime: %s', async (fault) => {
  const secret = 'r1-synthetic-response-secret-at-least-32-characters';
  const body = {
    dispatchStatus: 'NOT_DISPATCHED',
    operationalMode: 'stub',
    modelId: 'stub-deterministic-v1',
    intentCode: 'FAQ_HELP',
    proposedToolCall: { name: 'get_help_article', arguments: { terms: ['citas'] } },
    assistantText: 'Synthetic non-authoritative model text',
    finishReason: 'STOP',
    usage: {
      promptTokens: 0,
      outputTokens: 0,
      thoughtsTokens: 0,
      totalTokens: 0,
      usageEstimated: false,
    },
  };
  if (fault === 'negative-usage') body.usage.promptTokens = -1;
  if (fault === 'inconsistent-total') {
    body.usage.promptTokens = 2;
    body.usage.totalTokens = 1;
  }
  if (fault === 'unknown-tool') body.proposedToolCall.name = 'confirm_appointment';
  if (fault === 'extra-argument')
    Object.assign(body.proposedToolCall.arguments, { patientId: 'forbidden' });
  if (fault === 'intent-tool-mismatch') body.intentCode = 'MY_REFERRALS';
  if (fault === 'request-tool-mismatch') {
    body.intentCode = 'SEARCH_SPECIALTIES';
    body.proposedToolCall = { name: 'search_specialties', arguments: {} as { terms: string[] } };
  }
  if (fault === 'truncation') body.finishReason = 'MAX_TOKENS';
  if (fault === 'extra-field') Object.assign(body, { rawPatient: 'forbidden' });
  if (fault === 'oversized') body.assistantText = 'x'.repeat(17000);
  const raw = fault === 'malformed-json' ? '{broken' : JSON.stringify(body);
  let attempts = 0;
  const fetchImpl: typeof fetch = async (url, init) => {
    if (String(url).endsWith('/internal/v1/health')) return new Response('{}');
    attempts++;
    const headers = init!.headers as Record<string, string>;
    const signature = createHmac('sha256', secret)
      .update(
        [
          INTERNAL_RESPONSE_VERSION,
          '200',
          headers['x-correlation-id'],
          headers['x-hra-internal-nonce'],
          'NOT_DISPATCHED',
          createHash('sha256').update(raw).digest('hex'),
          createHash('sha256')
            .update(init!.body as Buffer)
            .digest('hex'),
        ].join('\n'),
      )
      .digest('hex');
    return new Response(raw, { headers: { 'x-hra-internal-response-signature': signature } });
  };
  const client = new AiAdapterClient({
    baseUrl: 'http://127.0.0.1:8012',
    internalSecret: secret,
    maxHttpTimeoutMs: 10000,
    fetchImpl,
  });
  const result = await client.invokeTurn({
    payload: {
      locale: 'es',
      reconstructedQuery: {
        administrativeTopic: 'FAQ',
        normalizedTerms: ['citas'],
        validatedParams: {},
      },
      allowedOpaqueHandles: [],
      allowedTools: ['get_help_article'],
    },
    correlationId: 'r1-runtime-negative',
    remainingTurnBudgetMs: 11000,
  });
  expect(result.ok).toBe(false);
  expect(result.dispatchStatus).toBe('DISPATCH_UNCERTAIN');
  expect(attempts).toBe(1);
});

interface OpenApiDoc {
  paths: Record<string, unknown>;
  components: {
    securitySchemes: Record<string, { name: string; in: string }>;
    headers: Record<string, { schema: Record<string, unknown> }>;
    responses: Record<string, { headers: Record<string, { $ref: string }> }>;
    schemas: Record<string, Record<string, unknown>>;
  };
}

function loadOpenApi(): OpenApiDoc {
  return yaml.load(readFileSync(OPENAPI_PATH, 'utf8')) as OpenApiDoc;
}

function buildAjvValidator(doc: OpenApiDoc, schemaName: string) {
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

describe('T012 — OpenAPI 3.1 contract (Ajv 2020) & AiAdapterClient signed deadline/response invariants', () => {
  const doc = loadOpenApi();

  it('declares all 6 paths, cookie/CSRF schemes, Retry-After header on Error429, and SIS/PARTICULAR/REFERRED', () => {
    expect(Object.keys(doc.paths).sort()).toEqual([
      '/admin/chatbot/metrics',
      '/chatbot/confirmations/{draftId}',
      '/chatbot/drafts/cancel-appointment',
      '/chatbot/faq',
      '/chatbot/session/clear',
      '/chatbot/turns',
    ]);
    expect(doc.components.securitySchemes.sessionCookieHttp?.name).toBe('hra_sid');
    expect(doc.components.securitySchemes.sessionCookieHttps?.name).toBe('__Host-hra_sid');
    expect(doc.components.securitySchemes.csrfToken?.name).toBe('x-csrf-token');

    // AN-012-03: standard HTTP header name Retry-After with integer schema
    expect(Object.keys(doc.components.responses.Error429?.headers ?? {})).toContain('Retry-After');
    expect(Object.keys(doc.components.responses.Error429?.headers ?? {})).not.toContain(
      'RetryAfter',
    );
    expect(doc.components.headers.RetryAfter?.schema).toEqual({ type: 'integer', minimum: 1 });
    expect(doc.components.schemas.AppointmentModality?.enum).toEqual([
      'SIS',
      'PARTICULAR',
      'REFERRED',
    ]);
  });

  it('validates discriminated ChatbotTurnResponse and rejects incompatible intent/outcome/projection combinations', () => {
    const validateTurn = buildAjvValidator(doc, 'ChatbotTurnResponse');

    // Valid ClinicalRefusalTurnResponse
    expect(
      validateTurn({
        operationalMode: 'stub',
        intentCode: 'CLINICAL_OUT_OF_SCOPE',
        outcomeCode: 'REFUSED_CLINICAL',
        message: 'Solo brindamos asistencia administrativa.',
        administrativeNotice: 'No emitimos diagnósticos ni recetas.',
        fallbackActivated: false,
        clinicalRefusal: true,
        procedureSource: null,
        traditionalFormLinks: [{ label: 'Emergencias HRA', route: '/mi-portal' }],
        authoritativeResult: null,
        pendingDraft: null,
      }),
    ).toBe(true);

    // Negative 1: CLINICAL_OUT_OF_SCOPE paired with SPECIALTIES authoritativeResult -> REJECTED
    expect(
      validateTurn({
        operationalMode: 'stub',
        intentCode: 'CLINICAL_OUT_OF_SCOPE',
        outcomeCode: 'REFUSED_CLINICAL',
        message: 'Rechazo',
        administrativeNotice: 'Aviso',
        fallbackActivated: false,
        clinicalRefusal: true,
        traditionalFormLinks: [],
        authoritativeResult: { kind: 'SPECIALTIES', items: [] },
        pendingDraft: null,
      }),
    ).toBe(false);

    // Negative 2: PRIVACY_REFORMULATION paired with AVAILABLE_SLOTS -> REJECTED
    expect(
      validateTurn({
        operationalMode: 'stub',
        intentCode: 'PRIVACY_REFORMULATION',
        outcomeCode: 'REFUSED_PRIVACY',
        message: 'Reformula sin DNI',
        administrativeNotice: 'Privacidad',
        fallbackActivated: false,
        clinicalRefusal: false,
        traditionalFormLinks: [],
        authoritativeResult: { kind: 'AVAILABLE_SLOTS', establishmentName: 'HRA', items: [] },
        pendingDraft: null,
      }),
    ).toBe(false);

    const success = {
      operationalMode: 'stub',
      intentCode: 'MY_REFERRALS',
      outcomeCode: 'SUCCESS',
      message: 'Datos verificados',
      administrativeNotice: 'Prototipo',
      fallbackActivated: false,
      clinicalRefusal: false,
      traditionalFormLinks: [],
      authoritativeResult: { kind: 'SPECIALTIES', items: [] },
      pendingDraft: null,
    };
    expect(validateTurn(success)).toBe(false);
    for (const intentCode of ['FAQ_HELP', 'SEARCH_SLOTS', 'MY_APPOINTMENTS', 'DRAFT_BOOKING'])
      expect(validateTurn({ ...success, intentCode })).toBe(false);
    expect(validateTurn({ ...success, intentCode: 'SEARCH_SPECIALTIES' })).toBe(true);

    // Negative 3: FallbackTurnResponse with operationalMode='gemini' -> REJECTED
    expect(
      validateTurn({
        operationalMode: 'gemini',
        intentCode: 'FAQ_HELP',
        outcomeCode: 'FALLBACK_QUOTA',
        message: 'Contingencia',
        administrativeNotice: 'FAQ',
        fallbackActivated: true,
        clinicalRefusal: false,
        traditionalFormLinks: [],
        authoritativeResult: null,
        pendingDraft: null,
      }),
    ).toBe(false);
  });

  it('AiAdapterClient signs absolute deadline headers, uses redirect:error, 0 retries, and treats unsigned responses as DISPATCH_UNCERTAIN', async () => {
    const secret = '7a6b5c4d3e2f1098a7b6c5d4e3f21098a7b6c5d4e3f21098a7b6c5d4e3f21098';
    const capturedHeaders: Record<string, string>[] = [];
    let callCount = 0;

    // Case 1: Unsigned 200 response -> MUST return authenticated=false & DISPATCH_UNCERTAIN (never releases lease!)
    const unsignedFetch: typeof fetch = async (_url, init) => {
      if (String(_url).endsWith('/internal/v1/health')) return new Response('{}', { status: 200 });
      callCount++;
      expect(init?.redirect).toBe('error');
      const h = (init?.headers ?? {}) as Record<string, string>;
      capturedHeaders.push(h);
      return new Response(
        JSON.stringify({
          dispatchStatus: 'NOT_DISPATCHED',
          operationalMode: 'stub',
          modelId: 'stub-deterministic-v1',
          intentCode: 'FAQ_HELP',
          proposedToolCall: null,
          assistantText: 'hola',
          finishReason: 'STOP',
          usage: {
            promptTokens: 0,
            outputTokens: 0,
            thoughtsTokens: 0,
            totalTokens: 0,
            usageEstimated: false,
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    };

    const client1 = new AiAdapterClient({
      baseUrl: 'http://127.0.0.1:8012',
      internalSecret: secret,
      maxHttpTimeoutMs: 10_000,
      fetchImpl: unsignedFetch,
      nowMs: () => 1_760_000_000_500,
    });

    const resUnsigned = await client1.invokeTurn({
      payload: {
        locale: 'es',
        reconstructedQuery: {
          administrativeTopic: 'FAQ',
          normalizedTerms: ['citas'],
          validatedParams: {},
        },
        allowedOpaqueHandles: [],
        allowedTools: ['get_help_article'],
      },
      correlationId: 'corr-client-01',
      remainingTurnBudgetMs: 11_000,
    });

    expect(callCount).toBe(1);
    expect(Number(capturedHeaders[0]?.['x-hra-budget-ms'])).toBeGreaterThanOrEqual(9900);
    expect(Number(capturedHeaders[0]?.['x-hra-deadline-epoch-ms'])).toBe(
      1_760_000_000_500 + Number(capturedHeaders[0]?.['x-hra-budget-ms']),
    );
    expect(capturedHeaders[0]?.['x-hra-internal-ts']).toBe('1760000000');
    expect(resUnsigned.ok).toBe(false);
    expect(resUnsigned.authenticated).toBe(false);
    expect(resUnsigned.dispatchStatus).toBe('DISPATCH_UNCERTAIN');

    // Case 2: Properly signed 200 response -> authenticated=true & NOT_DISPATCHED
    const signedFetch: typeof fetch = async (_url, init) => {
      if (String(_url).endsWith('/internal/v1/health')) return new Response('{}', { status: 200 });
      const h = (init?.headers ?? {}) as Record<string, string>;
      const nonce = h['x-hra-internal-nonce'] ?? '';
      const corr = h['x-correlation-id'] ?? '';
      const raw = JSON.stringify({
        dispatchStatus: 'NOT_DISPATCHED',
        operationalMode: 'stub',
        modelId: 'stub-deterministic-v1',
        intentCode: 'FAQ_HELP',
        proposedToolCall: { name: 'get_help_article', arguments: { terms: ['citas'] } },
        assistantText: 'ok',
        finishReason: 'STOP',
        usage: {
          promptTokens: 0,
          outputTokens: 0,
          thoughtsTokens: 0,
          totalTokens: 0,
          usageEstimated: false,
        },
      });
      const bodyHash = createHash('sha256').update(Buffer.from(raw, 'utf8')).digest('hex');
      const sig = createHmac('sha256', secret)
        .update(
          [
            INTERNAL_RESPONSE_VERSION,
            '200',
            corr,
            nonce,
            'NOT_DISPATCHED',
            bodyHash,
            createHash('sha256')
              .update(init!.body as Buffer)
              .digest('hex'),
          ].join('\n'),
          'utf8',
        )
        .digest('hex');
      return new Response(raw, {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'x-hra-internal-response-signature': sig,
        },
      });
    };

    const client2 = new AiAdapterClient({
      baseUrl: 'http://127.0.0.1:8012',
      internalSecret: secret,
      maxHttpTimeoutMs: 10_000,
      fetchImpl: signedFetch,
      nowMs: () => 1_760_000_000_500,
    });
    const resSigned = await client2.invokeTurn({
      payload: {
        locale: 'es',
        reconstructedQuery: {
          administrativeTopic: 'FAQ',
          normalizedTerms: ['citas'],
          validatedParams: {},
        },
        allowedOpaqueHandles: [],
        allowedTools: ['get_help_article'],
      },
      correlationId: 'corr-client-02',
      remainingTurnBudgetMs: 9_000,
    });
    expect(resSigned.ok).toBe(true);
    expect(resSigned.authenticated).toBe(true);
    expect(resSigned.dispatchStatus).toBe('NOT_DISPATCHED');
  });
});
