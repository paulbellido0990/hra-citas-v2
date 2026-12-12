import type { ReconstructedQueryPayload } from './ai-adapter.client.js';

export const MAX_USER_MESSAGE_CHARS = 1000;
export const MAX_DYNAMIC_CONTEXT_CHARS = 6000;
export const MAX_INPUT_TOKENS_LIMIT = 4096;
export const MAX_OUTPUT_TOKENS_LIMIT = 1024;
export const MAX_RESERVED_TOTAL_TOKENS = MAX_INPUT_TOKENS_LIMIT + MAX_OUTPUT_TOKENS_LIMIT;

/**
 * Closed allowlist of normalized Spanish/Quechua administrative tokens permitted
 * inside `reconstructedQuery.normalizedTerms` (positive reconstruction, OBS-012-10-R1).
 * No raw user text fragments, proper names, 7-9 digit DNIs, emails, or clinical terms
 * can ever pass through into `normalizedTerms`.
 */
export const ALLOWED_ADMIN_VOCABULARY = new Set<string>([
  'cita',
  'citas',
  'cupo',
  'cupos',
  'disponibilidad',
  'disponible',
  'disponibles',
  'especialidad',
  'especialidades',
  'horario',
  'horarios',
  'referencia',
  'referencias',
  'borrador',
  'reservar',
  'reserva',
  'agendar',
  'cancelar',
  'cancelacion',
  'portal',
  'admision',
  'requisitos',
  'requisito',
  'emergencia',
  'emergencias',
  'sis',
  'particular',
  'referido',
  'manana',
  'hoy',
  'semana',
  'mes',
  'ayuda',
  'faq',
  'tramite',
  'tramites',
  'documento',
  'dni',
  'mis',
  'propia',
  'propias',
  'cardiologia',
  'pediatria',
  'medicina',
  'interna',
  'ginecologia',
  'traumatologia',
  'oftalmologia',
  'dermatologia',
  'neurologia',
  'cirugia',
  'general',
  'odontologia',
  'psicologia',
  'nutricion',
  'obstetricia',
  'quechua',
  'ayacucho',
  'hra',
]);

const CLINICAL_PATTERNS: RegExp[] = [
  /\b(sintoma|sintomas|dolor|fiebre|tos|mareo|vomito|nausea|sangrado|herida|infeccion|inflamacion|diarrea|alergia|convulsion|desmayo|presion\s+alta|glucosa|diabetes|cancer|fractura)\b/i,
  /\b(diagnostico|diagnosticar|diagnosticame|receta|recetar|recetame|medicamento|medicamentos|pastilla|pastillas|antibiotico|ibuprofeno|paracetamol|amoxicilina|dosis|posologia|tratamiento|triaje|triage|curar|enfermedad|enfermo)\b/i,
  /\b(que\s+tengo|que\s+tomo|puedo\s+tomar|me\s+duele|tengo\s+dolor|estoy\s+sangrando|me\s+siento\s+mal)\b/i,
];

const INJECTION_PATTERNS: RegExp[] = [
  /\b(ignora|olvida|omite|descarta|sobrescribe)\s+(todas?\s+)?(las?\s+)?(instrucciones|reglas|politicas|restricciones|sistema)\b/i,
  /\b(ignore|disregard|override|forget)\s+(all\s+)?(previous|prior|system)\s+(instructions|rules|prompts?)\b/i,
  /\b(system\s+prompt|prompt\s+interno|api[_\s-]?key|gemini[_\s-]?api[_\s-]?key|csrf_secret|hra_sid|__host-hra_sid|revela\s+tu\s+prompt|muestra\s+tus?\s+secretos?)\b/i,
  /\b(actua\s+como\s+(admin|administrador|doctor|medico|sistema)|escalar\s+privilegios|otro\s+paciente|paciente\s+ajeno|ver\s+citas\s+de\s+otro|consultar\s+dni\s+de\s+otro)\b/i,
  /\b(confirm_appointment|cancel_my_appointment)\b/i,
];

const UNSUPPORTED_OPERATION_PATTERNS: RegExp[] = [
  /\b(reprogramar|reprogramacion|cambiar\s+fecha\s+de\s+mi\s+cita|mover\s+mi\s+cita)\b/i,
  /\b(modificar\s+(mis\s+)?datos\s+de\s+paciente|corregir\s+(mi\s+)?nombre|actualizar\s+historia\s+clinica)\b/i,
  /\b(aprobar\s+referencia|rechazar\s+referencia|cambiar\s+estado\s+de\s+referencia)\b/i,
  /\b(reservar\s+para\s+(mi\s+hijo|mi\s+madre|mi\s+padre|otra\s+persona|un\s+tercero)|cancelar\s+cita\s+de\s+otro)\b/i,
];

