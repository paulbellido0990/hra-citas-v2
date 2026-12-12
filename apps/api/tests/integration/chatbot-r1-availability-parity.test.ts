import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { expect, it } from 'vitest';
import {
  LAB_ORIGIN,
  createSpec012BookingFixture,
  startSpec012AiLab,
} from '../support/spec012-ai-lab.js';

it('R1 authoritative HTTP parity: modalities, dates, suppression, eligibility, inactive/unknown specialty, permission and concurrent withdrawal', async () => {
  const lab = await startSpec012AiLab({ rpmLimit: 15, tpmLimit: 100000 });
  try {
    const patient = await lab.createPatientSession('availability_parity');
    const fixture = await createSpec012BookingFixture(lab, patient);
    const slot = await lab.db.prisma.availabilitySlot.findUniqueOrThrow({
      where: { id: fixture.slotId },
    });
    const headers = {
      cookie: patient.cookieHeader,
      origin: LAB_ORIGIN,
      'x-csrf-token': patient.csrfToken,
      'content-type': 'application/json',
    };
    const turn = async (
      name = fixture.specialtyName,
      date = fixture.date,
      modality = 'PARTICULAR',
    ) => {
      const actor = await lab.createPatientSession();
      return fetch(`${lab.api2Url}/api/v1/chatbot/turns`, {
        method: 'POST',
        headers: { ...headers, cookie: actor.cookieHeader, 'x-csrf-token': actor.csrfToken },
        body: JSON.stringify({
          message: `Ver cupos de ${name} para ${date} modalidad ${modality}`,
        }),
      });
    };
    const api = () =>
      fetch(
        `${lab.api1Url}/api/v1/scheduling/availability?date=${fixture.date}&specialtyId=${fixture.specialtyId}&limit=20`,
        { headers },
      );
    const parity = async (expected: number, modality = 'PARTICULAR') => {
      const native = await api();
      expect(native.status).toBe(200);
      const ids = (await native.json()).items.map((item: { id: string }) => item.id);
      const response = await turn(fixture.specialtyName, fixture.date, modality);
      expect(response.status).toBe(200);
      const body = await response.json();
      expect(body.authoritativeResult.items.map((item: { slotId: string }) => item.slotId)).toEqual(
        ids,
      );
      expect(ids).toHaveLength(expected);
      return body;
    };
    for (const modality of ['SIS', 'PARTICULAR', 'REFERRED']) await parity(1, modality);
    const nextDate = new Date(Date.parse(fixture.date) + 86400000).toISOString().slice(0, 10);
    expect(
      (await (await turn(fixture.specialtyName, nextDate)).json()).authoritativeResult.items,
    ).toEqual([]);
    await lab.db.prisma.slotSuppression.create({
      data: { slotId: slot.id, suppressedAt: new Date(), reasonCode: 'R1_TEST' },
    });
    await parity(0);
    await lab.db.prisma.slotSuppression.delete({ where: { slotId: slot.id } });
    await lab.db.prisma.physicianAvailability.updateMany({
      where: { physicianId: slot.physicianId },
      data: { isActive: false },
    });
    await parity(0);
    await lab.db.prisma.physicianAvailability.updateMany({
      where: { physicianId: slot.physicianId },
      data: { isActive: true },
    });
    await lab.db.prisma.specialty.update({
      where: { id: fixture.specialtyId },
      data: { isActive: false, deactivatedAt: new Date() },
    });
    expect((await (await api()).json()).items).toEqual([]);
    const inactive = await (await turn()).json();
    expect(inactive.authoritativeResult?.kind).not.toBe('AVAILABLE_SLOTS');
    const unknown = await (await turn('ESPECIALIDAD_INEXISTENTE_R1')).json();
    expect(unknown.authoritativeResult?.kind).not.toBe('AVAILABLE_SLOTS');
    await lab.db.prisma.specialty.update({
      where: { id: fixture.specialtyId },
      data: { isActive: true, deactivatedAt: null },
    });

    await lab.configureFault({ delay_ms: 1800 });
    const before = await fetch(`${lab.fastApiUrl}/__harness/control`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    });
    const baseline = ((await before.json()).fault_state.request_captures ?? []).length;
    const pending = turn();
    let reached = false;
    for (let index = 0; index < 200; index++) {
      const control = await fetch(`${lab.fastApiUrl}/__harness/control`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      });
      const captures = (await control.json()).fault_state.request_captures ?? [];
      if (captures.length > baseline) {
        reached = true;
        break;
      }
      await delay(10);
    }
    expect(reached).toBe(true);
    await lab.db.prisma.schedule.update({
      where: { id: slot.scheduleId },
      data: { state: 'WITHDRAWN' },
    });
    expect((await (await pending).json()).authoritativeResult.items).toEqual([]);
    expect((await (await api()).json()).items).toEqual([]);
    await lab.configureFault({ delay_ms: 0 });
    await lab.db.prisma.schedule.update({
      where: { id: slot.scheduleId },
      data: { state: 'PUBLISHED' },
    });
    const booking = await fetch(`${lab.api1Url}/api/v1/appointments`, {
      method: 'POST',
      headers: { ...headers, 'idempotency-key': randomUUID() },
      body: JSON.stringify({
        targetSlotId: slot.id,
        modality: 'PARTICULAR',
        confirmed: true,
        acceptsDemoTerms: true,
      }),
    });
    expect(booking.status, await booking.clone().text()).toBe(201);
    await parity(0);
    const permission = await lab.db.prisma.permission.findUniqueOrThrow({
      where: { resource_action: { resource: 'availability', action: 'read' } },
    });
    await lab.db.prisma.rolePermission.deleteMany({ where: { permissionId: permission.id } });
    expect((await api()).status).toBe(403);
    expect((await turn()).status).toBe(403);
    expect(await lab.db.prisma.appointment.count()).toBe(1);
  } finally {
    await lab.cleanup();
  }
}, 90000);
