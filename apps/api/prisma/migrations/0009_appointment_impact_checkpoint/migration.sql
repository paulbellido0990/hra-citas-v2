CREATE TABLE appointment_impact_checkpoints (
  scope text PRIMARY KEY CHECK (scope = 'HRA'),
  scanned_through timestamptz NOT NULL,
  boundary_revision_id uuid REFERENCES scheduling_policy_revisions(id) ON DELETE RESTRICT,
  after_appointment_id uuid REFERENCES appointments(id) ON DELETE RESTRICT,
  CHECK ((boundary_revision_id IS NULL) = (after_appointment_id IS NULL))
);
INSERT INTO appointment_impact_checkpoints (scope, scanned_through) VALUES ('HRA', CURRENT_TIMESTAMP);
