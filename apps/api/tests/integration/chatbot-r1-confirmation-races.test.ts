import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from 'pg';
import { expect, it } from 'vitest';
import {
  LAB_ORIGIN,
  createSpec012BookingFixture,
  startSpec012AiLab,
  type Spec012AiLab,
} from '../support/spec012-ai-lab.js';

async function withDraft(
  work: (input: {
    lab: Spec012AiLab;
    draft: { draftId: string; paramsSha256: string; summarySha256: string };
    headers: Record<string, string>;
    accountId: string;
  }) => Promise<void>,
) {
  const lab = await startSpec012AiLab({ tpmLimit: 50000, rpmLimit: 15 });
  try {
    const patient = await lab.createPatientSession('causal_r1');
    const fixture = await createSpec012BookingFixture(lab, patient);
    const headers = {
      origin: LAB_ORIGIN,
      cookie: patient.cookieHeader,
      'x-csrf-token': patient.csrfToken,
      'content-type': 'application/json',
      'idempotency-key': `causal-${randomUUID()}`,
    };
    const slots = await fetch(`${lab.api1Url}/api/v1/chatbot/turns`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        message: `Ver cupos de ${fixture.specialtyName} para ${fixture.date} modalidad PARTICULAR`,
      }),
    });
    expect(slots.status).toBe(200);
    const handle = (await slots.json()).authoritativeResult.items[0].opaqueHandle;
    const response = await fetch(`${lab.api1Url}/api/v1/chatbot/turns`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        message: 'Preparar borrador modalidad PARTICULAR',
        selectedOpaqueHandles: [handle],
      }),
    });
    expect(response.status).toBe(200);
    const draft = (await response.json()).pendingDraft;
    expect(draft.draftId).toBeTruthy();
    await work({ lab, draft, headers, accountId: patient.accountId });
  } finally {
    await lab.cleanup();
  }
}

it.each(['clear', 'logout', 'expiry', 'rbac-revocation'] as const)(
  'R1 causal barrier: %s commits while confirmation waits, then no domain write',
  async (fault) => {
    await withDraft(async ({ lab, draft, headers, accountId }) => {
      const control = new Client({ connectionString: lab.databaseUrl });
      await control.connect();
      let pending: Promise<Response> | undefined;
      try {
        await control.query('BEGIN');
        await control.query('SELECT pg_advisory_xact_lock(17007,0)');
        pending = fetch(`${lab.api2Url}/api/v1/chatbot/confirmations/${draft.draftId}`, {
          method: 'POST',
          headers,
          body: JSON.stringify({
            humanConfirmed: true,
            paramsSha256: draft.paramsSha256,
            summarySha256: draft.summarySha256,
          }),
        });
        const observed: { response?: Response } = {};
        void pending.then((response) => {
          observed.response = response;
        });
        const deadline = performance.now() + 5000;
        let blocked = false;
        while (performance.now() < deadline) {
          const result = await control.query(
            'SELECT 1 FROM pg_locks l WHERE l.database=(SELECT oid FROM pg_database WHERE datname=current_database()) AND l.locktype=$1 AND l.classid=17007 AND NOT l.granted',
            ['advisory'],
          );
          if (result.rowCount) {
            blocked = true;
            break;
          }
          await delay(10);
        }
        expect(
          blocked,
          observed.response
            ? await observed.response.clone().text()
            : 'Confirmation has not reached the SQL barrier',
        ).toBe(true);
        if (fault === 'clear' || fault === 'logout') {
          const result = await fetch(
            `${lab.api1Url}/api/v1${fault === 'clear' ? '/chatbot/session/clear' : '/auth/logout'}`,
            { method: 'POST', headers },
          );
          expect(result.status).toBe(204);
        } else if (fault === 'expiry') {
          // Expiry is a PostgreSQL fact, sampled on the same authority as confirmation.
          await lab.db.prisma.$executeRaw`UPDATE chatbot_action_drafts
            SET expires_at=clock_timestamp()-INTERVAL '1 second',
                created_at=clock_timestamp()-INTERVAL '301 seconds'
            WHERE id=${draft.draftId}::uuid`;
        } else {
          await lab.db.prisma.accountRole.deleteMany({ where: { accountId } });
        }
        await control.query('COMMIT');
        const response = await pending;
        expect(response.status).toBe(
          fault === 'logout' ? 401 : fault === 'rbac-revocation' ? 403 : 409,
        );
        expect(await lab.db.prisma.appointment.count()).toBe(0);
        expect(await lab.db.prisma.appointmentReceipt.count()).toBe(0);
        expect(
          (
            await lab.db.prisma.chatbotActionDraft.findUniqueOrThrow({
              where: { id: draft.draftId },
            })
          ).status,
        ).not.toBe('CONSUMED');
      } finally {
        await control.query('ROLLBACK');
        await pending;
        await control.end();
      }
    });
  },
  60_000,
);

