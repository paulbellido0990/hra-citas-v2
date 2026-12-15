import { chatbotContract } from '../support/chatbot-contract.js';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  LAB_ORIGIN,
  createSpec012BookingFixture,
  startSpec012AiLab,
  type LabSession,
  type Spec012AiLab,
} from '../support/spec012-ai-lab.js';

describe('T026/T031 — US3 UT-15, owner-only reads, non-reserving drafts, ACID confirmation, tampering, epoch clear & cancellation', () => {
  let lab: Spec012AiLab;
  let patientA: LabSession;
  let patientB: LabSession;
  let bookableSlotId = '';

  beforeAll(async () => {
    lab = await startSpec012AiLab({ initialBootAgoSeconds: 70 });
    patientA = await lab.createPatientSession('pac_us3_a');
    patientB = await lab.createPatientSession('pac_us3_b');

    bookableSlotId = (await createSpec012BookingFixture(lab, patientA)).slotId;
  }, 60_000);

  afterAll(async () => {
    if (lab) await lab.cleanup();
  }, 30_000);

  it('UT-15: draft_appointment creates a non-reserving draft with 0 appointments booked until explicit human confirmation', async () => {
    const beforeCount = await lab.db.prisma.appointment.count();

    // Query available slots -> get opaque handle
    const slotRow = await lab.db.prisma.availabilitySlot.findUniqueOrThrow({
      where: { id: bookableSlotId },
      include: { specialty: true },
    });
    const dateIso = slotRow.startsAt.toISOString().slice(0, 10);

    const slotsRes = await fetch(`${lab.api1Url}/api/v1/chatbot/turns`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: LAB_ORIGIN,
        cookie: patientA.cookieHeader,
        'x-csrf-token': patientA.csrfToken,
      },
      body: JSON.stringify({
        message: `Ver cupos de ${slotRow.specialty.name} para ${dateIso} modalidad PARTICULAR`,
        locale: 'es',
      }),
    });
    expect(slotsRes.status).toBe(200);
    const slotsBody = (await slotsRes.json()) as {
      authoritativeResult: {
        kind: string;
        items: Array<{ opaqueHandle: string; slotId: string }>;
      };
    };
    const apiResponse = await fetch(
      `${lab.api1Url}/api/v1/scheduling/availability?date=${dateIso}&specialtyId=${slotRow.specialtyId}&limit=20`,
      { headers: { cookie: patientA.cookieHeader } },
    );
    expect(apiResponse.status).toBe(200);
    const apiOffer = (await apiResponse.json()) as { items: Array<{ id: string }> };
    expect(slotsBody.authoritativeResult.items.map((slot) => slot.slotId)).toEqual(
      apiOffer.items.map((slot) => slot.id),
    );
    const found = slotsBody.authoritativeResult.items.find((s) => s.slotId === bookableSlotId);
    expect(found).toBeDefined();

    // Create booking draft via chatbot turn
    const draftRes = await fetch(`${lab.api2Url}/api/v1/chatbot/turns`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: LAB_ORIGIN,
        cookie: patientA.cookieHeader,
        'x-csrf-token': patientA.csrfToken,
      },
      body: JSON.stringify({
        message: 'Preparar borrador de reserva modalidad PARTICULAR',
        locale: 'es',
        selectedOpaqueHandles: [found!.opaqueHandle],
      }),
    });
    expect(draftRes.status).toBe(200);
    const draftBody = (await draftRes.json()) as {
      pendingDraft: {
        draftId: string;
        operationType: string;
        paramsSha256: string;
        summarySha256: string;
        doesNotReserveSlotNotice: string;
        summary: { establishmentName: string; fictionalTariffNotice: string };
      };
    };
    expect(draftBody.pendingDraft).toBeTruthy();
    expect(draftBody.pendingDraft.operationType).toBe('CONFIRM_APPOINTMENT');
    expect(draftBody.pendingDraft.doesNotReserveSlotNotice).toMatch(/NO crea la cita/i);
    expect(draftBody.pendingDraft.summary.establishmentName).toBeTruthy();
    expect(draftBody.pendingDraft.summary.fictionalTariffNotice).toBeTruthy();

    // UT-15 core invariant: 0 bookings created before explicit human confirmation!
    expect(await lab.db.prisma.appointment.count()).toBe(beforeCount);

    // Third-party patientB attempting to confirm patientA's draft -> 403 FORBIDDEN
    const crossConfirm = await fetch(
      `${lab.api1Url}/api/v1/chatbot/confirmations/${draftBody.pendingDraft.draftId}`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: LAB_ORIGIN,
          cookie: patientB.cookieHeader,
          'x-csrf-token': patientB.csrfToken,
          'idempotency-key': `cross-actor-${randomUUID()}`,
        },
        body: JSON.stringify({
          humanConfirmed: true,
          paramsSha256: draftBody.pendingDraft.paramsSha256,
          summarySha256: draftBody.pendingDraft.summarySha256,
        }),
      },
    );
    expect(crossConfirm.status).toBe(403);
    expect(await lab.db.prisma.appointment.count()).toBe(beforeCount);

    // Tampered paramsSha256 -> 409 DRAFT_PARAMS_MISMATCH
    const tampered = await fetch(
      `${lab.api1Url}/api/v1/chatbot/confirmations/${draftBody.pendingDraft.draftId}`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: LAB_ORIGIN,
          cookie: patientA.cookieHeader,
          'x-csrf-token': patientA.csrfToken,
          'idempotency-key': `tamper-${randomUUID()}`,
        },
        body: JSON.stringify({
          humanConfirmed: true,
          paramsSha256: '0'.repeat(64),
          summarySha256: draftBody.pendingDraft.summarySha256,
        }),
      },
    );
    expect(tampered.status).toBe(409);

    // Valid explicit human confirmation -> 201 + mandatory ticketCode + ACID single consumption
    const idemKey = `confirm-book-${randomUUID()}`;
    const confirmRes = await fetch(
      `${lab.api1Url}/api/v1/chatbot/confirmations/${draftBody.pendingDraft.draftId}`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: LAB_ORIGIN,
          cookie: patientA.cookieHeader,
          'x-csrf-token': patientA.csrfToken,
          'idempotency-key': idemKey,
        },
        body: JSON.stringify({
          humanConfirmed: true,
          paramsSha256: draftBody.pendingDraft.paramsSha256,
          summarySha256: draftBody.pendingDraft.summarySha256,
        }),
      },
    );
    const confirmText = await confirmRes.text();
    expect(confirmRes.status, confirmText).toBe(201);
    const confirmed = JSON.parse(confirmText) as {
      operationType: string;
      authoritativeStatus: string;
      appointmentId: string;
      ticketCode: string;
    };
    expect(chatbotContract('ConfirmedBookingResponse')(confirmed)).toBe(true);
    expect(confirmed.operationType).toBe('CONFIRM_APPOINTMENT');
    expect(confirmed.authoritativeStatus).toBe('CONFIRMED');
    expect(confirmed.ticketCode).toBeTruthy();
    const actualTicket = await lab.db.prisma.appointmentTicket.findUnique({
      where: { id: confirmed.ticketCode },
    });
    expect(actualTicket).not.toBeNull();

    // Verify params_json purged to NULL on CONSUMED draft
    const consumedRow = await lab.db.prisma.chatbotActionDraft.findUniqueOrThrow({
      where: { id: draftBody.pendingDraft.draftId },
    });
    expect(consumedRow.status).toBe('CONSUMED');
    expect(consumedRow.paramsJson).toBeNull();

    // Idempotent replay with same key & hashes -> 201 + Idempotency-Replayed: true (no duplicate booking)
    const replayRes = await fetch(
      `${lab.api2Url}/api/v1/chatbot/confirmations/${draftBody.pendingDraft.draftId}`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: LAB_ORIGIN,
          cookie: patientA.cookieHeader,
          'x-csrf-token': patientA.csrfToken,
          'idempotency-key': idemKey,
        },
        body: JSON.stringify({
          humanConfirmed: true,
          paramsSha256: draftBody.pendingDraft.paramsSha256,
          summarySha256: draftBody.pendingDraft.summarySha256,
        }),
      },
    );
    expect(replayRes.status).toBe(201);
    expect(replayRes.headers.get('idempotency-replayed')).toBe('true');
    expect(await replayRes.json()).toEqual(confirmed);
    expect(await lab.db.prisma.appointment.count()).toBe(beforeCount + 1);

    // Owner reads own appointments via chatbot -> gets appt_<8hex>, creates cancel draft & confirms 200
    const myApptsRes = await fetch(`${lab.api1Url}/api/v1/chatbot/turns`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: LAB_ORIGIN,
        cookie: patientA.cookieHeader,
        'x-csrf-token': patientA.csrfToken,
      },
      body: JSON.stringify({ message: 'Ver mis citas propias', locale: 'es' }),
    });
    expect(myApptsRes.status).toBe(200);
    const myAppts = (await myApptsRes.json()) as {
      authoritativeResult: {
        items: Array<{ opaqueHandle: string; appointmentId: string; cancellable: boolean }>;
      };
    };
    const apptItem = myAppts.authoritativeResult.items.find(
      (a) => a.appointmentId === confirmed.appointmentId,
    );
    expect(apptItem).toBeDefined();
    expect(apptItem!.cancellable).toBe(true);

    // UI-initiated cancellation draft
    const cancelDraftRes = await fetch(`${lab.api1Url}/api/v1/chatbot/drafts/cancel-appointment`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: LAB_ORIGIN,
        cookie: patientA.cookieHeader,
        'x-csrf-token': patientA.csrfToken,
      },
      body: JSON.stringify({ appointmentOpaqueHandle: apptItem!.opaqueHandle }),
    });
    expect(cancelDraftRes.status).toBe(201);
    const cancelDraft = (await cancelDraftRes.json()) as {
      draftId: string;
      paramsSha256: string;
      summarySha256: string;
    };

    expect(chatbotContract('PendingCancelDraft')(cancelDraft)).toBe(true);

    // Confirm cancellation -> 200 CANCELLED
    const cancelConfirm = await fetch(
      `${lab.api2Url}/api/v1/chatbot/confirmations/${cancelDraft.draftId}`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: LAB_ORIGIN,
          cookie: patientA.cookieHeader,
          'x-csrf-token': patientA.csrfToken,
          'idempotency-key': `confirm-cancel-${randomUUID()}`,
        },
        body: JSON.stringify({
          humanConfirmed: true,
          paramsSha256: cancelDraft.paramsSha256,
          summarySha256: cancelDraft.summarySha256,
        }),
      },
    );
    expect(cancelConfirm.status).toBe(200);
    const cancelledBody = (await cancelConfirm.json()) as { authoritativeStatus: string };
    expect(chatbotContract('ConfirmedCancellationResponse')(cancelledBody)).toBe(true);
    expect(cancelledBody.authoritativeStatus).toBe('CANCELLED');
    const replayOptions = {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: LAB_ORIGIN,
        cookie: patientA.cookieHeader,
        'x-csrf-token': patientA.csrfToken,
        'idempotency-key': idemKey,
      },
      body: JSON.stringify({
        humanConfirmed: true,
        paramsSha256: draftBody.pendingDraft.paramsSha256,
        summarySha256: draftBody.pendingDraft.summarySha256,
      }),
    };
    const replayAfterCancellation = await fetch(
      `${lab.api2Url}/api/v1/chatbot/confirmations/${draftBody.pendingDraft.draftId}`,
      replayOptions,
    );
    expect(replayAfterCancellation.status).toBe(201);
    expect(await replayAfterCancellation.json()).toEqual(confirmed);
    await fetch(`${lab.api1Url}/api/v1/chatbot/session/clear`, {
      method: 'POST',
      headers: replayOptions.headers,
    });
    const replayAfterClear = await fetch(
      `${lab.api2Url}/api/v1/chatbot/confirmations/${draftBody.pendingDraft.draftId}`,
      replayOptions,
    );
    expect(replayAfterClear.status).toBe(409);
    expect((await replayAfterClear.json()).code).toBe('DRAFT_INVALIDATED');
  });

  it('invalidates PENDING drafts and opaque handles immediately on POST /chatbot/session/clear', async () => {
    const clearRes = await fetch(`${lab.api1Url}/api/v1/chatbot/session/clear`, {
      method: 'POST',
      headers: {
        origin: LAB_ORIGIN,
        cookie: patientA.cookieHeader,
        'x-csrf-token': patientA.csrfToken,
      },
    });
    expect(clearRes.status).toBe(204);
    expect(clearRes.headers.get('cache-control')).toBe('no-store');
    const remainingHandles = await lab.db.prisma.chatbotOpaqueHandle.count({
      where: { actorAccountId: patientA.accountId },
    });
    expect(remainingHandles).toBe(0);
  });
});
