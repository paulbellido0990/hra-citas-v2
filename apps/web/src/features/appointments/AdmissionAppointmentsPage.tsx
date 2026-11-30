import { AssistedBookingPage } from './AssistedBookingPage';
import { useState } from 'react';
import type { FormEvent } from 'react';
import { change, get, type Page } from '../medical-schedules/scheduling.api';
import {
  button,
  Feedback,
  Label,
  panel,
  SchedulingAccess,
  Select,
  timeFormat,
  useFeedback,
} from '../medical-schedules/SchedulingControls';

const dayInLima = new Intl.DateTimeFormat('es-PE', {
  timeZone: 'America/Lima',
  dateStyle: 'medium',
});

type Entry = {
  appointmentId: string;
  version: number;
  specialty: string;
  startsAt: string;
  endsAt: string;
  impactPending: boolean;
};
const base = '/admin/appointments';

function WorkList() {
  const [entries, setEntries] = useState<Page<Entry>>();
  const [selected, setSelected] = useState<Entry>();
  const feedback = useFeedback();
  async function load(cursor?: string) {
    await feedback.run(async () => {
      setEntries(await get<Page<Entry>>(base, { cursor }));
      setSelected(undefined);
    });
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    const result = new FormData(event.currentTarget).get('result');
    await feedback.run(async () => {
      await change('post', base + '/' + selected.appointmentId + '/outcome', {
        result,
        expectedVersion: selected.version,
        confirmed: true,
        reasonCode: result === 'ATTENDED' ? 'ATTENDANCE_CONFIRMED' : 'ABSENCE_CONFIRMED',
      });
      setEntries(await get<Page<Entry>>(base));
      setSelected(undefined);
    }, 'Resultado guardado.');
  }
  return (
    <section className={panel}>
      <h1 className="text-2xl font-bold">Citas asignadas a Admisión</h1>
      <button type="button" className={button} onClick={() => void load()} disabled={feedback.busy}>
        Consultar mi ámbito
      </button>
      <Feedback {...feedback} />
      {entries && (
        <p role="status">
          {entries.items.length
            ? 'Citas del ámbito vigente.'
            : 'No hay citas pendientes en este ámbito.'}
        </p>
      )}
      <ul className="space-y-3">
        {entries?.items.map((a) => (
          <li key={a.appointmentId} className="space-y-2 border-b border-slate-300 pb-2">
            <p>
              {a.specialty} · {dayInLima.format(new Date(a.startsAt))} ·{' '}
              <time dateTime={a.startsAt}>{timeFormat.format(new Date(a.startsAt))}</time>
            </p>
            {a.impactPending ? (
              <p>Afectación pendiente.</p>
            ) : (
              <button className={button} onClick={() => setSelected(a)}>
                Elegir cita de {a.specialty} a las {timeFormat.format(new Date(a.startsAt))}
              </button>
            )}
          </li>
        ))}
      </ul>
      {entries?.nextCursor && (
        <button className={button} onClick={() => void load(entries.nextCursor!)}>
          Página siguiente
        </button>
      )}
      {selected && (
        <form onSubmit={(event) => void submit(event)} className={panel}>
          <h2 className="text-lg font-semibold">Registrar resultado de {selected.specialty}</h2>
          <Select
            name="result"
            title="Resultado"
            options={[
              ['ATTENDED', 'Atendida'],
              ['NO_SHOW', 'No asistió'],
            ]}
          />
          <Label title="Confirmo el resultado para la cita seleccionada">
            <input type="checkbox" className="size-6" required />
          </Label>
          <button className={button} disabled={feedback.busy}>
            Registrar resultado
          </button>
        </form>
      )}
    </section>
  );
}

export function AdmissionAppointmentsPage() {
  return (
    <SchedulingAccess roles={['ADMISION_HRA']}>
      <WorkList />
      <AssistedBookingPage />
    </SchedulingAccess>
  );
}
