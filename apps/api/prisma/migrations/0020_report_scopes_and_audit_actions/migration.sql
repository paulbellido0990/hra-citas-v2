BEGIN;

CREATE TYPE "ReportScopeAction" AS ENUM (
  'appointments_read',
  'appointments_export',
  'referrals_read',
  'referrals_export',
  'diagnostics_read'
);

CREATE TABLE report_scopes (
  account_id UUID NOT NULL,
  establishment_id UUID NOT NULL,
  action "ReportScopeAction" NOT NULL,
  generation UUID NOT NULL,
  updated_at TIMESTAMPTZ(6) NOT NULL,
  revoked_at TIMESTAMPTZ(6),
  CONSTRAINT report_scopes_pkey PRIMARY KEY (account_id, establishment_id, action),
  CONSTRAINT report_scopes_account_id_fkey FOREIGN KEY (account_id)
    REFERENCES digital_accounts(id) ON DELETE RESTRICT ON UPDATE NO ACTION,
  CONSTRAINT report_scopes_establishment_id_fkey FOREIGN KEY (establishment_id)
    REFERENCES hra_establishment(id) ON DELETE RESTRICT ON UPDATE NO ACTION
);

ALTER TYPE "AuditAction" ADD VALUE 'REPORT_QUERIED';
ALTER TYPE "AuditAction" ADD VALUE 'REPORT_EXPORTED';
ALTER TYPE "AuditAction" ADD VALUE 'REPORT_SCOPE_CHANGED';
ALTER TYPE "AuditAction" ADD VALUE 'OBSERVABILITY_QUERIED';

COMMIT;