it('R1 simultaneous confirmations on two Express replicas return one immutable receipt and create one appointment', async () => {
  await withDraft(async ({ lab, draft, headers }) => {
    const body = JSON.stringify({
      humanConfirmed: true,
      paramsSha256: draft.paramsSha256,
      summarySha256: draft.summarySha256,
    });
    const results = await Promise.all(
      [lab.api1Url, lab.api2Url].map((url) =>
        fetch(`${url}/api/v1/chatbot/confirmations/${draft.draftId}`, {
          method: 'POST',
          headers,
          body,
        }),
      ),
    );
    expect(results.map((response) => response.status)).toEqual([201, 201]);
    expect(await results[0]!.json()).toEqual(await results[1]!.json());
    expect(await lab.db.prisma.appointment.count()).toBe(1);
    expect(await lab.db.prisma.appointmentReceipt.count()).toBe(1);
  });
}, 60_000);

it('R1 consumed replay revalidates live hospital linkage before returning the immutable receipt', async () => {
  await withDraft(async ({ lab, draft, headers, accountId }) => {
    const confirm = () =>
      fetch(`${lab.api2Url}/api/v1/chatbot/confirmations/${draft.draftId}`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          humanConfirmed: true,
          paramsSha256: draft.paramsSha256,
          summarySha256: draft.summarySha256,
        }),
      });
    expect((await confirm()).status).toBe(201);
    const replacement = await lab.db.prisma.hospitalRecord.create({
      data: {
        syntheticDni: '90009002',
        hraHistoryCode: 'R1-RELINK',
        fullName: 'Synthetic replacement linkage',
        isSynthetic: true,
        dataSource: 'DEMO_SEED',
      },
    });
    await lab.db.prisma.accountHospitalLink.update({
      where: { accountId },
      data: { hospitalRecordId: replacement.id },
    });
    const replay = await confirm();
    expect(replay.status).toBe(404);
    expect(await replay.text()).not.toContain('ticketCode');
    expect(await lab.db.prisma.appointment.count()).toBe(1);
    expect(await lab.db.prisma.appointmentReceipt.count()).toBe(1);
  });
}, 60000);

