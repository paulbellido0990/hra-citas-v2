CREATE TABLE appointment_outcome_scope (
  employee_account_id uuid NOT NULL REFERENCES digital_accounts(id) ON DELETE RESTRICT,
  schedule_id uuid NOT NULL REFERENCES schedules(id) ON DELETE RESTRICT,
  fixture_ref text NOT NULL CHECK (fixture_ref ~ '^[a-zA-Z0-9_-]{1,80}$'),
  PRIMARY KEY (employee_account_id, schedule_id)
);
