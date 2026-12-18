import { EventEmitter } from 'node:events';
import express, { Router, type Request, type Response } from 'express';
import request from 'supertest';
import { expect, it } from 'vitest';
import { createMetrics } from '../../src/shared/observability/metrics.js';
import { createOperationRegistry } from '../../src/shared/observability/operation-registry.js';
import { createReportHttpFixture } from './report-http-fixture.js';

it('uses fixed UTC windows and nearest ranks, censors overflow, and saturates counters', () => {
  const router = Router();
  router.get('/items/:id', (_req, res) => res.sendStatus(200));
  const registry = createOperationRegistry([{ router, prefix: '/api/v1' }]);
  const key = registry.operations.find(({ method }) => method === 'GET')!;
  let now = Date.parse('2026-12-02T12:04:59.999Z');
  const clock = () => now;
  const metrics = createMetrics(registry, { clock, counterMax: 4 });
  const row = () => metrics.snapshot().series.find(({ operation }) => operation === key.operation);
  metrics.record(key, 200, 0.99);
  metrics.record(key, 304, 7.9);
  metrics.record(key, 409, 59_999.99);
  metrics.record(key, 503, 60_000);
  expect(row()).toMatchObject({
    completed: 4,
    success: 2,
    expected: 1,
    technicalFailures: 1,
    technicalFailureRate: 25,
    p50Ms: 7,
    p95Ms: null,
    latencyCensored: true,
    saturated: false,
  });
  metrics.record(key, 200, 1);
  expect(row()).toMatchObject({
    completed: 4,
    p50Ms: null,
    p95Ms: null,
    technicalFailureRate: null,
    saturated: true,
  });
  now++;
  expect(metrics.snapshot()).toMatchObject({
    startedAt: '2026-12-02T12:04:59.999Z',
    windowStart: '2026-12-02T12:05:00.000Z',
    windowEnd: '2026-12-02T12:10:00.000Z',
    cut: '2026-12-02T12:05:00.000Z',
  });
  expect(row()).toMatchObject({
    completed: 0,
    p50Ms: null,
    latencyCensored: false,
    saturated: false,
  });
  expect(createMetrics(registry, { clock }).snapshot().instance).not.toBe(
    metrics.snapshot().instance,
  );
});

it('budgets 128 series including fallbacks and rejects duplicate or excess registrations', () => {
  const app = express();
  for (let index = 0; index < 126; index++) {
    app.get('/test-' + index, (_req, res) => res.sendStatus(200));
  }
  const registry = createOperationRegistry([{ router: app.router, prefix: '' }]);
  expect(registry.operations).toHaveLength(128);
  const metrics = createMetrics(registry);
  const baseline = process.memoryUsage();
  for (const key of registry.operations) metrics.record(key, 200, 1);
  const measured = process.memoryUsage();
  const additionalBuffers = measured.arrayBuffers - baseline.arrayBuffers;
  const additionalHeap = Math.max(0, measured.heapUsed - baseline.heapUsed);
  expect(metrics.bufferBytes).toBe(30_720_512);
  expect(additionalBuffers).toBeGreaterThanOrEqual(metrics.bufferBytes);
  expect(additionalBuffers + additionalHeap).toBeLessThanOrEqual(32 * 1024 * 1024);
  expect(metrics.budgetBytes).toBeLessThanOrEqual(32 * 1024 * 1024);
  app.get('/test-extra', (_req, res) => res.sendStatus(200));
  expect(() => createOperationRegistry([{ router: app.router, prefix: '' }])).toThrow(/128/);
  const duplicate = Router();
  duplicate.get('/test', (_req, res) => res.sendStatus(200));
  duplicate.get('/test', (_req, res) => res.sendStatus(200));
  expect(() => createOperationRegistry([{ router: duplicate, prefix: '' }])).toThrow(/duplicate/i);
});

it('ignores early closure and counts finish followed by close only once', () => {
  const router = Router();
  const registry = createOperationRegistry([{ router, prefix: '' }]);
  const metrics = createMetrics(registry);
  const req = {} as Request;
  const next = () => undefined;
  const completed = Object.assign(new EventEmitter(), { statusCode: 503 });
  metrics.middleware(req, completed as unknown as Response, next);
  completed.emit('finish');
  completed.emit('close');
  completed.emit('finish');
  const interrupted = Object.assign(new EventEmitter(), { statusCode: 200 });
  metrics.middleware(req, interrupted as unknown as Response, next);
  interrupted.emit('close');
  interrupted.emit('finish');
  expect(
    metrics.snapshot().series.find(({ operation }) => operation === 'PRE_ROUTING'),
  ).toMatchObject({
    completed: 1,
    success: 0,
    technicalFailures: 1,
  });
});

