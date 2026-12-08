import { it } from 'vitest';
import { verifyPatientPortalContract } from './patient-portal-openapi-contract.js';

it('validates 8 SPEC-006 portal operations, 19 schemas, 37 base components plus SPEC009 admission and additive AuditAction contract', () => {
  verifyPatientPortalContract();
});
