export const schedulingPermission = {
  read: { resource: 'availability', action: 'read' },
  policy: { resource: 'policy', action: 'manage' },
  physician: { resource: 'physician', action: 'manage' },
  prepare: { resource: 'schedule', action: 'prepare' },
  publish: { resource: 'schedule', action: 'publish' },
  capacity: { resource: 'schedule', action: 'change_capacity' },
  withdraw: { resource: 'schedule', action: 'withdraw' },
  resume: { resource: 'schedule', action: 'resume' },
  exception: { resource: 'exception', action: 'manage' },
  audit: { resource: 'security_audit', action: 'read' },
} as const;

const { read, policy, physician, prepare, publish, capacity, withdraw, resume, exception } =
  schedulingPermission;
export const schedulingGrants = {
  PACIENTE: [read],
  ADMISION_HRA: [read, physician, prepare, publish, capacity, withdraw, resume, exception],
  ADMIN_SEGURIDAD: [read, policy],
} as const;
