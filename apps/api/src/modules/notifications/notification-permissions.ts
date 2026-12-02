function permission<Action extends string>(action: Action) {
  return { resource: 'administrative_notification', action } as const;
}

export const notificationPermission = {
  readWork: permission('read_work'),
  recover: permission('recover'),
} as const;

export type NotificationPermission =
  (typeof notificationPermission)[keyof typeof notificationPermission];
export type NotificationScopeAction = NotificationPermission['action'];
