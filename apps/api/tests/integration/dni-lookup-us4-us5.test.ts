import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { RoleCode } from '../../src/generated/prisma/client.js';
import {
  LAB_ORIGIN,
  REPO_ROOT,
  Spec011DniLab,
  newSyntheticAttestationId,
  type AuthenticatedActor,
} from '../support/spec011-dni-lab.js';

function makeLookupBody(
  syntheticDni: string,
  purposeCode:
    | 'ADMISSION_NEW_RECORD'
    | 'ADMISSION_RECORD_CORRECTION'
    | 'ADMISSION_IDENTITY_ASSISTANCE',
  attestationId = newSyntheticAttestationId(),
) {
  return {
    syntheticDni,
    purposeCode,
    consentAttestation: {
      attested: true,
      attestationId,
      basisType: 'SYNTHETIC_EXPLICIT_CONSENT',
      targetScope: 'SINGLE_DNI_LOOKUP',
    },
  };
}

async function postLookup(actor: AuthenticatedActor, body: unknown, apiUrl: string) {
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

async function postInvalidate(actor: AuthenticatedActor, apiUrl: string) {
  return fetch(`${apiUrl}/api/v1/admin/hospital-records/dni-lookup/invalidate`, {
    method: 'POST',
    headers: {
      Origin: LAB_ORIGIN,
      Cookie: actor.cookieHeader,
      'X-CSRF-Token': actor.csrfToken,
    },
  });
}

describe('SPEC-011 US4: Invalidation, single-use provenance consumption, RF-009/RF-013, and effective contract', () => {
  it('enforces zero automatic writes, server-side invalidation, attestation uniqueness, RF-009/RF-013 provenance consumption, exact errors, and idempotent replay', async () => {
    const lab = await Spec011DniLab.start({ label: 'us4' });
    try {
      const actor = await lab.createActor({
        localName: 'adm-us4',
        role: RoleCode.ADMISION_HRA,
        scopes: ['dni_adapter_lookup', 'create_manual', 'lookup', 'correct'],
      });

      const countBefore = await lab.db.prisma.hospitalRecord.count();

      // 1. Lookup 91000001 -> MATCHED, 0 automatic records created
      const sharedAttId = newSyntheticAttestationId();
      const lookup1 = await postLookup(
        actor,
        makeLookupBody('91000001', 'ADMISSION_NEW_RECORD', sharedAttId),
        lab.api1Url,
      );
      expect(lookup1.status).toBe(200);
      const body1 = (await lookup1.json()) as {
        normalizedIdentity: { fullName: string };
        provenanceReceipt: string;
      };
      expect(await lab.db.prisma.hospitalRecord.count()).toBe(countBefore);

      // 2. Attestation reuse -> 409 ATTESTATION_REUSE_FORBIDDEN
      const reuseRes = await postLookup(
        actor,
        makeLookupBody('91000001', 'ADMISSION_NEW_RECORD', sharedAttId),
        lab.api2Url,
      );
      expect(reuseRes.status).toBe(409);
      expect(((await reuseRes.json()) as { code: string }).code).toBe(
        'ATTESTATION_REUSE_FORBIDDEN',
      );

      // 3. Explicit server-side invalidation -> 204 no-store, invalidating receipt1
      const invRes = await postInvalidate(actor, lab.api2Url);
      expect(invRes.status).toBe(204);
      expect(invRes.headers.get('cache-control')).toBe('no-store');

      const useInvalidated = await fetch(`${lab.api1Url}/api/v1/admin/hospital-records`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: LAB_ORIGIN,
          Cookie: actor.cookieHeader,
          'X-CSRF-Token': actor.csrfToken,
          'Idempotency-Key': `rf009-inv-${randomUUID()}`,
        },
        body: JSON.stringify({
          syntheticDni: '91000001',
          hraHistoryCode: 'HRA-SYN-9101',
          fullName: body1.normalizedIdentity.fullName,
          sisCoverageStatus: 'SIS_UNVERIFIED',
          provenanceReceipt: body1.provenanceReceipt,
        }),
      });
      expect(useInvalidated.status).toBe(400);
      expect(((await useInvalidated.json()) as { code: string }).code).toBe(
        'PROVENANCE_RECEIPT_INVALID',
      );

      // 4. Fresh lookup for RF-009 -> test NAME_MISMATCH, PURPOSE_MISMATCH, then valid RF-009 consumption + idempotent replay + 409 ALREADY_CONSUMED
      const lookup2 = await postLookup(
        actor,
        makeLookupBody('91000001', 'ADMISSION_NEW_RECORD'),
        lab.api1Url,
      );
      expect(lookup2.status).toBe(200);
      const body2 = (await lookup2.json()) as {
        normalizedIdentity: { fullName: string };
        provenanceReceipt: string;
      };

      // Client attempting to inject raw dataSource is rejected (effective contract .strict())
      const injectSource = await fetch(`${lab.api1Url}/api/v1/admin/hospital-records`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: LAB_ORIGIN,
          Cookie: actor.cookieHeader,
          'X-CSRF-Token': actor.csrfToken,
          'Idempotency-Key': `rf009-inject-${randomUUID()}`,
        },
        body: JSON.stringify({
          syntheticDni: '91000001',
          hraHistoryCode: 'HRA-SYN-9101',
          fullName: body2.normalizedIdentity.fullName,
          dataSource: 'DNI_ADAPTER_STUB',
        }),
      });
      expect(injectSource.status).toBe(400);

      // Edited fullName with provenanceReceipt -> 400 PROVENANCE_NAME_MISMATCH
      const nameMismatch = await fetch(`${lab.api1Url}/api/v1/admin/hospital-records`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: LAB_ORIGIN,
          Cookie: actor.cookieHeader,
          'X-CSRF-Token': actor.csrfToken,
          'Idempotency-Key': `rf009-name-${randomUUID()}`,
        },
        body: JSON.stringify({
          syntheticDni: '91000001',
          hraHistoryCode: 'HRA-SYN-9101',
          fullName: 'NOMBRE EDITADO MANUALMENTE',
          provenanceReceipt: body2.provenanceReceipt,
        }),
      });
      expect(nameMismatch.status).toBe(400);
      expect(((await nameMismatch.json()) as { code: string }).code).toBe(
        'PROVENANCE_NAME_MISMATCH',
      );

      // Valid RF-009 creation with provenanceReceipt -> 201 dataSource=DNI_ADAPTER_STUB
      const createKey = `rf009-ok-${randomUUID()}`;
      const createPayload = {
        syntheticDni: '91000001',
        hraHistoryCode: 'HRA-SYN-9101',
        fullName: body2.normalizedIdentity.fullName,
        sisCoverageStatus: 'SIS_UNVERIFIED',
        provenanceReceipt: body2.provenanceReceipt,
      };
      const createdRes = await fetch(`${lab.api1Url}/api/v1/admin/hospital-records`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: LAB_ORIGIN,
          Cookie: actor.cookieHeader,
          'X-CSRF-Token': actor.csrfToken,
          'Idempotency-Key': createKey,
        },
        body: JSON.stringify(createPayload),
      });
      expect(createdRes.status).toBe(201);
      const created = (await createdRes.json()) as {
        id: string;
        dataSource: string;
        version: number;
      };
      expect(created.dataSource).toBe('DNI_ADAPTER_STUB');

      // Authorized idempotent replay with SAME Idempotency-Key returns 201 + Idempotency-Replayed
      const replayedRes = await fetch(`${lab.api2Url}/api/v1/admin/hospital-records`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: LAB_ORIGIN,
          Cookie: actor.cookieHeader,
          'X-CSRF-Token': actor.csrfToken,
          'Idempotency-Key': createKey,
        },
        body: JSON.stringify(createPayload),
      });
      expect(replayedRes.status).toBe(201);
      expect(replayedRes.headers.get('idempotency-replayed')).toBe('true');

      // Different Idempotency-Key with same consumed receipt -> 409 PROVENANCE_RECEIPT_ALREADY_CONSUMED
      const crossReuse = await fetch(`${lab.api2Url}/api/v1/admin/hospital-records`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: LAB_ORIGIN,
          Cookie: actor.cookieHeader,
          'X-CSRF-Token': actor.csrfToken,
          'Idempotency-Key': `rf009-cross-${randomUUID()}`,
        },
        body: JSON.stringify(createPayload),
      });
      expect(crossReuse.status).toBe(409);
      expect(((await crossReuse.json()) as { code: string }).code).toBe(
        'PROVENANCE_RECEIPT_ALREADY_CONSUMED',
      );

      // 5. Create a MANUAL_HRA record for 91000002, then correct it via RF-013 with provenanceReceipt
      const manualRes = await fetch(`${lab.api1Url}/api/v1/admin/hospital-records`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: LAB_ORIGIN,
          Cookie: actor.cookieHeader,
          'X-CSRF-Token': actor.csrfToken,
          'Idempotency-Key': `rf009-manual-${randomUUID()}`,
        },
        body: JSON.stringify({
          syntheticDni: '91000002',
          hraHistoryCode: 'HRA-SYN-9102',
          fullName: 'CARLOS MENDOZA TYPO',
          sisCoverageStatus: 'SIS_UNVERIFIED',
        }),
      });
      expect(manualRes.status).toBe(201);
      const manualRec = (await manualRes.json()) as {
        id: string;
        dataSource: string;
        version: number;
      };
      expect(manualRec.dataSource).toBe('MANUAL_HRA');

      // Lookup 91000002 with ADMISSION_RECORD_CORRECTION
      const lookupCorr = await postLookup(
        actor,
        makeLookupBody('91000002', 'ADMISSION_RECORD_CORRECTION'),
        lab.api2Url,
      );
      expect(lookupCorr.status).toBe(200);
      const corrLookupBody = (await lookupCorr.json()) as {
        normalizedIdentity: { fullName: string };
        provenanceReceipt: string;
      };

      // Sending ADMISSION_RECORD_CORRECTION receipt to RF-009 -> 400 PROVENANCE_PURPOSE_MISMATCH
      const wrongOp = await fetch(`${lab.api1Url}/api/v1/admin/hospital-records`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: LAB_ORIGIN,
          Cookie: actor.cookieHeader,
          'X-CSRF-Token': actor.csrfToken,
          'Idempotency-Key': `rf009-wrongpurpose-${randomUUID()}`,
        },
        body: JSON.stringify({
          syntheticDni: '91000002',
          hraHistoryCode: 'HRA-SYN-9199',
          fullName: corrLookupBody.normalizedIdentity.fullName,
          provenanceReceipt: corrLookupBody.provenanceReceipt,
        }),
      });
      expect(wrongOp.status).toBe(400);
      expect(((await wrongOp.json()) as { code: string }).code).toBe(
        'PROVENANCE_PURPOSE_MISMATCH',
      );

      // Valid RF-013 correction -> preserves dataSource=MANUAL_HRA, sets lastCorrectionSource=DNI_ADAPTER_STUB
      const patchRes = await fetch(
        `${lab.api1Url}/api/v1/admin/hospital-records/${manualRec.id}`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            Origin: LAB_ORIGIN,
            Cookie: actor.cookieHeader,
            'X-CSRF-Token': actor.csrfToken,
            'Idempotency-Key': `rf013-ok-${randomUUID()}`,
          },
          body: JSON.stringify({
            expectedVersion: manualRec.version,
            reasonCode: 'NAME_TYPO_CORRECTION',
            fullName: corrLookupBody.normalizedIdentity.fullName,
            provenanceReceipt: corrLookupBody.provenanceReceipt,
          }),
        },
      );
      expect(patchRes.status).toBe(200);
      const patched = (await patchRes.json()) as {
        dataSource: string;
        lastCorrectionSource: string;
        fullName: string;
      };
      expect(patched.dataSource).toBe('MANUAL_HRA');
      expect(patched.lastCorrectionSource).toBe('DNI_ADAPTER_STUB');
      expect(patched.fullName).toBe(corrLookupBody.normalizedIdentity.fullName);

      // Verify append-only correction history records DNI_ADAPTER_STUB
      const histRes = await fetch(
        `${lab.api2Url}/api/v1/admin/hospital-records/${manualRec.id}/corrections`,
        {
          headers: { Cookie: actor.cookieHeader },
        },
      );
      expect(histRes.status).toBe(200);
      const hist = (await histRes.json()) as { items: Array<{ dataSource: string }> };
      expect(hist.items[0]?.dataSource).toBe('DNI_ADAPTER_STUB');
    } finally {
      await lab.stop();
    }
  }, 45_000);
});

