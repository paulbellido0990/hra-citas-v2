import { httpClient } from '../../shared/api/httpClient';

export const reportActionLabels = {
  appointments_read: 'Consultar citas y capacidad',
  appointments_export: 'Exportar citas y capacidad',
  referrals_read: 'Consultar referencias',
  referrals_export: 'Exportar referencias',
  diagnostics_read: 'Consultar diagnóstico técnico',
} as const;

export type ReportAction = keyof typeof reportActionLabels;
export type ReportScopeView = { action: ReportAction; enabled: boolean; revision: string };

export async function readReportCapabilities(signal?: AbortSignal) {
  const response = await httpClient.request<{ actions: ReportAction[] }>(
    '/admin/reports/capabilities',
    { signal },
  );
  return response.data.actions;
}

export async function readReportScopes(accountId: string) {
  const response = await httpClient.request<{ actions: ReportScopeView[] }>(
    '/admin/accounts/' + encodeURIComponent(accountId) + '/report-scopes',
  );
  return response.data.actions;
}

export async function changeReportScope(accountId: string, view: ReportScopeView, key: string) {
  await httpClient.request(
    '/admin/accounts/' + encodeURIComponent(accountId) + '/report-scopes/' + view.action,
    {
      method: 'PUT',
      body: { enabled: !view.enabled, revision: view.revision },
      idempotencyKey: key,
    },
  );
}
