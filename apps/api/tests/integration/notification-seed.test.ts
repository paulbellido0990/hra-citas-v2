import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedSyntheticData } from '../../prisma/seeds/synthetic.seed.js';
import { createAppointmentsTestDatabase } from './appointments-fixture.js';

describe('SPEC-007 safe seed (T008/T009)', () => {
  let f: Awaited<ReturnType<typeof createAppointmentsTestDatabase>>;
  beforeAll(async () => {
    f = await createAppointmentsTestDatabase();
    f.deploy();
    await seedSyntheticData(f.db.prisma);
  }, 60_000);
  afterAll(async () => {
    await f?.dispose();
  });

  it('starts disabled, creates no accounts, scopes, consent or retrospective work', async () => {
    expect(await f.db.prisma.notificationMechanismState.findMany()).toEqual([
      { id: 1, enabled: false, activatedFrom: null, codeContractVersion: expect.any(String) },
    ]);
    expect(await f.db.prisma.digitalAccount.count()).toBe(0);
    expect(await f.db.prisma.notificationScope.count()).toBe(0);
    expect(await f.db.prisma.patientNotificationConsent.count()).toBe(0);
    expect(await f.db.prisma.notificationSourceSnapshot.count()).toBe(0);
    expect(await f.db.prisma.administrativeNotification.count()).toBe(0);
  });

  it('registers action permissions for admission without granting operational scope or security inheritance', async () => {
    const permissions = await f.db.prisma.permission.findMany({
      where: { resource: 'administrative_notification' },
      orderBy: { action: 'asc' },
    });
    expect(permissions.map((p) => p.action)).toEqual(['read_work', 'recover']);
    for (const p of permissions) {
      const grants = await f.db.prisma.rolePermission.findMany({
        where: { permissionId: p.id },
        include: { role: true },
      });
      expect(grants.map((g) => g.role.code)).toEqual(['ADMISION_HRA']);
    }
  });

  it('preserves revoked scopes and mechanism watermark across two seed runs', async () => {
    const account = await f.db.prisma.digitalAccount.create({
      data: {
        email: 'seed-check@synthetic.hra.local',
        passwordHash: 'synthetic-fixture',
        status: 'ACTIVE',
      },
    });
    const establishment = await f.db.prisma.hraEstablishment.findFirstOrThrow();
    const revokedAt = new Date('2026-12-01T12:00:00Z');
    await f.db.prisma.notificationScope.create({
      data: {
        accountId: account.id,
        establishmentId: establishment.id,
        action: 'recover',
        revokedAt,
      },
    });
    const before = await f.db.prisma.notificationMechanismState.update({
      where: { id: 1 },
      data: { activatedFrom: new Date('2026-11-30T00:00:00Z') },
    });
    await seedSyntheticData(f.db.prisma);
    await seedSyntheticData(f.db.prisma);
    expect(await f.db.prisma.notificationScope.findMany()).toEqual([
      { accountId: account.id, establishmentId: establishment.id, action: 'recover', revokedAt },
    ]);
    expect(
      await f.db.prisma.notificationMechanismState.findUniqueOrThrow({ where: { id: 1 } }),
    ).toEqual(before);
    expect(await f.db.prisma.digitalAccount.count()).toBe(1);
  });
});
