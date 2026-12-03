import { useEffect, useId, useRef, useState } from 'react';
import { ApiClientError } from '../../shared/api/httpClient';

function dateProblem(values: Pick<FormData, 'get'>) {
  const from = values.get('from');
  const to = values.get('to');
  if (!from && !to) return;
  if (!from || !to) return { status: 400, message: 'Completa ambas fechas del periodo.' };
  const first = Date.parse(from + 'T00:00:00Z');
  const last = Date.parse(to + 'T00:00:00Z');
  if (!Number.isFinite(first) || !Number.isFinite(last))
    return { status: 400, message: 'Revisa las fechas del periodo.' };
  if (first > last) return { status: 400, message: 'Revisa el orden de las fechas.' };
  if (last - first >= 31 * 86_400_000)
    return { status: 422, message: 'El periodo admite hasta 31 días.' };
}

export function useReportSearchError() {
  const [error, setError] = useState<{ message: string; date?: true }>();
  const summary = useRef<HTMLParagraphElement>(null);
  const id = useId();

  useEffect(() => {
    if (error) summary.current?.focus();
  }, [error]);

  return {
    error: error?.message,
    summaryProps: { id, ref: summary },
    dateProps: {
      'aria-invalid': error?.date ? true : undefined,
      'aria-describedby': error?.date ? id : undefined,
    },
    clear: () => setError(undefined),
    showGeneral: (message: string) => setError({ message }),
    clearCorrectedDateError(form: HTMLFormElement) {
      if (error?.date && dateProblem(new FormData(form))?.message !== error.message)
        setError(undefined);
    },
    show(cause: unknown, values: URLSearchParams, fallback: string) {
      const problem = dateProblem(values);
      if (problem && cause instanceof ApiClientError && cause.status === problem.status) {
        setError({ message: problem.message, date: true });
      } else {
        setError({ message: fallback });
      }
    },
  };
}