describe('SPEC-011 US5: validate-env fail-closed rejection of sandbox/live', () => {
  it('rejects DNI_ADAPTER_MODE=sandbox and live in validate-env.ps1', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spec011-env-'));
    try {
      const baseLines = [
        'DEPLOY_PROFILE=http',
        'NGINX_HTTP_PORT=18080',
        'WEB_BASE_URL=http://127.0.0.1:18080',
        'TRUST_PROXY=127.0.0.1,172.16.0.0/12',
        'COOKIE_SECURE=false',
        'POSTGRES_USER=hra_test',
        'POSTGRES_PASSWORD=synthetic_pg_pass_99001122',
        'POSTGRES_DB=hra_test',
        `CSRF_SECRET=${'c'.repeat(48)}`,
        `MFA_ENCRYPTION_KEY=${'a'.repeat(64)}`,
        `REPORT_SEAL_KEY=${'b'.repeat(64)}`,
        'SYNTHETIC_DATA_ONLY=true',
        'DNI_ADAPTER_BASE_URL=http://dni-adapter:8000',
        `DNI_ADAPTER_INTERNAL_SECRET=${'d'.repeat(48)}`,
        `DNI_PROVENANCE_SEAL_KEY=${'e'.repeat(64)}`,
        'DNI_ADAPTER_DAILY_QUOTA=100',
        'DNI_ADAPTER_ABUSE_THRESHOLD=11',
        'DNI_ADAPTER_MAX_CONCURRENCY=8',
        'DNI_ADAPTER_TIMEOUT_MS=3500',
      ];

      const validFile = path.join(tmpDir, 'valid.env');
      fs.writeFileSync(validFile, [...baseLines, 'DNI_ADAPTER_MODE=stub'].join('\n'), 'utf8');
      const psScript = path.join(REPO_ROOT, 'scripts/deploy/validate-env.ps1');

      if (process.platform === 'win32') {
        const out = execFileSync(
          'powershell.exe',
          ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psScript, '-EnvFile', validFile],
          { encoding: 'utf8' },
        );
        expect(out).toContain('VALIDATE_ENV_PASS');

        for (const forbiddenMode of ['sandbox', 'live']) {
          const badFile = path.join(tmpDir, `${forbiddenMode}.env`);
          fs.writeFileSync(
            badFile,
            [...baseLines, `DNI_ADAPTER_MODE=${forbiddenMode}`].join('\n'),
            'utf8',
          );
          expect(() =>
            execFileSync(
              'powershell.exe',
              ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', psScript, '-EnvFile', badFile],
              { stdio: 'pipe' },
            ),
          ).toThrow();
        }
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
