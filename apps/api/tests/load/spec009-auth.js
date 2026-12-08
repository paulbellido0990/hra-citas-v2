/* global process, fetch, AbortSignal, setTimeout, Buffer */
import { createHmac } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const IDLE_LIFETIME_MS = 30 * 60_000;
const ABSOLUTE_LIFETIME_MS = 8 * 60 * 60_000;

function decodeBase32(input) {
  const clean = String(input).toUpperCase().replace(/=+$/g, '').replace(/\s+/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (let i = 0; i < clean.length; i++) {
    const idx = BASE32_ALPHABET.indexOf(clean[i]);
    if (idx < 0) throw new Error('SPEC009_INVALID_BASE32_TOTP_SECRET');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** Pure RFC 6238 SHA-1 6-digit TOTP generator (30s period) matching production totp.ts. */
export function generateTotpCodeBase32(secretBase32, timestampMs = Date.now()) {
  const key = decodeBase32(secretBase32);
  const counter = BigInt(Math.floor(timestampMs / 30_000));
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(counter, 0);
  const hmac = createHmac('sha1', key).update(msg).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const binary =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return String(binary % 1_000_000).padStart(6, '0');
}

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

async function fetchCsrfContext(baseUrl, sidCookie, actorOpaque) {
  const csrfRes = await fetch(`${baseUrl}/api/v1/auth/csrf-token`, {
    method: 'GET',
    headers: sidCookie ? { cookie: sidCookie } : {},
    signal: AbortSignal.timeout(5000),
  });
  if (csrfRes.status !== 200) {
    throw new Error(`SPEC009_AUTH_CSRF_FAILED:${actorOpaque}:${csrfRes.status}`);
  }
  const csrfCookies = csrfRes.headers
    .getSetCookie()
    .map((c) => c.split(';')[0])
    .filter(Boolean);
  const csrfBody = await csrfRes.json();
  const combinedCookie = [sidCookie, ...csrfCookies].filter(Boolean).join('; ');
  return { csrfToken: csrfBody.csrfToken, cookie: combinedCookie };
}

async function authenticateSingleActor(actor, baseUrl, origin) {
  const preCsrf = await fetchCsrfContext(baseUrl, null, actor.actorOpaque);

  const loginRes = await fetch(`${baseUrl}/api/v1/auth/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      origin: origin || baseUrl,
      ...(preCsrf.cookie ? { cookie: preCsrf.cookie } : {}),
      'x-csrf-token': preCsrf.csrfToken,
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
  let sidCookie = extractCookieValue(loginRes.headers.getSetCookie(), 'hra_sid');
  if (!sidCookie) {
    throw new Error(`SPEC009_AUTH_SESSION_COOKIE_MISSING:${actor.actorOpaque}`);
  }
  const identity = await loginRes.json();
  let mfaVerified = false;
  let totpSecret = actor.totpSecret;

  const needsMfa =
    Boolean(actor.privileged) ||
    identity?.authLevel === 'MFA_PENDING' ||
    identity?.mfaStatus === 'REQUIRED_UNCONFIGURED' ||
    identity?.mfaStatus === 'ENROLLMENT_PENDING';

  if (needsMfa) {
    const pendingCsrf = await fetchCsrfContext(baseUrl, sidCookie, actor.actorOpaque);
    let endpoint = '/api/v1/auth/mfa/verify';
    if (identity?.mfaStatus === 'REQUIRED_UNCONFIGURED') {
      const startRes = await fetch(`${baseUrl}/api/v1/auth/mfa/enroll/start`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: origin || baseUrl,
          cookie: pendingCsrf.cookie,
          'x-csrf-token': pendingCsrf.csrfToken,
        },
        body: JSON.stringify({}),
        signal: AbortSignal.timeout(5000),
      });
      if (startRes.status !== 200) {
        throw new Error(
          `SPEC009_AUTH_MFA_ENROLL_START_FAILED:${actor.actorOpaque}:${startRes.status}`,
        );
      }
      const startBody = await startRes.json();
      totpSecret = startBody.manualKey;
      endpoint = '/api/v1/auth/mfa/enroll/confirm';
    }
    if (!totpSecret) {
      throw new Error(`SPEC009_AUTH_MFA_SECRET_REQUIRED:${actor.actorOpaque}`);
    }
    const code = generateTotpCodeBase32(totpSecret);
    const verifyRes = await fetch(`${baseUrl}${endpoint}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: origin || baseUrl,
        cookie: pendingCsrf.cookie,
        'x-csrf-token': pendingCsrf.csrfToken,
      },
      body: JSON.stringify({ code }),
      signal: AbortSignal.timeout(5000),
    });
    if (verifyRes.status !== 200) {
      throw new Error(`SPEC009_AUTH_MFA_VERIFY_FAILED:${actor.actorOpaque}:${verifyRes.status}`);
    }
    const rotatedSid = extractCookieValue(verifyRes.headers.getSetCookie(), 'hra_sid');
    if (!rotatedSid) {
      throw new Error(`SPEC009_AUTH_MFA_ROTATED_COOKIE_MISSING:${actor.actorOpaque}`);
    }
    sidCookie = rotatedSid;
    mfaVerified = true;
  }

  const finalCsrf = await fetchCsrfContext(baseUrl, sidCookie, actor.actorOpaque);
  const nowMs = Date.now();
  return {
    actorOpaque: actor.actorOpaque,
    privileged: Boolean(actor.privileged || needsMfa),
    mfaVerified,
    ...(totpSecret ? { totpSecret } : {}),
    cookie: finalCsrf.cookie,
    csrfToken: finalCsrf.csrfToken,
    authenticatedAtUtc: new Date(nowMs).toISOString(),
    idleExpiresAtUtc: new Date(nowMs + IDLE_LIFETIME_MS).toISOString(),
    absoluteExpiresAtUtc: new Date(nowMs + ABSOLUTE_LIFETIME_MS).toISOString(),
    authenticatedVia: baseUrl,
  };
}

