import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';

const maxSealBytes = 32_768;
const ttl = 300_000;
const purpose = 'HRA_REPORT_EXPORT';
const count = z.int().nonnegative();
const rate = z.number().min(0).max(100).nullable();
const specialty = z.string().min(1).max(40).optional();
const appointmentState = z.enum(['CONFIRMED', 'CANCELLED', 'ATTENDED', 'NO_SHOW']);
const modality = z.enum(['SIS', 'PARTICULAR', 'REFERRED']).optional();
const specialtyFilter = z.strictObject({ specialty });
const cancellationFilter = z.strictObject({ specialty, modality });
const appointmentFilter = z.strictObject({
  specialty,
  modality,
  state: appointmentState.optional(),
});

const appointmentProjection = z.strictObject({
  family: z.literal('appointments'),
  cut: z.iso.datetime(),
  zone: z.literal('America/Lima'),
  period: z.strictObject({ from: z.iso.date(), to: z.iso.date() }),
  demo: z.literal('DEMO \u2014 datos sint\u00e9ticos HRA'),
  requestedFilters: appointmentFilter,
  appointments: z.strictObject({
    dateBasis: z.literal('LAST_ASSIGNMENT_DATE'),
    effectiveFilters: appointmentFilter,
    values: z.strictObject({
      states: z.record(appointmentState, count),
      visibleTotal: count,
      openImpacted: count,
    }),
  }),
  cancellations: z.strictObject({
    dateBasis: z.literal('LAST_ASSIGNMENT_DATE'),
    effectiveFilters: cancellationFilter,
    values: z.strictObject({ cancelled: count, baseTotal: count, rate }),
  }),
  capacity: z.strictObject({
    dateBasis: z.literal('SLOT_START_DATE'),
    effectiveFilters: specialtyFilter,
    values: z.strictObject({
      eligible: count,
      occupied: count,
      free: count,
      occupiedOutsideEligible: count,
      rate,
    }),
  }),
  rescheduling: z.strictObject({
    dateBasis: z.literal('EVENT_RECORDED_AT'),
    effectiveFilters: specialtyFilter,
    values: z.strictObject({ events: count }),
  }),
});

const referralState = z.enum([
  'RECEIVED',
  'IN_REVIEW',
  'OBSERVED',
  'ACCEPTED',
  'REJECTED',
  'CLOSED',
]);
const referralFilter = z.strictObject({
  specialty,
  origin: z.string().min(1).max(40).optional(),
  state: referralState.optional(),
});
const referralProjection = z.strictObject({
  family: z.literal('referrals'),
  cut: z.iso.datetime(),
  zone: z.literal('America/Lima'),
  period: z.strictObject({ from: z.iso.date(), to: z.iso.date() }),
  demo: z.literal('DEMO — datos sintéticos HRA'),
  referralNotice: z.literal('Referencias simuladas — sin conexión a REFCON'),
  requestedFilters: referralFilter,
  referrals: z.strictObject({
    dateBasis: z.literal('REFERRAL_RECEIVED_AT'),
    effectiveFilters: referralFilter,
    values: z.strictObject({
      total: count,
      states: z.record(referralState, count),
      historicallyScheduledReferrals: count,
      historicallyCommittedAppointments: count,
      activeConfirmedReferrals: count,
      pendingReferrals: count,
      inconsistentReferrals: count,
      attempts: z.record(z.enum(['PENDING', 'COMMITTED', 'NOT_COMMITTED']), count),
    }),
  }),
});
const projectionSchema = z.discriminatedUnion('family', [
  appointmentProjection,
  referralProjection,
]);

const envelope = z.strictObject({
  version: z.literal(1),
  purpose: z.literal(purpose),
  family: z.enum(['appointments', 'referrals']),
  issuedAt: z.int().nonnegative(),
  expiresAt: z.int().nonnegative(),
  binding: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  projection: projectionSchema,
});

type Envelope = z.infer<typeof envelope>;
export type SealedProjection = Envelope['projection'];
type Binding = {
  accountId: string;
  sessionId: string;
  establishmentId: string;
  readGeneration: string;
  exportGeneration: string;
};

function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    const fields = Object.entries(value).filter(([, entry]) => entry !== undefined);
    return (
      '{' +
      fields
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([key, entry]) => JSON.stringify(key) + ':' + canonical(entry))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value);
}

export function createReportSeal(hexKey: string) {
  const key = Buffer.from(hexKey, 'hex');
  function mac(data: Buffer) {
    return createHmac('sha256', key).update(data).digest();
  }
  function bind(family: string, binding: Binding) {
    return mac(Buffer.from(canonical(['HRA_REPORT_BINDING_V1', family, binding]))).toString(
      'base64url',
    );
  }
  return {
    issue(projection: unknown, binding: Binding, issuedAt: number): string {
      const parsed = projectionSchema.parse(projection);
      const data: Envelope = {
        family: parsed.family,
        projection: parsed,
        version: 1,
        purpose,
        issuedAt,
        expiresAt: issuedAt + ttl,
        binding: bind(parsed.family, binding),
      };
      const bytes = Buffer.from(canonical(data));
      const seal = bytes.toString('base64url') + '.' + mac(bytes).toString('base64url');
      if (seal.length > maxSealBytes) throw new Error('Report seal exceeds its size budget.');
      return seal;
    },
    verify(seal: string, family: string, binding: Binding, now: number) {
      if (seal.length > maxSealBytes || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(seal))
        return null;
      const [encoded, signature] = seal.split('.') as [string, string];
      const bytes = Buffer.from(encoded, 'base64url');
      const signed = Buffer.from(signature, 'base64url');
      if (
        bytes.toString('base64url') !== encoded ||
        signed.toString('base64url') !== signature ||
        !timingSafeEqual(signed, mac(bytes))
      )
        return null;
      try {
        const data = envelope.parse(JSON.parse(bytes.toString('utf8')));
        if (
          data.family !== family ||
          data.projection.family !== family ||
          data.issuedAt > now ||
          data.expiresAt !== data.issuedAt + ttl ||
          data.expiresAt <= now ||
          !timingSafeEqual(Buffer.from(data.binding), Buffer.from(bind(family, binding))) ||
          canonical(data) !== bytes.toString('utf8')
        )
          return null;
        return data;
      } catch {
        return null;
      }
    },
  };
}
