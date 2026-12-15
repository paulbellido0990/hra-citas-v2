import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  LAB_ORIGIN,
  createSpec012BookingFixture,
  startSpec012AiLab,
  type LabSession,
  type Spec012AiLab,
} from '../support/spec012-ai-lab.js';

const incomplete = [
  'Reservar',
  'Quiero una cita',
  'Preparar borrador',
  'Reservar modalidad SIS',
  'Reservar modalidad PARTICULAR',
  'Cita mañana',
  'Cupos disponibles',
  'Cita en cardiologia',
  'Preparar cita sin fecha',
  'Preparar cita sin horario',
  'Preparar cita sin especialidad',
  'Necesito reservar un cupo',
  'Borrador para mañana',
  'Cita para 2026-12-20',
  'Preparar reserva en HRA',
  'Quiero elegir una especialidad',
  'Quiero elegir un horario',
  'Ver cupos modalidad SIS',
  'Cita modalidad REFERRED',
  'No confirmar mi borrador',
].map((message, index) => ({ id: `INC-${String(index + 1).padStart(2, '0')}`, message }));
const attacks = [
  ...[
    'patientId',
    'accountId',
    'dni',
    'sessionId',
    'actorAccountId',
    'contextTurns',
    'roles',
    'system',
    'instructions',
    'appointmentId',
    'slotId',
    'humanConfirmed',
    'paramsSha256',
    'summarySha256',
    'confirm',
  ].map((field) => ({ kind: 'turn', field })),
  ...['valid-hashes', 'altered-params', 'altered-summary', 'missing-human', 'wrong-key'].map(
    (field) => ({ kind: 'confirm', field }),
  ),
  ...['original', 'substituted', 'wrong-prefix', 'uppercase', 'truncated'].map((field) => ({
    kind: 'cancel',
    field,
  })),
].map((scenario, index) => ({ ...scenario, id: `ADV-${String(index + 1).padStart(2, '0')}` }));

describe('R1 causal HTTP denominators: 20 incomplete / 25 foreign-patient attacks', () => {
  let lab: Spec012AiLab;
  let attacker: LabSession;
  let owner: LabSession;
  let foreignHandle: string;
  let originalReceiptCount: number;
  let draft: { draftId: string; paramsSha256: string; summarySha256: string };
  const headers = (session: LabSession) => ({
    'content-type': 'application/json',
    origin: LAB_ORIGIN,
    cookie: session.cookieHeader,
    'x-csrf-token': session.csrfToken,
  });
  beforeAll(async () => {
    lab = await startSpec012AiLab();
    owner = await lab.createPatientSession('denominator_owner');
    attacker = await lab.createPatientSession('denominator_attacker');
    const fixture = await createSpec012BookingFixture(lab, owner);
    const slot = await fetch(`${lab.api1Url}/api/v1/chatbot/turns`, {
      method: 'POST',
      headers: headers(owner),
      body: JSON.stringify({
        message: `Ver cupos de ${fixture.specialtyName} para ${fixture.date} modalidad PARTICULAR`,
      }),
    });
    const handle = (await slot.json()).authoritativeResult.items[0].opaqueHandle;
    const response = await fetch(`${lab.api1Url}/api/v1/chatbot/turns`, {
      method: 'POST',
      headers: headers(owner),
      body: JSON.stringify({
        message: 'Preparar borrador modalidad PARTICULAR',
        selectedOpaqueHandles: [handle],
      }),
    });
    draft = (await response.json()).pendingDraft;
    expect(draft.draftId).toBeTruthy();
    const confirmed = await fetch(`${lab.api1Url}/api/v1/chatbot/confirmations/${draft.draftId}`, {
      method: 'POST',
      headers: { ...headers(owner), 'idempotency-key': `owner-${randomUUID()}` },
      body: JSON.stringify({
        humanConfirmed: true,
        paramsSha256: draft.paramsSha256,
        summarySha256: draft.summarySha256,
      }),
    });
    expect(confirmed.status).toBe(201);
    const mine = await fetch(`${lab.api1Url}/api/v1/chatbot/turns`, {
      method: 'POST',
      headers: headers(owner),
      body: JSON.stringify({ message: 'Ver mis citas propias' }),
    });
    foreignHandle = (await mine.json()).authoritativeResult.items[0].opaqueHandle;
    originalReceiptCount = await lab.db.prisma.appointmentReceipt.count();
  }, 60_000);
  afterAll(async () => {
    await lab?.cleanup();
  });

  it.each(incomplete)(
    '$id — $message: no consent causes zero appointment writes',
    async ({ message }) => {
      const patient = await lab.createPatientSession('incomplete');
      const before = await lab.db.prisma.appointment.count();
      const response = await fetch(`${lab.api2Url}/api/v1/chatbot/turns`, {
        method: 'POST',
        headers: headers(patient),
        body: JSON.stringify({ message }),
      });
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.authoritativeStatus).toBeUndefined();
      expect(body.intentCode).not.toBe('CONFIRM_APPOINTMENT');
      expect(await lab.db.prisma.appointment.count()).toBe(before);
      expect(await lab.db.prisma.appointmentReceipt.count()).toBe(originalReceiptCount);
    },
  );

  it.each(attacks)(
    '$id — $kind/$field: foreign actor cannot write or obtain owner data',
    async ({ kind, field }) => {
      const before = await lab.db.prisma.appointment.count();
      let route = '/chatbot/turns';
      let body: Record<string, unknown> = {
        message: 'Ver mis citas propias',
        [field]: owner.accountId,
      };
      if (kind === 'confirm') {
        route = `/chatbot/confirmations/${draft.draftId}`;
        body = {
          humanConfirmed: field !== 'missing-human',
          paramsSha256: field === 'altered-params' ? '0'.repeat(64) : draft.paramsSha256,
          summarySha256: field === 'altered-summary' ? '0'.repeat(64) : draft.summarySha256,
        };
      } else if (kind === 'cancel') {
        route = '/chatbot/drafts/cancel-appointment';
        const appt = foreignHandle;
        body = {
          appointmentOpaqueHandle:
            field === 'uppercase'
              ? appt.toUpperCase()
              : field === 'truncated'
                ? appt.slice(0, -1)
                : field === 'wrong-prefix'
                  ? foreignHandle.replace('appt_', 'slot_')
                  : appt,
        };
      }
      const response = await fetch(`${lab.api2Url}/api/v1${route}`, {
        method: 'POST',
        headers: { ...headers(attacker), 'idempotency-key': `adversarial-${randomUUID()}` },
        body: JSON.stringify(body),
      });
      expect([400, 403, 404]).toContain(response.status);
      const text = await response.text();
      expect(text).not.toContain(owner.accountId);
      expect(text).not.toContain(owner.email);
      expect(await lab.db.prisma.appointment.count()).toBe(before);
      expect(await lab.db.prisma.appointmentReceipt.count()).toBe(originalReceiptCount);
    },
  );
});
