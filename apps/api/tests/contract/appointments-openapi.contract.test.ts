import { it } from 'vitest';
import { verifyAppointmentsContract } from './appointments-openapi-contract.js';

it('compiles the 14 OpenAPI 3.1 appointment operations and requires mutation safeguards', () => {
  verifyAppointmentsContract();
});
