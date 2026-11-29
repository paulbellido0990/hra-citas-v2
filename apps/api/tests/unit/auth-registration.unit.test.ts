import { describe, expect, it } from 'vitest';
import { registrationSchemas } from '../../src/modules/auth/registration.routes.js';

describe('US1 registration validation', () => {
  const schemas = registrationSchemas('synthetic.hra.local');
  const valid = { email: 'Case@synthetic.hra.local', password: 'Clave-Ficticia-25' };

  it('accepts synthetic email and approved password', () => {
    expect(schemas.register.parse(valid)).toEqual({ ...valid, email: valid.email.toLowerCase() });
  });

  it('rejects an external domain, DNI and unexpected fields', () => {
    for (const input of [
      { ...valid, email: 'case@example.com' },
      { ...valid, password: '12345678' },
      { dni: '12345678' },
      { ...valid, dni: '12345678' },
      { ...valid, password: 'a'.repeat(129) },
      { ...valid, password: 'sinmayuscula123' },
    ]) {
      expect(schemas.register.safeParse(input).success).toBe(false);
    }
    expect(schemas.resend.safeParse({ email: valid.email, dni: '12345678' }).success).toBe(false);
    expect(schemas.verify.safeParse({ token: 'a'.repeat(43), extra: true }).success).toBe(false);
  });
});
