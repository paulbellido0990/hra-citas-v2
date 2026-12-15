const TURNSTILE_VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export interface TurnstileVerificationResult {
  ok: boolean;
  errorCodes: string[];
}

export async function verifyTurnstileToken(params: {
  secretKey: string;
  token: string;
  remoteIp?: string;
}): Promise<TurnstileVerificationResult> {
  const trimmedToken = params.token.trim();
  if (!trimmedToken || trimmedToken.length > 4096) {
    return { ok: false, errorCodes: ['missing-or-invalid-input-response'] };
  }

  const form = new URLSearchParams();
  form.set('secret', params.secretKey);
  form.set('response', trimmedToken);
  if (params.remoteIp && params.remoteIp !== 'unknown') {
    form.set('remoteip', params.remoteIp);
  }

  try {
    const response = await fetch(TURNSTILE_VERIFY_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString(),
      signal: AbortSignal.timeout(4_000),
    });
    if (!response.ok) {
      return { ok: false, errorCodes: [`http-${response.status}`] };
    }
    const payload = (await response.json()) as {
      success?: unknown;
      'error-codes'?: unknown;
    };
    const errorCodes = Array.isArray(payload['error-codes'])
      ? payload['error-codes'].filter((item): item is string => typeof item === 'string')
      : [];
    return { ok: payload.success === true, errorCodes };
  } catch {
    return { ok: false, errorCodes: ['turnstile-network-error'] };
  }
}
