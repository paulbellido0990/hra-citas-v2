export const appointmentPermission = {
  bookOwn: { resource: 'appointment', action: 'book_own' },
  readOwn: { resource: 'appointment', action: 'read_own' },
  cancelOwn: { resource: 'appointment', action: 'cancel_own' },
  rescheduleOwn: { resource: 'appointment', action: 'reschedule_own' },
  authorizeAssistance: { resource: 'appointment', action: 'authorize_assistance' },
  bookAssisted: { resource: 'appointment', action: 'book_assisted' },
  rescheduleImpacted: { resource: 'appointment', action: 'reschedule_impacted' },
  resolveImpact: { resource: 'appointment', action: 'resolve_impact' },
  recordOutcome: { resource: 'appointment', action: 'record_outcome' },
} as const;

const p = appointmentPermission;
export const appointmentGrants = {
  PACIENTE: [p.bookOwn, p.readOwn, p.cancelOwn, p.rescheduleOwn, p.authorizeAssistance],
  ADMISION_HRA: [p.bookAssisted, p.rescheduleImpacted, p.resolveImpact, p.recordOutcome],
  ADMIN_SEGURIDAD: [],
} as const;
