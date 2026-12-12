/**
 * Ephemeral in-memory UI conversation privacy manager (Q2 / AN-012-05).
 * - Zero PII stored in localStorage / sessionStorage.
 * - Bounds ephemeral in-memory UI conversation window to <= 6000 chars.
 * - Never transmits client contextTurns to the API.
 * - Synchronizes clear/logout across tabs via BroadcastChannel.
 */
export const MAX_UI_CONTEXT_CHARS = 6000;
const CHANNEL_NAME = 'hra-chatbot-privacy-sync';

export interface EphemeralChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  operationalMode?: 'stub' | 'gemini' | 'faq_fallback';
  clinicalRefusal?: boolean;
  fallbackActivated?: boolean;
  procedureSource?: string | null;
  traditionalFormLinks?: Array<{ label: string; route: string }>;
  authoritativeResult?: Record<string, unknown> | null;
  pendingDraft?: Record<string, unknown> | null;
}

export function trimEphemeralWindow(
  messages: ReadonlyArray<EphemeralChatMessage>,
  maxChars = MAX_UI_CONTEXT_CHARS,
): EphemeralChatMessage[] {
  const result: EphemeralChatMessage[] = [];
  let total = 2; // JSON array delimiters, including metadata in the retained context.
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i]!;
    const len = JSON.stringify(msg).length + (result.length > 0 ? 1 : 0);
    if (total + len > maxChars) {
      if (!result.length) {
        const minimal = { id: msg.id, role: msg.role, text: msg.text };
        while (JSON.stringify(minimal).length + 2 > maxChars && minimal.text.length) {
          minimal.text = minimal.text.slice(0, Math.floor(minimal.text.length / 2));
        }
        if (JSON.stringify(minimal).length + 2 <= maxChars) result.push(minimal);
      }
      break;
    }
    total += len;
    result.unshift(msg);
  }
  return result;
}

export function broadcastChatbotClear(): void {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const ch = new BroadcastChannel(CHANNEL_NAME);
    ch.postMessage({ type: 'CLEAR_CHATBOT_CONTEXT' });
    ch.close();
  } catch {
    // ignore unsupported environments
  }
}

export function subscribeChatbotClear(onClear: () => void): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => undefined;
  try {
    const ch = new BroadcastChannel(CHANNEL_NAME);
    ch.onmessage = (ev) => {
      if (ev.data && (ev.data as { type?: string }).type === 'CLEAR_CHATBOT_CONTEXT') {
        onClear();
      }
    };
    return () => ch.close();
  } catch {
    return () => undefined;
  }
}
