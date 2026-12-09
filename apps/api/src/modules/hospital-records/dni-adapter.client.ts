import { createHash, createHmac, randomUUID } from 'node:crypto';
import { HttpError } from '../../shared/http/errors.js';

const INTERNAL_CANONICAL_VERSION = 'HRA_DNI_INTERNAL_V1';
const INTERNAL_LOOKUP_PATH = '/internal/v1/dni/lookup';

export interface InternalNormalizedIdentity {
  fullName: string;
  givenNames?: string;
  paternalSurname?: string;
  maternalSurname?: string;
}

export interface InternalDniLookupResponse {
  status: 'MATCHED' | 'NOT_FOUND';
  operationalMode: 'stub';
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
}

export class DniAdapterClient {
  private readonly baseUrl: string;
  private readonly internalSecret: string;
  private readonly timeoutMs: number;
  readonly concurrencyGate: DniAdapterConcurrencyGate;

  constructor(options: DniAdapterClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.internalSecret = options.internalSecret;
    this.timeoutMs = options.timeoutMs;
    this.concurrencyGate = new DniAdapterConcurrencyGate(options.maxConcurrency);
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
        throw new HttpError(
          429,
          'DNI_PROVIDER_QUOTA_EXCEEDED',
          'El proveedor reportó cuota agotada; continúe con el registro manual.',
          retryAfter ?? 60,
        );
      }
      if (response.status === 504) {
        throw new HttpError(
          504,
          'DNI_ADAPTER_TIMEOUT',
          'La consulta al adaptador DNI excedió el tiempo límite; continúe con el registro manual.',
        );
      }
      if (response.status === 503) {
        throw new HttpError(
          503,
          'DNI_ADAPTER_UNAVAILABLE',
          'El adaptador DNI no está disponible temporalmente; continúe con el registro manual.',
          retryAfter,
        );
      }
      if (response.status !== 200) {
        throw new HttpError(
          502,
          'DNI_ADAPTER_INVALID_RESPONSE',
          'Respuesta inválida o no autorizada del adaptador DNI; continúe con el registro manual.',
        );
      }

      let parsed: unknown;
      try {
        parsed = await response.json();
      } catch {
        throw new HttpError(
          502,
          'DNI_ADAPTER_INVALID_RESPONSE',
          'Respuesta JSON inválida del adaptador DNI.',
        );
      }

      if (typeof parsed !== 'object' || parsed === null) {
        throw new HttpError(
          502,
          'DNI_ADAPTER_INVALID_RESPONSE',
          'Estructura inválida del adaptador DNI.',
        );
      }

      const data = parsed as Record<string, unknown>;
      if (
        (data.status !== 'MATCHED' && data.status !== 'NOT_FOUND') ||
        data.operationalMode !== 'stub' ||
        typeof data.observedAt !== 'string'
      ) {
        throw new HttpError(
          502,
          'DNI_ADAPTER_INVALID_RESPONSE',
          'Contrato interno incompatible del adaptador DNI.',
        );
      }

      if (data.status === 'MATCHED') {
        const idObj = data.normalizedIdentity as Record<string, unknown> | undefined;
        if (!idObj || typeof idObj.fullName !== 'string' || idObj.fullName.trim().length < 3) {
          throw new HttpError(
            502,
            'DNI_ADAPTER_INVALID_RESPONSE',
            'Identidad normalizada ausente o inválida del adaptador DNI.',
          );
        }
        const normalizedIdentity: InternalNormalizedIdentity = {
          fullName: idObj.fullName.trim(),
          ...(typeof idObj.givenNames === 'string' ? { givenNames: idObj.givenNames } : {}),
          ...(typeof idObj.paternalSurname === 'string'
            ? { paternalSurname: idObj.paternalSurname }
            : {}),
          ...(typeof idObj.maternalSurname === 'string'
            ? { maternalSurname: idObj.maternalSurname }
            : {}),
        };
        return {
          status: 'MATCHED',
          operationalMode: 'stub',
          observedAt: data.observedAt,
          normalizedIdentity,
        };
      }

      return {
        status: 'NOT_FOUND',
        operationalMode: 'stub',
        observedAt: data.observedAt,
      };
    });
  }
}
