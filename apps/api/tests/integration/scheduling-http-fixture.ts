import { randomUUID } from 'node:crypto';
import request, { type Test } from 'supertest';
import { checkSchedulingResponse } from '../contract/scheduling-contract.js';
import type { CreatedApp } from '../../src/app.js';
import type { AuthLevel, RoleCode } from '../../src/generated/prisma/client.js';

export const schedulingOrigin = 'http://127.0.0.1:5173';
export async function schedulingActor(
  created: CreatedApp,
  role: RoleCode,
  level?: AuthLevel,
  coverage?: Set<string>,
) {
  const prisma = created.services.db.prisma;
  const grant = await prisma.role.findUniqueOrThrow({ where: { code: role } });
  const account = await prisma.digitalAccount.create({
    data: {
      email: 'scheduling-' + randomUUID() + '@synthetic.hra.local',
      passwordHash: 'synthetic-fixture',
      status: 'ACTIVE',
      contactVerifiedAt: new Date(),
      mfaStatus: grant.isPrivileged ? 'ENABLED' : 'NOT_REQUIRED',
      accountRoles: { create: { roleId: grant.id } },
    },
  });
  const session = await created.services.sessionService.createSession({
    accountId: account.id,
    authLevel: level ?? (grant.isPrivileged ? 'MFA_VERIFIED' : 'STANDARD'),
  });
  const web = request(created.app);
  const cookie = 'hra_sid=' + session.rawToken;
  const readCsrf = async () => {
    const csrf = await web.get('/api/v1/auth/csrf-token').set('Cookie', cookie).expect(200);
    const header = csrf.headers['set-cookie'] as unknown as string[];
    const csrfCookie = header.find((value) => value.startsWith('hra_csrf='))?.split(';')[0];
    if (!csrfCookie) throw new Error('Missing TEST CSRF cookie.');
    return { csrfCookie, token: String(csrf.body.csrfToken) };
  };
  let credentials = await readCsrf();
  function validate(call: Test, method: string, route: string) {
    const correlation = randomUUID();
    return call.set('X-Correlation-Id', correlation).expect((reply) => {
      const operation = checkSchedulingResponse(method, route, reply, correlation);
      if (operation) coverage?.add(operation);
    });
  }
  return {
    account,
    cookie,
    syntheticHttpCredentials: () => ({
      cookies: cookie + '; ' + credentials.csrfCookie,
      csrf: credentials.token,
    }),
    async refreshCsrf() {
      credentials = await readCsrf();
    },
    get: (route: string) =>
      validate(web.get('/api/v1' + route).set('Cookie', cookie), 'get', route),
    send: (method: 'post' | 'put' | 'patch', route: string, body: object, key?: string) => {
      const call = web[method]('/api/v1' + route)
        .set('Cookie', [cookie, credentials.csrfCookie])
        .set('Origin', schedulingOrigin)
        .set('X-CSRF-Token', credentials.token);
      if (key) call.set('Idempotency-Key', key);
      return validate(call.send(body), method, route);
    },
  };
}
