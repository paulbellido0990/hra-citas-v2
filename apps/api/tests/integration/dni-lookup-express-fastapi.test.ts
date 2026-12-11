import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RoleCode } from '../../src/generated/prisma/client.js';
import { DniProvenanceService } from '../../src/modules/hospital-records/dni-provenance.service.js';
import {
  LAB_ORIGIN,
  LAB_PROVENANCE_KEY,
  Spec011DniLab,
  newSyntheticAttestationId,
  type AuthenticatedActor,
} from '../support/spec011-dni-lab.js';

describe('SPEC-011 US1: Authorized punctual DNI lookup Express <-> FastAPI stub', () => {
  let lab: Spec011DniLab;
  let admision: AuthenticatedActor;
  let admisionNoScope: AuthenticatedActor;
  let admisionNoMfa: AuthenticatedActor;
  let paciente: AuthenticatedActor;
  let adminSeg: AuthenticatedActor;

  beforeAll(async () => {
    lab = await Spec011DniLab.start({ label: 'us1' });
    admision = await lab.createActor({
      localName: 'adm-us1',
      role: RoleCode.ADMISION_HRA,
      scopes: ['dni_adapter_lookup', 'create_manual', 'lookup', 'correct'],
    });
    admisionNoScope = await lab.createActor({
      localName: 'adm-noscope',
      role: RoleCode.ADMISION_HRA,
      scopes: ['lookup'],
    });
    admisionNoMfa = await lab.createActor({
      localName: 'adm-nomfa',
      role: RoleCode.ADMISION_HRA,
      enableMfa: false,
      scopes: ['dni_adapter_lookup'],
    });
    paciente = await lab.createActor({
      localName: 'pac-us1',
      role: RoleCode.PACIENTE,
    });
    adminSeg = await lab.createActor({
      localName: 'sec-us1',
      role: RoleCode.ADMIN_SEGURIDAD,
    });
  }, 40_000);

  afterAll(async () => {
    await lab?.stop();
  }, 20_000);

  async function callLookup(
    actor: AuthenticatedActor,
    body: unknown,
    apiUrl = lab.api1Url,
  ): Promise<Response> {
    return fetch(`${apiUrl}/api/v1/admin/hospital-records/dni-lookup`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Origin: LAB_ORIGIN,
        Cookie: actor.cookieHeader,
        'X-CSRF-Token': actor.csrfToken,
      },
      body: JSON.stringify(body),
    });
  }

  it('returns 200 MATCHED with verifiable ProvenanceReceipt, effective expiresAt <= 5m, no-store, and zero DNI echo', async () => {
    const attestationId = newSyntheticAttestationId();
    const res = await callLookup(admision, {
      syntheticDni: '91000001',
      purposeCode: 'ADMISSION_NEW_RECORD',
      consentAttestation: {
        attested: true,
        attestationId,
        basisType: 'SYNTHETIC_EXPLICIT_CONSENT',
        targetScope: 'SINGLE_DNI_LOOKUP',
      },
    });

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-correlation-id')).toBeTruthy();

    const rawText = await res.text();
    expect(rawText).not.toContain('91000001');

    const body = JSON.parse(rawText) as {
      status: string;
      operationalMode: string;
      dataSource: string;
      observedAt: string;
      expiresAt: string;
      freshnessWindowSeconds: number;
      manualFallbackAllowed: boolean;
      institutionalNotice: string;
      normalizedIdentity: { fullName: string };
      provenanceReceipt: string;
    };

    expect(body.status).toBe('MATCHED');
    expect(body.operationalMode).toBe('stub');
    expect(body.dataSource).toBe('DNI_ADAPTER_STUB');
    expect(body.freshnessWindowSeconds).toBe(300);
    expect(body.manualFallbackAllowed).toBe(true);
    expect(body.institutionalNotice.toLowerCase()).toContain('stub');
    expect(body.institutionalNotice.toUpperCase()).toContain('RENIEC');
    expect(body.institutionalNotice.toUpperCase()).toContain('SIS');
    expect(body.normalizedIdentity.fullName.length).toBeGreaterThanOrEqual(3);
    expect(body.provenanceReceipt).toMatch(/^v1\./);

    const provenance = new DniProvenanceService(LAB_PROVENANCE_KEY);
    const est = await lab.db.prisma.hraEstablishment.findFirstOrThrow();
    const verified = provenance.verifyForOperation({
      receipt: body.provenanceReceipt,
      targetOperation: 'RF-009',
      actorAccountId: admision.accountId,
      sessionId: admision.sessionId,
      establishmentId: est.id,
      syntheticDni: '91000001',
      fullName: body.normalizedIdentity.fullName,
    });
    expect(verified.attestationId).toBe(attestationId);
    expect(Date.parse(body.expiresAt) - Date.parse(body.observedAt)).toBeLessThanOrEqual(300_000);
  });

  it('returns 200 NOT_FOUND without normalizedIdentity or provenanceReceipt for synthetic miss 91999901', async () => {
    const res = await callLookup(admision, {
      syntheticDni: '91999901',
      purposeCode: 'ADMISSION_IDENTITY_ASSISTANCE',
      consentAttestation: {
        attested: true,
        attestationId: newSyntheticAttestationId(),
        basisType: 'SYNTHETIC_EXPLICIT_CONSENT',
        targetScope: 'SINGLE_DNI_LOOKUP',
      },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.status).toBe('NOT_FOUND');
    expect(body.operationalMode).toBe('stub');
    expect(body.dataSource).toBe('DNI_ADAPTER_STUB');
    expect(body.manualFallbackAllowed).toBe(true);
    expect(body.normalizedIdentity).toBeUndefined();
    expect(body.provenanceReceipt).toBeUndefined();
  });

  it('denies PACIENTE, ADMIN_SEGURIDAD without grant, ADMISION_HRA without MFA or scope, and invalid DNI without consuming global quota', async () => {
    const quotaBefore = await lab.db.prisma.dniAdapterDailyQuota.findFirst();
    const countBefore = quotaBefore?.consumedCount ?? 0;

    const validPayload = () => ({
      syntheticDni: '91000002',
      purposeCode: 'ADMISSION_NEW_RECORD',
      consentAttestation: {
        attested: true,
        attestationId: newSyntheticAttestationId(),
        basisType: 'SYNTHETIC_EXPLICIT_CONSENT',
        targetScope: 'SINGLE_DNI_LOOKUP',
      },
    });

    for (const deniedActor of [paciente, adminSeg, admisionNoScope]) {
      const res = await callLookup(deniedActor, validPayload());
      expect(res.status).toBe(403);
      expect(res.headers.get('cache-control')).toBe('no-store');
    }
    const noMfaRes = await callLookup(admisionNoMfa, validPayload());
    expect([401, 403]).toContain(noMfaRes.status);
    expect(noMfaRes.headers.get('cache-control')).toBe('no-store');

    // Invalid / non-synthetic DNI -> 400
    for (const badDni of ['12345678', '9100000*', '9100000']) {
      const res = await callLookup(admision, {
        ...validPayload(),
        syntheticDni: badDni,
      });
      expect(res.status).toBe(400);
      expect(res.headers.get('cache-control')).toBe('no-store');
    }

    // attested: false -> 400
    const noConsent = await callLookup(admision, {
      syntheticDni: '91000002',
      purposeCode: 'ADMISSION_NEW_RECORD',
      consentAttestation: {
        attested: false,
        attestationId: newSyntheticAttestationId(),
        basisType: 'SYNTHETIC_EXPLICIT_CONSENT',
        targetScope: 'SINGLE_DNI_LOOKUP',
      },
    });
    expect(noConsent.status).toBe(400);
    expect(noConsent.headers.get('cache-control')).toBe('no-store');

    const quotaAfter = await lab.db.prisma.dniAdapterDailyQuota.findFirst();
    expect(quotaAfter?.consumedCount ?? 0).toBe(countBefore);
  });
});
