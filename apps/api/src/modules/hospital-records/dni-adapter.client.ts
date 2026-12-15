import { createHash, createHmac, randomUUID } from 'node:crypto';
import { HttpError } from '../../shared/http/errors.js';

const INTERNAL_CANONICAL_VERSION = 'HRA_DNI_INTERNAL_V1';
const INTERNAL_LOOKUP_PATH = '/internal/v1/dni/lookup';
const MAX_INTERNAL_RESPONSE_BYTES = 16_384;
const ISO_UTC_DATE_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;
const ALLOWED_TOP_KEYS = new Set(['status', 'operationalMode', 'observedAt', 'normalizedIdentity']);
const ALLOWED_IDENTITY_KEYS = new Set([
  'fullName',
  'givenNames',
  'paternalSurname',
  'maternalSurname',
]);

export interface InternalNormalizedIdentity {
  fullName: string;
  givenNames?: string;
  paternalSurname?: string;
  maternalSurname?: string;
}

export interface InternalDniLookupResponse {
  status: 'MATCHED' | 'NOT_FOUND';
  operationalMode: 'stub' | 'live';
  observedAt: string;
  normalizedIdentity?: InternalNormalizedIdentity;
}

export class DniAdapterConcurrencyGate {
  private active = 0;

  constructor(private readonly maxConcurrency: number) {
    if (!Number.isInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > 8) {
      throw new Error('DNI_ADAPTER_MAX_CONCURRENCY debe estar entre 1 y 8.');
    }
  }

  get inFlight(): number {
    return this.active;
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrency) {
      throw new HttpError(
        503,
        'RESOURCE_BUSY',
        'El adaptador DNI alcanzó su concurrencia máxima; reintente brevemente o use registro manual.',
        2,
      );
    }
    this.active += 1;
    try {
      return await work();
    } finally {
      this.active -= 1;
    }
  }
}

export interface DniAdapterClientOptions {
  baseUrl: string;
  internalSecret: string;
  timeoutMs: number;
  maxConcurrency: number;
  expectedMode?: 'stub' | 'live';
}

async function readBoundedText(
  response: Response,
  maxBytes: number,
  timeoutSignal: AbortSignal,
): Promise<string> {
  const contentLength = response.headers.get('content-length');
  if (contentLength !== null && /^\d+$/.test(contentLength) && Number(contentLength) > maxBytes) {
    throw new HttpError(
      502,
      'DNI_ADAPTER_INVALID_RESPONSE',
      'La respuesta interna del adaptador DNI excede el tamaño máximo permitido.',
    );
  }
  const reader = response.body?.getReader();
  if (!reader) {
    return '';
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          throw new HttpError(
            502,
            'DNI_ADAPTER_INVALID_RESPONSE',
            'La respuesta interna del adaptador DNI excede el tamaño máximo permitido.',
          );
        }
        chunks.push(value);
      }
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (
      timeoutSignal.aborted ||
      (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'))
    ) {
      throw new HttpError(
        504,
        'DNI_ADAPTER_TIMEOUT',
        'La consulta al adaptador DNI excedió el tiempo límite durante la lectura de respuesta.',
      );
    }
    throw new HttpError(
      503,
      'DNI_ADAPTER_UNAVAILABLE',
      'Se interrumpió la lectura de respuesta del adaptador DNI; continúe con el registro manual.',
    );
  }
  return Buffer.concat(chunks).toString('utf8');
}

export class DniAdapterClient {
  private readonly baseUrl: string;
  private readonly internalSecret: string;
  private readonly timeoutMs: number;
  readonly concurrencyGate: DniAdapterConcurrencyGate;
  private readonly expectedMode: 'stub' | 'live';

  constructor(options: DniAdapterClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.internalSecret = options.internalSecret;
    this.timeoutMs = options.timeoutMs;
    this.concurrencyGate = new DniAdapterConcurrencyGate(options.maxConcurrency);
    this.expectedMode = options.expectedMode ?? 'stub';
  }

  private sign(params: {
    ts: string;
    nonce: string;
    correlationId: string;
    rawBody: string;
  }): string {
    const bodyHash = createHash('sha256').update(params.rawBody, 'utf8').digest('hex');
    const canonical = [
      INTERNAL_CANONICAL_VERSION,
      'POST',
      INTERNAL_LOOKUP_PATH,
      params.ts,
      params.nonce,
      params.correlationId,
      bodyHash,
    ].join('\n');
    return createHmac('sha256', this.internalSecret).update(canonical, 'utf8').digest('hex');
  }

