import { useRef, type FormEvent } from 'react';
import { createIdempotencyKey } from '../catalogs/catalogs.api';
import { httpClient } from '../../shared/api/httpClient';
import { button, Feedback, Label, useFeedback } from '../medical-schedules/SchedulingControls';
import { referralRoot, type WorkDetail } from './referrals.api';

export function ReferralReturnPanel({
  detail,
  refresh,
}: {
  detail: WorkDetail;
  refresh: () => Promise<void>;
}) {
  const keys = useRef(new Map<string, string>());
  const feedback = useFeedback();
  const { item, programming, consistencyIncident, pendingAttemptId } = detail;
  const returned = detail.return;
  const mayRecord =
    item.state === 'ACCEPTED' &&
    !consistencyIncident &&
    !pendingAttemptId &&
    ['ATTENDED', 'NO_SHOW'].includes(programming);
  if (!mayRecord && !returned) return null;
  async function command(action: 'return' | 'close') {
    const intent = action + ':' + item.version;
    const idempotencyKey = keys.current.get(intent) ?? createIdempotencyKey('referral-' + action);
    keys.current.set(intent, idempotencyKey);
    const payload = {
      expectedVersion: item.version,
      ...(action === 'close' ? { reasonCode: 'ADMINISTRATIVE_FOLLOWUP_COMPLETED' } : {}),
    };
    await feedback.run(
      async () => {
        await httpClient.post(referralRoot + '/' + item.referralId + '/' + action, payload, {
          idempotencyKey,
        });
        await refresh();
      },
      action === 'close' ? 'Referencia cerrada.' : 'Contrarreferencia registrada.',
    );
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (new FormData(event.currentTarget).has('confirmed')) void command('close');
  }
  return (
    <section className="space-y-3" aria-labelledby="referral-return-title">
      <h2 id="referral-return-title" className="text-xl font-semibold">
        Contrarreferencia y cierre
      </h2>
      {returned && (
        <div className="rounded-md border border-slate-500 p-3">
          <p>{returned.simulationLabel}</p>
          <p>
            Resultado registrado: {returned.outcome === 'ATTENDED' ? 'Atendida' : 'No asistió'}.
          </p>
        </div>
      )}
      {mayRecord && !returned && (
        <button
          type="button"
          className={button}
          disabled={feedback.busy}
          onClick={() => void command('return')}
        >
          Registrar contrarreferencia
        </button>
      )}
      {mayRecord && returned && (
        <form className="space-y-3" onSubmit={submit}>
          <p>Motivo: seguimiento administrativo completado.</p>
          <Label title="Confirmo el cierre administrativo">
            <input name="confirmed" type="checkbox" className="size-6" required />
          </Label>
          <button className={button} disabled={feedback.busy}>
            Cerrar referencia
          </button>
        </form>
      )}
      <Feedback {...feedback} />
    </section>
  );
}
