import type { publishedAppointmentFixture } from './appointments-fixture.js';

export async function provisionNormalOffer(
  setup: Awaited<ReturnType<typeof publishedAppointmentFixture>>,
) {
  const { admission, patient, app } = setup;
  const prisma = app.services.db.prisma;
  const rooms = await prisma.consultationRoom.findMany({
    where: { isActive: true },
    orderBy: { code: 'asc' },
  });
  const days = Array.from({ length: 30 }, (_, i) => new Date(Date.UTC(2026, 11, 1 + i)))
    .filter((date) => date.getUTCDay() !== 0)
    .map((date) => date.toISOString().slice(0, 10));
  const route = '/admin/scheduling';
  for (const [index, room] of rooms.entries()) {
    const physician = (
      await admission
        .send('post', route + '/physicians', {
          code: 'MED-SYN-LOAD-' + index,
          displayName: 'Medico sintetico carga ' + index,
          specialtyIds: [room.specialtyId],
        })
        .expect(201)
    ).body;
    const shifts = [
      { shiftCode: 'AM', startLocal: '08:00', endLocal: '12:00', capacity: 12 },
      { shiftCode: 'PM', startLocal: '14:00', endLocal: '17:00', capacity: 9 },
    ];
    // CONS-101 already hosts the small fixture on the first morning.
    const firstDay = rooms[0]?.id === room.id ? days.slice(1) : days;
    await admission
      .send('put', route + '/physicians/' + physician.id + '/availability', {
        expectedVersion: physician.version,
        reasonCode: 'SCHEDULE_CORRECTION',
        windows: firstDay.flatMap((date) =>
          shifts.map(({ startLocal, endLocal }) => ({ date, startLocal, endLocal })),
        ),
      })
      .expect(200);
    for (const date of firstDay) {
      for (const shift of shifts) {
        const draft = (
          await admission
            .send('post', route + '/schedules', {
              ...shift,
              date,
              physicianId: physician.id,
              specialtyId: room.specialtyId,
              roomId: room.id,
            })
            .expect(201)
        ).body;
        await admission
          .send('post', route + '/schedules/' + draft.id + '/publish', {
            expectedVersion: draft.version,
            reasonCode: 'SCHEDULE_CORRECTION',
          })
          .expect(200);
      }
    }
  }
  const slots: string[] = [];
  for (const date of days) {
    const offer = (
      await patient.get('/scheduling/availability?date=' + date + '&limit=100').expect(200)
    ).body;
    if (offer.nextCursor || offer.items.length !== offer.total || offer.total >= 100) {
      throw new Error(
        'Normal fixture must provide a complete page per date and fewer participants per day.',
      );
    }
    slots.push(...offer.items.map((item: { id: string }) => item.id));
  }
  if (slots.length < 1480 || new Set(slots).size !== slots.length)
    throw new Error('Insufficient distinct slots.');
  return slots;
}