  async lookup(
    syntheticDni: string,
    correlationId: string,
    externalSignal?: AbortSignal,
  ): Promise<InternalDniLookupResponse> {
    return this.concurrencyGate.run(async () => {
      const rawBody = JSON.stringify({ dni: syntheticDni });
      const ts = String(Math.floor(Date.now() / 1000));
      const nonce = randomUUID();
      const signature = this.sign({ ts, nonce, correlationId, rawBody });

      const timeoutSignal = AbortSignal.timeout(this.timeoutMs);
      const signal = externalSignal
        ? AbortSignal.any([timeoutSignal, externalSignal])
        : timeoutSignal;

      let response: Response;
      try {
        response = await fetch(`${this.baseUrl}${INTERNAL_LOOKUP_PATH}`, {
          method: 'POST',
          redirect: 'error',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'X-Hra-Internal-Ts': ts,
            'X-Hra-Internal-Nonce': nonce,
            'X-Correlation-Id': correlationId,
            'X-Hra-Internal-Signature': signature,
          },
          body: rawBody,
          signal,
        });
      } catch (error) {
        if (
          timeoutSignal.aborted ||
          (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'))
        ) {
          throw new HttpError(
            504,
            'DNI_ADAPTER_TIMEOUT',
            'La consulta al adaptador DNI excedió el tiempo límite; continúe con el registro manual.',
          );
        }
        throw new HttpError(
          503,
          'DNI_ADAPTER_UNAVAILABLE',
          'El adaptador DNI no está disponible; continúe con el registro manual.',
        );
      }

      const rawRetryAfter = response.headers.get('retry-after');
      const retryAfter =
        rawRetryAfter && /^\d+$/.test(rawRetryAfter)
          ? Math.max(1, Number(rawRetryAfter))
          : undefined;

      if (response.status === 429) {
        await response.body?.cancel().catch(() => undefined);
        throw new HttpError(
          429,
          'DNI_PROVIDER_QUOTA_EXCEEDED',
          'El proveedor reportó cuota agotada; continúe con el registro manual.',
          retryAfter ?? 60,
        );
      }
      if (response.status === 504) {
        await response.body?.cancel().catch(() => undefined);
        throw new HttpError(
          504,
          'DNI_ADAPTER_TIMEOUT',
          'La consulta al adaptador DNI excedió el tiempo límite; continúe con el registro manual.',
        );
      }
      if (response.status === 503) {
        await response.body?.cancel().catch(() => undefined);
        throw new HttpError(
          503,
          'DNI_ADAPTER_UNAVAILABLE',
          'El adaptador DNI no está disponible temporalmente; continúe con el registro manual.',
          retryAfter,
        );
      }
      if (response.status !== 200) {
        await response.body?.cancel().catch(() => undefined);
        throw new HttpError(
          502,
          'DNI_ADAPTER_INVALID_RESPONSE',
          'Respuesta inválida o no autorizada del adaptador DNI; continúe con el registro manual.',
        );
      }

      const textBody = await readBoundedText(response, MAX_INTERNAL_RESPONSE_BYTES, timeoutSignal);
      let parsed: unknown;
      try {
        parsed = JSON.parse(textBody);
      } catch {
        throw new HttpError(
          502,
          'DNI_ADAPTER_INVALID_RESPONSE',
          'Respuesta JSON inválida del adaptador DNI.',
        );
      }

      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new HttpError(
          502,
          'DNI_ADAPTER_INVALID_RESPONSE',
          'Estructura inválida del adaptador DNI.',
        );
      }

      const data = parsed as Record<string, unknown>;
      for (const key of Object.keys(data)) {
        if (!ALLOWED_TOP_KEYS.has(key)) {
          throw new HttpError(
            502,
            'DNI_ADAPTER_INVALID_RESPONSE',
            'Respuesta interna contiene campos no permitidos.',
          );
        }
      }

      if (
        (data.status !== 'MATCHED' && data.status !== 'NOT_FOUND') ||
        data.operationalMode !== this.expectedMode ||
        typeof data.observedAt !== 'string' ||
        !ISO_UTC_DATE_RE.test(data.observedAt) ||
        !Number.isFinite(Date.parse(data.observedAt))
      ) {
        throw new HttpError(
          502,
          'DNI_ADAPTER_INVALID_RESPONSE',
          'Contrato interno o marca temporal observedAt inválida del adaptador DNI.',
        );
      }

      if (data.status === 'NOT_FOUND') {
        if (data.normalizedIdentity !== undefined) {
          throw new HttpError(
            502,
            'DNI_ADAPTER_INVALID_RESPONSE',
            'Respuesta NOT_FOUND no puede incluir normalizedIdentity.',
          );
        }
        return {
          status: 'NOT_FOUND',
          operationalMode: this.expectedMode,
          observedAt: data.observedAt,
        };
      }

      const idObj = data.normalizedIdentity;
      if (typeof idObj !== 'object' || idObj === null || Array.isArray(idObj)) {
        throw new HttpError(
          502,
          'DNI_ADAPTER_INVALID_RESPONSE',
          'Identidad normalizada ausente o inválida del adaptador DNI.',
        );
      }
      const idRec = idObj as Record<string, unknown>;
      for (const key of Object.keys(idRec)) {
        if (!ALLOWED_IDENTITY_KEYS.has(key)) {
          throw new HttpError(
            502,
            'DNI_ADAPTER_INVALID_RESPONSE',
            'Identidad normalizada contiene campos excedentes no permitidos.',
          );
        }
      }

      if (typeof idRec.fullName !== 'string') {
        throw new HttpError(
          502,
          'DNI_ADAPTER_INVALID_RESPONSE',
          'Nombre completo ausente en respuesta interna.',
        );
      }
      const fullName = idRec.fullName.trim();
      if (fullName.length < 3 || fullName.length > 160) {
        throw new HttpError(
          502,
          'DNI_ADAPTER_INVALID_RESPONSE',
          'Longitud de nombre normalizado fuera de rango (3..160).',
        );
      }

      const optionalField = (key: string, maxLen: number): string | undefined => {
        const val = idRec[key];
        if (val === undefined) return undefined;
        if (typeof val !== 'string' || val.trim().length === 0 || val.trim().length > maxLen) {
          throw new HttpError(
            502,
            'DNI_ADAPTER_INVALID_RESPONSE',
            `Campo ${key} inválido en identidad normalizada.`,
          );
        }
        return val.trim();
      };

      const givenNames = optionalField('givenNames', 80);
      const paternalSurname = optionalField('paternalSurname', 60);
      const maternalSurname = optionalField('maternalSurname', 60);

      return {
        status: 'MATCHED',
        operationalMode: this.expectedMode,
        observedAt: data.observedAt,
        normalizedIdentity: {
          fullName,
          ...(givenNames ? { givenNames } : {}),
          ...(paternalSurname ? { paternalSurname } : {}),
          ...(maternalSurname ? { maternalSurname } : {}),
        },
      };
    });
  }
}
