import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useAuth } from '../../app/AuthContext';
import { change, get } from '../medical-schedules/scheduling.api';
import {
  button,
  Feedback,
  field,
  Label,
  panel,
  timeFormat,
  useFeedback,
} from '../medical-schedules/SchedulingControls';

type Grant = {
  id: string;
  purpose: 'BOOK' | 'IMPACT_RESCHEDULE' | 'IMPACT_RESOLVE';
  modality: 'SIS' | 'PARTICULAR';
  appointmentId: string | null;
  expectedVersion: number | null;
  impactId?: string | null;
  startsAt: string;
  endsAt: string;
  specialty: string;
  eligibility: 'ELIGIBLE' | 'UNAVAILABLE';
};
const base = '/admin/appointments';
export function AssistedBookingPage() {
  const { state } = useAuth();
  const [grant, setGrant] = useState<Grant>();
  const feedback = useFeedback();
  if (state.status !== 'authenticated') return null;
  const employee = state.identity.account;
  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const id = String(new FormData(event.currentTarget).get('grant'));
    setGrant(undefined);
    await feedback.run(async () =>
      setGrant(await get<Grant>(base + '/assistance-grants/' + encodeURIComponent(id))),
    );
  }
  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!grant) return;
    await feedback.run(async () => {
      const operation =
        grant.purpose === 'BOOK'
          ? base
          : base +
            '/' +
            grant.appointmentId +
            (grant.purpose === 'IMPACT_RESOLVE' ? '/resolve-impact' : '/impact-reschedule');
      await change('post', operation, {
        grantId: grant.id,
        confirmed: true,
        ...(grant.purpose !== 'BOOK'
          ? { expectedVersion: grant.expectedVersion, reasonCode: 'SCHEDULE_IMPACT' }
          : {}),
        ...(grant.purpose === 'IMPACT_RESCHEDULE' ? { impactId: grant.impactId } : {}),
      });
      setGrant(undefined);
    }, 'Trámite confirmado.');
  }
  return (
    <section className={panel}>
      <h2 className="text-lg font-semibold">Trámite con conformidad del titular</h2>
      <p>
        Referencia de esta cuenta de Admisión para el titular{' '}
        <code className="break-all">{employee.id}</code>.
      </p>
      <form onSubmit={(e) => void search(e)} className="space-y-3">
        <Label title="Referencia de la conformidad">
          <input name="grant" className={field} required maxLength={36} />
        </Label>
        <button className={button} disabled={feedback.busy}>
          Consultar trámite asignado
        </button>
      </form>
      <Feedback {...feedback} />
      {grant && (
        <form onSubmit={(e) => void confirm(e)} className="space-y-3">
          <p>
            {grant.specialty} ·{' '}
            <time dateTime={grant.startsAt}>{timeFormat.format(new Date(grant.startsAt))}</time> ·{' '}
            {grant.modality} sintético
          </p>
          <p>
            {grant.purpose === 'BOOK'
              ? 'Reserva asistida'
              : grant.purpose === 'IMPACT_RESOLVE'
                ? 'Resolver conservando el cupo original'
                : 'Reprogramar por afectación'}
          </p>
          {grant.eligibility === 'ELIGIBLE' ? (
            <>
              <Label title="Confirmo la operación del trámite mostrado">
                <input type="checkbox" className="size-6" required />
              </Label>
              <button className={button} disabled={feedback.busy}>
                Confirmar trámite
              </button>
            </>
          ) : (
            <p role="status">El trámite no se puede confirmar en este momento.</p>
          )}
        </form>
      )}
      <Link
        className="inline-flex min-h-11 items-center text-sky-900 underline"
        to="/disponibilidad"
      >
        Consultar disponibilidad
      </Link>
    </section>
  );
}