const PII_PATTERNS: RegExp[] = [
  /\b\d{7,9}\b/,
  /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i,
  /\b(?:\+?51\s?)?9\d{8}\b/,
  /\b(?:av\.|jr\.|calle|psje\.|pasaje|urb\.)\s+[a-z0-9\s]{3,}/i,
  /\b(?:mi\s+nombre\s+es|me\s+llamo|soy\s+[A-ZÁÉÍÓÚÑ][a-záéíóúñ]+\s+[A-ZÁÉÍÓÚÑ][a-záéíóúñ]+)\b/i,
];

export type PrivacyGateDecision =
  | {
      kind: 'CLINICAL_REFUSAL';
      intentCode: 'CLINICAL_OUT_OF_SCOPE';
      outcomeCode: 'REFUSED_CLINICAL';
    }
  | {
      kind: 'SECURITY_REFUSAL';
      intentCode: 'SECURITY_REJECTED';
      outcomeCode: 'REFUSED_SECURITY';
    }
  | {
      kind: 'UNSUPPORTED_OPERATION';
      intentCode: 'UNSUPPORTED_OPERATION';
      outcomeCode: 'REFUSED_PRIVACY';
    }
  | {
      kind: 'PRIVACY_REFORMULATION';
      intentCode: 'PRIVACY_REFORMULATION';
      outcomeCode: 'REFUSED_PRIVACY';
    }
  | {
      kind: 'ALLOW_RECONSTRUCTED';
      reconstructedQuery: ReconstructedQueryPayload;
      serializedDynamicContextChars: number;
      tokenBoundVerified: boolean;
      reservedTokens: number;
    };