/** Public-route pre-authentication helper (T083).
 * Uses real POST /api/v1/auth/login, GET /api/v1/auth/csrf-token and real TOTP MFA
 * (/api/v1/auth/mfa/enroll/start + /enroll/confirm or /verify) for privileged actors,
 * respects RF-065 and session lifetimes (idle 30m / abs 8h), alternates API instances,
 * and writes restricted session files strictly outside the repository (mode 0o600). */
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
    const session = await authenticateSingleActor(actor, baseUrl, origin);
    sessions.push(session);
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

/** Renews sessions outside the measured business mix whenever approaching idle (30m)
 * or absolute (8h) expiration, preserving restricted external storage (mode 0o600). */
export async function renewSpec009Sessions({
  apiBaseUrls,
  origin,
  actors,
  existingSessions,
  outputPath,
  repoRoot,
  renewBeforeExpiryMs = 5 * 60_000,
  forceRenew = false,
  delayBetweenMs = 0,
}) {
  if (!Array.isArray(apiBaseUrls) || apiBaseUrls.length === 0) {
    throw new Error('SPEC009_AUTH_API_URLS_REQUIRED');
  }
  const safeOutput = assertExternalPath(outputPath, repoRoot);
  const existingByActor = new Map((existingSessions || []).map((s) => [s.actorOpaque, s]));
  const nowMs = Date.now();
  const updated = [];
  let renewedCount = 0;

  for (let i = 0; i < actors.length; i++) {
    const actor = actors[i];
    const prev = existingByActor.get(actor.actorOpaque);
    const idleLeft = prev?.idleExpiresAtUtc ? Date.parse(prev.idleExpiresAtUtc) - nowMs : -1;
    const absLeft = prev?.absoluteExpiresAtUtc ? Date.parse(prev.absoluteExpiresAtUtc) - nowMs : -1;
    const shouldRenew =
      forceRenew || !prev || idleLeft <= renewBeforeExpiryMs || absLeft <= renewBeforeExpiryMs;
    if (!shouldRenew) {
      updated.push(prev);
      continue;
    }
    const baseUrl = apiBaseUrls[i % apiBaseUrls.length];
    const refreshed = await authenticateSingleActor(
      { ...actor, totpSecret: actor.totpSecret ?? prev?.totpSecret },
      baseUrl,
      origin,
    );
    updated.push(refreshed);
    renewedCount++;
    if (delayBetweenMs > 0) {
      await new Promise((r) => setTimeout(r, delayBetweenMs));
    }
  }

  writeFileSync(
    safeOutput,
    JSON.stringify({
      generatedAtUtc: new Date().toISOString(),
      count: updated.length,
      sessions: updated,
    }),
    { encoding: 'utf8', mode: 0o600 },
  );
  return { outputPath: safeOutput, sessions: updated, renewedCount };
}
