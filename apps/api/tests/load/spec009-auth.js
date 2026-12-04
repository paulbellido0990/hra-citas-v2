/* global process, fetch, AbortSignal, setTimeout */
import { writeFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';

function assertExternalPath(outputPath, repoRoot) {
  const fullOut = resolve(outputPath);
  const fullRepo = resolve(repoRoot);
  const normOut = process.platform === 'win32' ? fullOut.toLowerCase() : fullOut;
  const normRepo = process.platform === 'win32' ? fullRepo.toLowerCase() : fullRepo;
  if (normOut === normRepo || normOut.startsWith(normRepo + sep)) {
    throw new Error('SPEC009_EXTERNAL_SESSION_FILE_REQUIRED');
  }
  return fullOut;
}

function extractCookieValue(setCookies, name) {
  for (const header of setCookies) {
    const first = header.split(';')[0] || '';
    if (first.startsWith(name + '=')) return first;
  }
  return null;
}

/** Public-route pre-authentication helper (T083).
 * Uses real POST /api/v1/auth/login and GET /api/v1/auth/csrf-token routes, respects
 * RF-065 and session lifetimes, alternates API instances, and writes restricted
 * session files strictly outside the repository (mode 0o600). */
export async function preauthenticateSpec009Actors({
  apiBaseUrls,
  origin,
  actors,
  outputPath,
  repoRoot,
  delayBetweenMs = 0,
}) {
  if (!Array.isArray(apiBaseUrls) || apiBaseUrls.length === 0) {
    throw new Error('SPEC009_AUTH_API_URLS_REQUIRED');
  }
  const safeOutput = assertExternalPath(outputPath, repoRoot);
  const sessions = [];

  for (let i = 0; i < actors.length; i++) {
    const actor = actors[i];
    const baseUrl = apiBaseUrls[i % apiBaseUrls.length];
    const preCsrfRes = await fetch(`${baseUrl}/api/v1/auth/csrf-token`, {
      method: 'GET',
      signal: AbortSignal.timeout(5000),
    });
    if (preCsrfRes.status !== 200) {
      throw new Error(`SPEC009_AUTH_PRE_CSRF_FAILED:${actor.actorOpaque}:${preCsrfRes.status}`);
    }
    const preCsrfCookies = preCsrfRes.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .filter(Boolean)
      .join('; ');
    const preCsrfBody = await preCsrfRes.json();

    const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: origin || baseUrl,
        ...(preCsrfCookies ? { cookie: preCsrfCookies } : {}),
        'x-csrf-token': preCsrfBody.csrfToken,
      },
      body: JSON.stringify({
        email: actor.email,
        password: actor.password,
      }),
      signal: AbortSignal.timeout(5000),
    });
    if (loginRes.status !== 200) {
      throw new Error(`SPEC009_AUTH_LOGIN_FAILED:${actor.actorOpaque}:${loginRes.status}`);
    }
    const sidCookie = extractCookieValue(loginRes.headers.getSetCookie(), 'hra_sid');
    if (!sidCookie) {
      throw new Error(`SPEC009_AUTH_SESSION_COOKIE_MISSING:${actor.actorOpaque}`);
    }

    const csrfRes = await fetch(`${baseUrl}/api/v1/auth/csrf-token`, {
      method: 'GET',
      headers: { cookie: sidCookie },
      signal: AbortSignal.timeout(5000),
    });
    if (csrfRes.status !== 200) {
      throw new Error(`SPEC009_AUTH_CSRF_FAILED:${actor.actorOpaque}:${csrfRes.status}`);
    }
    const postCsrfCookies = csrfRes.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .filter(Boolean);
    const csrfBody = await csrfRes.json();
    const combinedCookie = [sidCookie, ...postCsrfCookies].join('; ');

    sessions.push({
      actorOpaque: actor.actorOpaque,
      cookie: combinedCookie,
      csrfToken: csrfBody.csrfToken,
      authenticatedAtUtc: new Date().toISOString(),
      authenticatedVia: baseUrl,
    });

    if (delayBetweenMs > 0) {
      await new Promise((r) => setTimeout(r, delayBetweenMs));
    }
  }

  writeFileSync(
    safeOutput,
    JSON.stringify({ generatedAtUtc: new Date().toISOString(), count: sessions.length, sessions }),
    { encoding: 'utf8', mode: 0o600 },
  );
  return { outputPath: safeOutput, sessions };
}
