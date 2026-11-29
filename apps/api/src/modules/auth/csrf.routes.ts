import { Router } from 'express';
import type { CsrfProtectionBundle } from '../../shared/security/csrf.js';

export function createCsrfRouter(csrf: CsrfProtectionBundle): Router {
  const router = Router();

  router.get('/auth/csrf-token', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Pragma', 'no-cache');

    const csrfToken = csrf.issueCsrfToken(req, res);
    res.status(200).json({ csrfToken });
  });

  return router;
}