it('observes the assembled app on finish, aliases HEAD, and confines unmatched traffic', async () => {
  const fixture = await createReportHttpFixture();
  try {
    const app = fixture.app;
    const web = request(app.app);
    const metrics = app.metrics;
    const initial = metrics.snapshot();
    const countEndpoints = (layers: typeof app.app.router.stack): number =>
      layers.reduce((count, layer) => {
        const child = layer.handle as unknown as { stack?: typeof layers };
        if (child.stack) return count + countEndpoints(child.stack);
        const route = layer.route as unknown as { methods?: Record<string, boolean> } | undefined;
        return count + (route?.methods?._all ? 0 : Object.keys(route?.methods ?? {}).length);
      }, 0);
    expect(initial.series).toHaveLength(countEndpoints(app.app.router.stack) + 2);
    expect(initial.series).toHaveLength(126);
    expect(initial.series.length).toBeLessThanOrEqual(128);
    for (const [m, op] of [
      ['GET', 'API.V1.AUTH.REGISTRATION-CONFIG'],
      ['POST', 'API.V1.AUTH.REGISTER.DNI-LOOKUP'],
      ['POST', 'API.V1.CHATBOT.ASSIST'],
      ['GET', 'API.V1.ADMIN.REPORTS.ANALYTICS'],
      ['GET', 'API.V1.SCHEDULING.PHYSICIANS'],
    ] as const) {
      expect(
        initial.series.find(({ method, operation }) => method === m && operation === op),
        `missing operation ${m} ${op}`,
      ).toBeDefined();
    }
    expect(
      initial.series.find(
        ({ method, operation }) =>
          method === 'POST' && operation === 'API.V1.ADMIN.HOSPITAL-RECORDS.DNI-LOOKUP',
      ),
    ).toBeDefined();
    expect(
      initial.series.find(
        ({ method, operation }) =>
          method === 'POST' && operation === 'API.V1.ADMIN.HOSPITAL-RECORDS.DNI-LOOKUP.INVALIDATE',
      ),
    ).toBeDefined();
    for (const [m, op] of [
      ['GET', 'API.V1.CHATBOT.FAQ'],
      ['POST', 'API.V1.CHATBOT.TURNS'],
      ['POST', 'API.V1.CHATBOT.DRAFTS.CANCEL-APPOINTMENT'],
      ['POST', 'API.V1.CHATBOT.CONFIRMATIONS.PARAM-DRAFTID'],
      ['POST', 'API.V1.CHATBOT.SESSION.CLEAR'],
      ['GET', 'API.V1.ADMIN.CHATBOT.METRICS'],
    ] as const) {
      expect(
        initial.series.find(({ method, operation }) => method === m && operation === op),
        `missing operation ${m} ${op}`,
      ).toBeDefined();
    }
    await web.get('/health').expect(200);
    await web.head('/health').expect(200);
    await web.get('/api/v1/admin/observability/metrics').expect(401);
    await web.post('/api/v1/admin/audit-logs').expect(403);
    await web.get('/api/v1/no-recognized-route/PII_SENTINEL').expect(404);
    await web.post('/api/v1/unknown').expect(403);
    const rows = metrics.snapshot().series;
    expect(rows.find(({ operation }) => operation === 'HEALTH')).toMatchObject({ completed: 2 });
    expect(
      rows.find(({ operation }) => operation === 'API.V1.ADMIN.OBSERVABILITY.METRICS'),
    ).toMatchObject({ completed: 1, expected: 1 });
    expect(rows.find(({ operation }) => operation === 'UNMATCHED')).toMatchObject({ completed: 1 });
    expect(rows.find(({ operation }) => operation === 'PRE_ROUTING')).toMatchObject({
      completed: 2,
    });
    expect(JSON.stringify(rows)).not.toContain('PII_SENTINEL');
  } finally {
    await fixture.dispose();
  }
}, 60_000);
