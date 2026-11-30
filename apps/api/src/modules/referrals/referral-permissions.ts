function permission<Action extends string>(action: Action) {
  return { resource: 'referral', action } as const;
}

export const referralPermission = {
  readWork: permission('read_work'),
  receive: permission('receive'),
  startReview: permission('start_review'),
  observe: permission('observe'),
  correct: permission('correct'),
  resubmit: permission('resubmit'),
  decide: permission('decide'),
  schedule: permission('schedule'),
  recordReturn: permission('record_return'),
  close: permission('close'),
  readOwn: permission('read_own'),
  authorizeSchedule: permission('authorize_schedule'),
} as const;
export type ReferralPermission = (typeof referralPermission)[keyof typeof referralPermission];
export type ReferralWorkPermission = Exclude<
  ReferralPermission,
  (typeof referralPermission)['readOwn' | 'authorizeSchedule']
>;

const p = referralPermission;
export const referralRoleGrants = {
  PACIENTE: [p.readOwn, p.authorizeSchedule],
  ADMISION_HRA: [
    p.readWork,
    p.receive,
    p.startReview,
    p.observe,
    p.correct,
    p.resubmit,
    p.decide,
    p.schedule,
    p.recordReturn,
    p.close,
  ],
  ADMIN_SEGURIDAD: [],
} as const;
