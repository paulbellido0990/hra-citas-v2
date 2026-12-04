export const DIAGNOSTICS_JSON_MEDIA_TYPE = 'application/json';
export const DIAGNOSTICS_VENDOR_MEDIA_TYPE = 'application/vnd.hra.performance.v1+json';

export type DiagnosticsVariant = 'json' | 'vendor';
export type AcceptNegotiationResult =
  | { ok: true; variant: DiagnosticsVariant }
  | { ok: false; status: 400 | 406 };

const TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
const Q_VALUE_RE = /^(?:0(?:\.[0-9]{1,3})?|1(?:\.0{1,3})?)$/;

interface ParsedRange {
  type: string;
  subtype: string;
  tier: 0 | 1 | 2;
  compatibleParams: number;
  incompatible: boolean;
  q: number;
}

function parseQValue(raw: string): number | null {
  if (!Q_VALUE_RE.test(raw)) return null;
  if (raw.startsWith('1')) return 1000;
  const dot = raw.indexOf('.');
  if (dot < 0) return 0;
  const frac = raw.slice(dot + 1).padEnd(3, '0');
  return Number.parseInt(frac, 10);
}

function splitOutsideQuotes(input: string, delimiter: string): string[] | null {
  const parts: string[] = [];
  let current = '';
  let inQuotes = false;
  let escaped = false;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    if (inQuotes) {
      if (escaped) {
        current += ch;
        escaped = false;
      } else if (ch === '\\') {
        current += ch;
        escaped = true;
      } else if (ch === '"') {
        current += ch;
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      current += ch;
      inQuotes = true;
    } else if (ch === delimiter) {
      parts.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (inQuotes || escaped) return null;
  parts.push(current);
  return parts;
}

function parseParamValue(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('"')) {
    if (!trimmed.endsWith('"') || trimmed.length < 2) return null;
    let out = '';
    for (let i = 1; i < trimmed.length - 1; i++) {
      const ch = trimmed[i]!;
      if (ch === '\\') {
        if (i + 1 >= trimmed.length - 1) return null;
        out += trimmed[++i]!;
      } else if (ch === '"') {
        return null;
      } else {
        out += ch;
      }
    }
    return out;
  }
  if (!TOKEN_RE.test(trimmed)) return null;
  return trimmed;
}

function parseMediaRange(segment: string): ParsedRange | null {
  const pieces = splitOutsideQuotes(segment, ';');
  if (!pieces) return null;
  const mediaPart = pieces[0]!.trim();
  const slash = mediaPart.indexOf('/');
  if (slash <= 0 || slash !== mediaPart.lastIndexOf('/')) return null;
  const type = mediaPart.slice(0, slash).trim().toLowerCase();
  const subtype = mediaPart.slice(slash + 1).trim().toLowerCase();
  if (!TOKEN_RE.test(type) || !TOKEN_RE.test(subtype)) return null;
  if (type === '*' && subtype !== '*') return null;

  let q: number | null = null;
  let seenQ = false;
  let compatibleParams = 0;
  let incompatible = false;

  for (let i = 1; i < pieces.length; i++) {
    const param = pieces[i]!.trim();
    if (!param) return null;
    const eq = param.indexOf('=');
    if (eq <= 0) return null;
    const name = param.slice(0, eq).trim().toLowerCase();
    const rawVal = param.slice(eq + 1).trim();
    if (!TOKEN_RE.test(name)) return null;
    if (name === 'q') {
      if (seenQ) return null;
      seenQ = true;
      if (rawVal.startsWith('"')) return null;
      const parsedQ = parseQValue(rawVal);
      if (parsedQ === null) return null;
      q = parsedQ;
      continue;
    }
    const val = parseParamValue(rawVal);
    if (val === null) return null;
    if (!seenQ) {
      if (name === 'charset' && val.toLowerCase() === 'utf-8') {
        compatibleParams++;
      } else {
        incompatible = true;
      }
    }
  }

  const tier: 0 | 1 | 2 = type === '*' ? 0 : subtype === '*' ? 1 : 2;
  return {
    type,
    subtype,
    tier,
    compatibleParams,
    incompatible,
    q: q ?? 1000,
  };
}

export function extractRawAcceptHeader(
  rawHeaders?: readonly string[],
  parsedHeader?: string | string[],
): string | string[] | undefined {
  if (rawHeaders && rawHeaders.length > 0) {
    const values: string[] = [];
    for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
      if (rawHeaders[i]!.toLowerCase() === 'accept') {
        values.push(rawHeaders[i + 1]!);
      }
    }
    if (values.length > 0) return values.length === 1 ? values[0]! : values;
  }
  return parsedHeader;
}

/** Ratified A3 deterministic Accept negotiation for GET /api/v1/admin/observability/metrics.
 * RFC 9110 §5.2/5.3/12.4.2/12.5.1 + server rules: duplicate minimum q, strict 400 on
 * invalid syntax/q, 406 when empty or no positive candidate, legacy JSON tie-breaker. */
export function negotiateDiagnosticsAccept(
  header: string | string[] | undefined,
): AcceptNegotiationResult {
  if (header === undefined) return { ok: true, variant: 'json' };
  const combined = Array.isArray(header) ? header.join(', ') : header;
  if (combined.trim().length === 0) return { ok: false, status: 406 };

  const segments = splitOutsideQuotes(combined, ',');
  if (!segments) return { ok: false, status: 400 };

  const ranges: ParsedRange[] = [];
  for (const segment of segments) {
    if (segment.trim().length === 0) return { ok: false, status: 400 };
    const parsed = parseMediaRange(segment);
    if (!parsed) return { ok: false, status: 400 };
    ranges.push(parsed);
  }

  const candidates: ReadonlyArray<{
    variant: DiagnosticsVariant;
    type: string;
    subtype: string;
  }> = [
    { variant: 'json', type: 'application', subtype: 'json' },
    { variant: 'vendor', type: 'application', subtype: 'vnd.hra.performance.v1+json' },
  ];

  let best:
    | { variant: DiagnosticsVariant; q: number; tier: number; compatibleParams: number }
    | undefined;

  for (const candidate of candidates) {
    let bestTier = -1;
    let bestParams = -1;
    let effectiveQ = -1;

    for (const range of ranges) {
      if (range.incompatible) continue;
      const matches =
        range.tier === 0 ||
        (range.tier === 1 && range.type === candidate.type) ||
        (range.tier === 2 &&
          range.type === candidate.type &&
          range.subtype === candidate.subtype);
      if (!matches) continue;

      if (
        range.tier > bestTier ||
        (range.tier === bestTier && range.compatibleParams > bestParams)
      ) {
        bestTier = range.tier;
        bestParams = range.compatibleParams;
        effectiveQ = range.q;
      } else if (range.tier === bestTier && range.compatibleParams === bestParams) {
        effectiveQ = Math.min(effectiveQ, range.q);
      }
    }

    if (effectiveQ <= 0) continue;

    if (
      !best ||
      effectiveQ > best.q ||
      (effectiveQ === best.q &&
        (bestTier > best.tier ||
          (bestTier === best.tier && bestParams > best.compatibleParams)))
    ) {
      best = {
        variant: candidate.variant,
        q: effectiveQ,
        tier: bestTier,
        compatibleParams: bestParams,
      };
    }
    // Equal q and equal specificity: legacy JSON stays first because candidates are ordered [json, vendor].
  }

  if (!best) return { ok: false, status: 406 };
  return { ok: true, variant: best.variant };
}
