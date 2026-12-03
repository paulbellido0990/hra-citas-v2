import { useEffect, useRef, useState } from 'react';

export type ReviewedReport<T> = { report: T; exportSeal: string | null; signal: AbortSignal };

export function useReportDownloadState<T>() {
  const request = useRef<AbortController | null>(null);
  const expiry = useRef<number | undefined>(undefined);
  const started = useRef(0);
  const [reviewed, setReviewed] = useState<ReviewedReport<T>>();
  const [stale, setStale] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(
    () => () => {
      request.current?.abort();
      window.clearTimeout(expiry.current);
    },
    [],
  );

  function begin() {
    request.current?.abort();
    window.clearTimeout(expiry.current);
    const next = new AbortController();
    request.current = next;
    started.current = performance.now();
    setReviewed(undefined);
    setStale(false);
    setBusy(true);
    return next.signal;
  }

  function finish(signal: AbortSignal, data?: { report: T; exportSeal: string | null }) {
    if (signal.aborted || request.current?.signal !== signal) return;
    if (data) {
      setReviewed({ ...data, signal });
      if (data.exportSeal)
        expiry.current = window.setTimeout(
          () => {
            if (request.current?.signal === signal) invalidate();
          },
          Math.max(0, 300_000 - (performance.now() - started.current)),
        );
    }
    setBusy(false);
  }

  function invalidate(markStale = false, discardProjection = false) {
    request.current?.abort();
    window.clearTimeout(expiry.current);
    setBusy(false);
    setReviewed((current) =>
      !discardProjection && current ? { ...current, exportSeal: null } : undefined,
    );
    if (markStale && reviewed) setStale(true);
  }

  return { reviewed, stale, busy, begin, finish, invalidate };
}
