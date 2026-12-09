import type { AccountStatus } from '../../generated/prisma/client.js';
import { HttpError } from '../../shared/http/errors.js';
import { appointmentPermission } from '../appointments/appointment-authz.js';
import { schedulingPermission } from '../medical-schedules/scheduling-authz.js';
import { referralPermission } from '../referrals/referral-permissions.js';

export const HRA_PERMISSIONS = [
  { resource: 'digital_account', action: 'read_own' },
  { resource: 'digital_account', action: 'manage_status' },
  { resource: 'session', action: 'manage_own' },
  { resource: 'role_assignment', action: 'manage' },
  { resource: 'mfa', action: 'reset_other' },
  { resource: 'security_audit', action: 'read' },
  { resource: 'hospital_record', action: 'read_own_linked' },
  { resource: 'hospital_record', action: 'link_account' },
  { resource: 'hra_establishment', action: 'read' },
  { resource: 'hra_establishment', action: 'manage' },
  { resource: 'hra_catalog', action: 'read_active' },
  { resource: 'hra_catalog', action: 'manage' },
  schedulingPermission.read,
  schedulingPermission.policy,
  schedulingPermission.physician,
  schedulingPermission.prepare,
  schedulingPermission.publish,
  schedulingPermission.capacity,
  schedulingPermission.withdraw,
  schedulingPermission.resume,
  schedulingPermission.exception,
  ...Object.values(appointmentPermission),
  ...Object.values(referralPermission),
  { resource: 'notification_consent', action: 'read_own' },
  { resource: 'notification_consent', action: 'manage_own' },
  { resource: 'hospital_record', action: 'create_manual' },
  { resource: 'hospital_record', action: 'lookup' },
  { resource: 'hospital_record', action: 'correct' },
  { resource: 'hospital_record', action: 'dni_adapter_lookup' },
  { resource: 'administrative_notification', action: 'read_work' },
  { resource: 'administrative_notification', action: 'recover' },
] as const;

export type PermissionPair = { resource: string; action: string };
export const HOSPITAL_READ = { resource: 'hospital_record', action: 'read_own_linked' } as const;
export const HOSPITAL_LINK = { resource: 'hospital_record', action: 'link_account' } as const;
export const HOSPITAL_CREATE_MANUAL = {
  resource: 'hospital_record',
  action: 'create_manual',
} as const;
export const HOSPITAL_LOOKUP = { resource: 'hospital_record', action: 'lookup' } as const;
export const HOSPITAL_CORRECT = { resource: 'hospital_record', action: 'correct' } as const;
export const HOSPITAL_DNI_ADAPTER_LOOKUP = {
  resource: 'hospital_record',
  action: 'dni_adapter_lookup',
} as const;
export const NOTIFICATION_CONSENT_READ_OWN = {
  resource: 'notification_consent',
  action: 'read_own',
} as const;
export const NOTIFICATION_CONSENT_MANAGE_OWN = {
  resource: 'notification_consent',
  action: 'manage_own',
} as const;
export const ROLE_MANAGE = { resource: 'role_assignment', action: 'manage' } as const;
export const STATUS_MANAGE = { resource: 'digital_account', action: 'manage_status' } as const;
export const ESTABLISHMENT_READ = { resource: 'hra_establishment', action: 'read' } as const;
export const ESTABLISHMENT_MANAGE = { resource: 'hra_establishment', action: 'manage' } as const;
export const CATALOG_READ_ACTIVE = { resource: 'hra_catalog', action: 'read_active' } as const;
export const CATALOG_MANAGE = { resource: 'hra_catalog', action: 'manage' } as const;

export function hasHraPermission(
  grants: readonly PermissionPair[],
  resource: string,
  action: string,
) {
  const match = (pair: PermissionPair) => pair.resource === resource && pair.action === action;
  return HRA_PERMISSIONS.some(match) && grants.some(match);
}

export function forbiddenAccess(code = 'FORBIDDEN') {
  return new HttpError(403, code, 'No cuenta con autorización para esta operación en el HRA.');
}

export function assertOtherAccount(actorAccountId: string, targetId: string) {
  if (actorAccountId.toLowerCase() === targetId.toLowerCase()) {
    throw forbiddenAccess('SELF_ADMINISTRATION_DENIED');
  }
}

export type AdminStatus = Exclude<AccountStatus, 'PENDING_VERIFICATION'>;
export function permitsStatusChange(from: AccountStatus, to: AdminStatus): boolean {
  return (
    from === to ||
    (from === 'ACTIVE' && (to === 'SUSPENDED' || to === 'DEACTIVATED')) ||
    (from === 'SUSPENDED' && (to === 'ACTIVE' || to === 'DEACTIVATED'))
  );
}