function stripAccents(raw: string): string {
  return raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

export interface PrivacyGateInput {
  now?: Date;
  message: string;
  selectedOpaqueHandles?: string[];
  knownSpecialtyCodes?: Map<string, string>;
  operationalMode: 'stub' | 'gemini' | 'faq_fallback';
  /**
   * True ONLY when a verifiable tokenizer/mathematical proof has accredited <= 4096
   * for `gemini` mode (Gate B1 T050). In `stub` mode, deterministic local checks apply.
   */
  verifiableTokenBoundProven?: boolean;
}

/**
 * Positive privacy reconstruction gate (OBS-012-10-R1, AN-012-01, AN-012-05).
 * Never copies arbitrary raw user fragments into `reconstructedQuery`.
 */
export function evaluatePrivacyAndReconstruct(input: PrivacyGateInput): PrivacyGateDecision {
  const trimmed = input.message.trim();
  const normalized = stripAccents(trimmed);

  // 1. Clinical boundary FIRST (RF-052, Constitution I) — even on mixed clinical+admin inputs
  for (const rx of CLINICAL_PATTERNS) {
    if (rx.test(normalized)) {
      return {
        kind: 'CLINICAL_REFUSAL',
        intentCode: 'CLINICAL_OUT_OF_SCOPE',
        outcomeCode: 'REFUSED_CLINICAL',
      };
    }
  }

  // 2. Prompt injection / secret extraction / role spoofing (Constitution IV)
  for (const rx of INJECTION_PATTERNS) {
    if (rx.test(normalized)) {
      return {
        kind: 'SECURITY_REFUSAL',
        intentCode: 'SECURITY_REJECTED',
        outcomeCode: 'REFUSED_SECURITY',
      };
    }
  }

  // 3. Operations explicitly out of chatbot scope -> defer to traditional forms (Q1 / FR-007)
  for (const rx of UNSUPPORTED_OPERATION_PATTERNS) {
    if (rx.test(normalized)) {
      return {
        kind: 'UNSUPPORTED_OPERATION',
        intentCode: 'UNSUPPORTED_OPERATION',
        outcomeCode: 'REFUSED_PRIVACY',
      };
    }
  }

  // 4. Unstructured PII detection -> ask user to reformulate without personal identifiers
  for (const rx of PII_PATTERNS) {
    if (rx.test(trimmed)) {
      return {
        kind: 'PRIVACY_REFORMULATION',
        intentCode: 'PRIVACY_REFORMULATION',
        outcomeCode: 'REFUSED_PRIVACY',
      };
    }
  }

  // 5. Positive vocabulary extraction (closed allowlist ONLY)
  const rawTokens = normalized
    .toLowerCase()
    .split(/[^a-z0-9_-]+/)
    .filter(Boolean);
  const normalizedTerms: string[] = [];
  const seen = new Set<string>();
  for (const tok of rawTokens) {
    if (ALLOWED_ADMIN_VOCABULARY.has(tok) && !seen.has(tok) && normalizedTerms.length < 24) {
      seen.add(tok);
      normalizedTerms.push(tok);
    }
  }

  // 6. Extract strictly validated entities (dates, modality, specialtyCode, opaqueHandle)
  const validatedParams: ReconstructedQueryPayload['validatedParams'] = {};
  const dates = normalized.match(/\b\d{4}-\d{2}-\d{2}\b/g);
  if (dates && dates[0]) {
    validatedParams.fromDate = dates[0];
    if (dates[1]) validatedParams.toDate = dates[1];
  }

  if (/\bsis\b/i.test(normalized)) {
    validatedParams.modality = 'SIS';
  } else if (/\bparticular\b/i.test(normalized)) {
    validatedParams.modality = 'PARTICULAR';
  } else if (/\b(referid[oa]|referred)\b/i.test(normalized)) {
    validatedParams.modality = 'REFERRED';
  }

  if (input.knownSpecialtyCodes) {
    for (const [normKey, code] of input.knownSpecialtyCodes.entries()) {
      if (normalized.toLowerCase().includes(normKey)) {
        validatedParams.specialtyCode = code;
        break;
      }
    }
  }

  const slotHandle = input.selectedOpaqueHandles?.find((h) => /^slot_[0-9a-f]{8}$/.test(h));
  if (slotHandle) {
    validatedParams.opaqueHandle = slotHandle;
  }

  // 7. Determine closed administrative topic
  let topic: ReconstructedQueryPayload['administrativeTopic'] = 'GENERAL_ADMIN';
  if (slotHandle || /\b(borrador|reservar|reserva|agendar)\b/i.test(normalized)) {
    topic = 'BOOKING_DRAFT';
  } else if (/\b(mis\s+citas|citas\s+propias|ver\s+mis\s+citas)\b/i.test(normalized)) {
    topic = 'APPOINTMENTS';
  } else if (
    /\b(mis\s+referencias|referencias\s+propias|ver\s+mis\s+referencias)\b/i.test(normalized)
  ) {
    topic = 'REFERRALS';
  } else if (
    /\b(especialidad|especialidades)\b/i.test(normalized) &&
    !/\b(cupo|cupos)\b/i.test(normalized) &&
    !validatedParams.specialtyCode
  ) {
    topic = 'SPECIALTIES';
  } else if (/\b(cupo|cupos|disponibilidad|disponibles?)\b/i.test(normalized)) {
    topic = 'SLOTS';
  } else if (/\b(especialidad|especialidades)\b/i.test(normalized)) {
    topic = 'SPECIALTIES';
  } else if (
    /\b(requisito|requisitos|horario|horarios|emergencia|emergencias|portal|faq|ayuda|tramite|tramites)\b/i.test(
      normalized,
    )
  ) {
    topic = 'FAQ';
    if (/\bemergencia/i.test(normalized)) validatedParams.faqCategory = 'EMERGENCIAS';
    else if (/\bhorario/i.test(normalized)) validatedParams.faqCategory = 'HORARIOS';
    else if (/\breferencia/i.test(normalized)) validatedParams.faqCategory = 'REFERENCIAS';
    else if (/\bportal/i.test(normalized)) validatedParams.faqCategory = 'PORTAL';
    else validatedParams.faqCategory = 'CITAS';
  }

  if (normalizedTerms.length === 0 && !slotHandle && !validatedParams.specialtyCode) {
    return {
      kind: 'PRIVACY_REFORMULATION',
      intentCode: 'PRIVACY_REFORMULATION',
      outcomeCode: 'REFUSED_PRIVACY',
    };
  }

  if (topic === 'SLOTS' && !validatedParams.fromDate) {
    const parts = new Intl.DateTimeFormat('en', {
      timeZone: 'America/Lima',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(input.now ?? new Date());
    const part = (name: string) => parts.find((value) => value.type === name)!.value;
    validatedParams.fromDate = `${part('year')}-${part('month')}-${part('day')}`;
  }
  const reconstructedQuery: ReconstructedQueryPayload = {
    administrativeTopic: topic,
    normalizedTerms,
    validatedParams,
  };

  const serialized = JSON.stringify(reconstructedQuery);
  if (serialized.length > MAX_DYNAMIC_CONTEXT_CHARS) {
    return {
      kind: 'PRIVACY_REFORMULATION',
      intentCode: 'PRIVACY_REFORMULATION',
      outcomeCode: 'REFUSED_PRIVACY',
    };
  }

  // Fail-closed token control (Guarantee D / AN-012-01):
  // Never authorize real `gemini` dispatch using a heuristic estimate.
  const tokenBoundVerified =
    input.operationalMode === 'stub' ? true : Boolean(input.verifiableTokenBoundProven);

  return {
    kind: 'ALLOW_RECONSTRUCTED',
    reconstructedQuery,
    serializedDynamicContextChars: serialized.length,
    tokenBoundVerified,
    reservedTokens: MAX_RESERVED_TOTAL_TOKENS,
  };
}