it('R1 forced audit failure rolls back appointment, ticket, receipt and draft consumption together', async () => {
  await withDraft(async ({ lab, draft, headers }) => {
    await lab.db.prisma.$executeRawUnsafe(
      `CREATE FUNCTION r1_reject_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action='CHATBOT_ACTION_CONFIRMED' THEN RAISE EXCEPTION 'synthetic forced audit rollback'; END IF; RETURN NEW; END $$`,
    );
    await lab.db.prisma.$executeRawUnsafe(
      'CREATE TRIGGER r1_reject_audit BEFORE INSERT ON security_audit_logs FOR EACH ROW EXECUTE FUNCTION r1_reject_audit()',
    );
    const response = await fetch(`${lab.api2Url}/api/v1/chatbot/confirmations/${draft.draftId}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        humanConfirmed: true,
        paramsSha256: draft.paramsSha256,
        summarySha256: draft.summarySha256,
      }),
    });
    expect(response.status).toBe(500);
    expect(await lab.db.prisma.appointment.count()).toBe(0);
    expect(await lab.db.prisma.appointmentTicket.count()).toBe(0);
    expect(await lab.db.prisma.appointmentReceipt.count()).toBe(0);
    expect(
      (await lab.db.prisma.chatbotActionDraft.findUniqueOrThrow({ where: { id: draft.draftId } }))
        .status,
    ).toBe('PENDING');
  });
}, 60_000);

it('R1 two different patients compete for one real slot across two Express processes: one booking and one conflict', async () => {
  await withDraft(async ({ lab, draft, headers }) => {
    expect(lab.api1Pid).not.toBe(lab.api2Pid);
    expect(lab.api1Pid).not.toBe(process.pid);
    const second = await lab.createPatientSession('second_competitor');
    const record = await lab.db.prisma.hospitalRecord.create({
      data: {
        syntheticDni: '90009001',
        hraHistoryCode: 'R1-SECOND',
        fullName: 'Synthetic second competitor',
        isSynthetic: true,
        dataSource: 'DEMO_SEED',
      },
    });
    await lab.db.prisma
      .$executeRaw`INSERT INTO account_hospital_links(id,account_id,hospital_record_id,linked_by_account_id,reason,linked_at)
      VALUES(${randomUUID()}::uuid,${second.accountId}::uuid,${record.id}::uuid,${second.accountId}::uuid,'synthetic R1 competitor',clock_timestamp())`;
    await lab.db.prisma
      .$executeRaw`INSERT INTO appointment_demo_eligibility(id,patient_id,modality,decision,fixture_ref,valid_from,valid_until)
      VALUES(${randomUUID()}::uuid,${record.id}::uuid,'PARTICULAR','ELIGIBLE','R1-SECOND',clock_timestamp()-INTERVAL '1 day',clock_timestamp()+INTERVAL '30 days')`;
    const row = await lab.db.prisma.chatbotActionDraft.findUniqueOrThrow({
      where: { id: draft.draftId },
    });
    const slot = await lab.db.prisma.availabilitySlot.findUniqueOrThrow({
      where: { id: (row.paramsJson as { slotId: string }).slotId },
      include: { specialty: true },
    });
    const secondHeaders = {
      ...headers,
      cookie: second.cookieHeader,
      'x-csrf-token': second.csrfToken,
      'idempotency-key': `second-${randomUUID()}`,
    };
    const offer = await fetch(`${lab.api2Url}/api/v1/chatbot/turns`, {
      method: 'POST',
      headers: secondHeaders,
      body: JSON.stringify({
        message: `Ver cupos de ${slot.specialty.name} para ${slot.startsAt.toISOString().slice(0, 10)} modalidad PARTICULAR`,
      }),
    });
    const handle = (await offer.json()).authoritativeResult.items[0].opaqueHandle;
    const prepared = await fetch(`${lab.api2Url}/api/v1/chatbot/turns`, {
      method: 'POST',
      headers: secondHeaders,
      body: JSON.stringify({
        message: 'Preparar borrador modalidad PARTICULAR',
        selectedOpaqueHandles: [handle],
      }),
    });
    const secondDraft = (await prepared.json()).pendingDraft;
    const results = await Promise.all(
      [
        [lab.api1Url, draft, headers],
        [lab.api2Url, secondDraft, secondHeaders],
      ].map(async ([url, item, requestHeaders]) => {
        const target = item as typeof draft;
        return fetch(`${url}/api/v1/chatbot/confirmations/${target.draftId}`, {
          method: 'POST',
          headers: requestHeaders as typeof headers,
          body: JSON.stringify({
            humanConfirmed: true,
            paramsSha256: target.paramsSha256,
            summarySha256: target.summarySha256,
          }),
        });
      }),
    );
    expect(results.map((response) => response.status).sort()).toEqual([201, 409]);
    expect(await lab.db.prisma.appointment.count()).toBe(1);
    expect(await lab.db.prisma.appointmentTicket.count()).toBe(1);
    expect(await lab.db.prisma.appointmentReceipt.count()).toBe(1);
  });
}, 60_000);
