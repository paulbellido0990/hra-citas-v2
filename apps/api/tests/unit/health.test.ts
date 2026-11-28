import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createBaseApp } from '../../src/index.js';

describe('API base boot', () => {
  it('responds 200 on GET /health without business logic', async () => {
    const app = createBaseApp();
    const res = await request(app).get('/health');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      status: 'ok',
      service: 'hra-citas-v2-api',
    });
    expect(res.headers['x-powered-by']).toBeUndefined();
  });
});
