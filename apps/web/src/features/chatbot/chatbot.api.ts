import { httpClient } from '../../shared/api/httpClient';

export type ChatbotLocale = 'es' | 'qu';
export type AssistantProfile = 'PUBLIC' | 'PATIENT' | 'ADMISSION_ADMIN' | 'SECURITY_ADMIN';

export interface ChatbotAssistResponse {
  profile: AssistantProfile;
  operationalMode: 'stub' | 'gemini' | 'faq_fallback';
  replyText: string;
  clinicalRefusal: boolean;
  fallbackActivated: boolean;
  suggestedLinks: Array<{ label: string; route: string }>;
}

export interface FaqArticleItem {
  id: string;
  category: string;
  title: string;
  answer: string;
  procedureSource: string;
  traditionalFormRoute: string;
}

export interface FaqListResponse {
  locale: ChatbotLocale;
  pilotLanguageAvailable: boolean;
  prototypeDisclaimer: string;
  items: FaqArticleItem[];
}

export interface ChatbotTurnResponse {
  operationalMode: 'stub' | 'gemini' | 'faq_fallback';
  intentCode: string;
  outcomeCode: string;
  message: string;
  administrativeNotice: string;
  fallbackActivated: boolean;
  clinicalRefusal: boolean;
  procedureSource?: string | null;
  traditionalFormLinks: Array<{ label: string; route: string }>;
  authoritativeResult: Record<string, unknown> | null;
  pendingDraft: Record<string, unknown> | null;
}

async function fetchCsrfToken(): Promise<string> {
  const res = await fetch('/api/v1/auth/csrf-token', {
    method: 'GET',
    credentials: 'include',
  });
  if (!res.ok) throw new Error('No se pudo obtener token CSRF.');
  const body = (await res.json()) as { csrfToken: string };
  return body.csrfToken;
}

export async function fetchChatbotFaq(locale: ChatbotLocale = 'es'): Promise<FaqListResponse> {
  const res = await fetch(`/api/v1/chatbot/faq?locale=${encodeURIComponent(locale)}`, {
    method: 'GET',
    credentials: 'include',
  });
  if (!res.ok) throw new Error(`Error cargando FAQ (${res.status}).`);
  return (await res.json()) as FaqListResponse;
}

export async function postChatbotTurn(input: {
  message: string;
  locale: ChatbotLocale;
  externalProviderOptIn: boolean;
  selectedOpaqueHandles?: string[];
}): Promise<ChatbotTurnResponse> {
  const csrfToken = await fetchCsrfToken();
  const res = await fetch('/api/v1/chatbot/turns', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': csrfToken,
    },
    body: JSON.stringify({
      message: input.message,
      locale: input.locale,
      externalProviderOptIn: input.externalProviderOptIn,
      ...(input.selectedOpaqueHandles?.length
        ? { selectedOpaqueHandles: input.selectedOpaqueHandles }
        : {}),
    }),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({ message: 'Error de solicitud' }))) as {
      message?: string;
    };
    throw new Error(err.message ?? `Error HTTP ${res.status}`);
  }
  return (await res.json()) as ChatbotTurnResponse;
}

export async function postChatbotAssist(input: {
  message: string;
  locale: ChatbotLocale;
  currentRoute: string;
  history: Array<{ role: 'user' | 'assistant'; text: string }>;
}): Promise<ChatbotAssistResponse> {
  const csrfToken = await fetchCsrfToken();
  const res = await fetch('/api/v1/chatbot/assist', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': csrfToken,
    },
    body: JSON.stringify({
      message: input.message,
      locale: input.locale,
      currentRoute: input.currentRoute,
      history: input.history.slice(-6),
    }),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({ message: 'Error de solicitud' }))) as {
      message?: string;
    };
    throw new Error(err.message ?? `Error HTTP ${res.status}`);
  }
  return (await res.json()) as ChatbotAssistResponse;
}

export async function createCancellationDraftApi(appointmentOpaqueHandle: string) {
  const csrfToken = await fetchCsrfToken();
  const res = await fetch('/api/v1/chatbot/drafts/cancel-appointment', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': csrfToken,
    },
    body: JSON.stringify({ appointmentOpaqueHandle }),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({ message: 'Error preparando cancelación' }))) as {
      message?: string;
    };
    throw new Error(err.message ?? `Error HTTP ${res.status}`);
  }
  return (await res.json()) as Record<string, unknown>;
}

export async function confirmChatbotDraftApi(input: {
  draftId: string;
  paramsSha256: string;
  summarySha256: string;
  idempotencyKey: string;
}) {
  const csrfToken = await fetchCsrfToken();
  const res = await fetch(`/api/v1/chatbot/confirmations/${encodeURIComponent(input.draftId)}`, {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'X-CSRF-Token': csrfToken,
      'Idempotency-Key': input.idempotencyKey,
    },
    body: JSON.stringify({
      humanConfirmed: true,
      paramsSha256: input.paramsSha256,
      summarySha256: input.summarySha256,
    }),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({ message: 'Error confirmando operación' }))) as {
      message?: string;
    };
    throw new Error(err.message ?? `Error HTTP ${res.status}`);
  }
  return (await res.json()) as {
    operationType: string;
    authoritativeStatus: string;
    appointmentId: string;
    ticketCode?: string;
  };
}

export async function clearChatbotSessionApi(): Promise<void> {
  const csrfToken = await fetchCsrfToken();
  await fetch('/api/v1/chatbot/session/clear', {
    method: 'POST',
    credentials: 'include',
    headers: { 'X-CSRF-Token': csrfToken },
  });
}

export interface ChatbotMetricItem {
  metricDateUtc: string;
  intentCode: string;
  operationalMode: 'STUB' | 'GEMINI' | 'FAQ_FALLBACK';
  outcomeCode: string;
  usageEstimated: boolean;
  requestCount: number;
  toolCallCount: number;
  avgLatencyMs: number;
  promptTokens: number;
  outputTokens: number;
  thoughtsTokens: number;
}

export interface ChatbotMetricsResponse {
  fromDate: string;
  toDate: string;
  items: ChatbotMetricItem[];
}

export async function getChatbotMetrics(params: {
  fromDate: string;
  toDate: string;
  limit?: number;
  signal?: AbortSignal;
}): Promise<ChatbotMetricsResponse> {
  const query = new URLSearchParams({
    fromDate: params.fromDate,
    toDate: params.toDate,
    limit: String(params.limit ?? 50),
  });
  const { data } = await httpClient.get<ChatbotMetricsResponse>(
    `/admin/chatbot/metrics?${query.toString()}`,
    { signal: params.signal },
  );
  return data;
}
