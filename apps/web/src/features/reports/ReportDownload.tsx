import { useEffect, useRef, useState } from 'react';
import { ApiClientError, httpClient } from '../../shared/api/httpClient';

export function ReportDownload({
  family,
  seal,
  reportSignal,
  onRejected,
}: {
  family: 'appointments' | 'referrals';
  seal: string | null;
  reportSignal: AbortSignal;
  onRejected: (status: number) => void;
}) {
  const work = useRef<AbortController | null>(null);
  const url = useRef<string | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(
    () => () => {
      work.current?.abort();
      if (url.current) URL.revokeObjectURL(url.current);
      window.clearTimeout(timer.current);
    },
    [],
  );

  async function download() {
    if (busy || !seal || reportSignal.aborted) return;
    const controller = new AbortController();
    work.current = controller;
    const signal = AbortSignal.any([controller.signal, reportSignal]);
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const { bytes, filename } = await httpClient.postCsv(family, seal, signal);
      signal.throwIfAborted();
      if (url.current) URL.revokeObjectURL(url.current);
      window.clearTimeout(timer.current);
      const link = document.createElement('a');
      const target = URL.createObjectURL(new Blob([bytes], { type: 'text/csv;charset=utf-8' }));
      url.current = target;
      link.href = target;
      link.download = filename;
      document.body.append(link);
      link.click();
      link.remove();
      timer.current = window.setTimeout(() => {
        URL.revokeObjectURL(target);
        if (url.current === target) url.current = null;
      }, 0);
      setNotice('Archivo CSV verificado.');
    } catch (cause) {
      if (!signal.aborted) {
        setError('No fue posible descargar el CSV.');
        if (cause instanceof ApiClientError && [401, 403, 409].includes(cause.status))
          onRejected(cause.status);
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }
  return (
    <div className="space-y-2">
      <button
        type="button"
        className="min-h-11 rounded bg-sky-900 px-4 text-white disabled:opacity-60"
        disabled={!seal || busy || reportSignal.aborted}
        onClick={() => void download()}
      >
        Descargar CSV
      </button>
      {busy && <p role="status">Verificando descarga…</p>}
      {notice && <p role="status">{notice}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
