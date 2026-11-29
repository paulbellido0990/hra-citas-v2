import { useState } from 'react';
import type { ConsultationRoomDto } from '../catalogs/catalogs.api';
import { change, routes, type Exception, type Physician, type Schedule } from './scheduling.api';
import {
  button,
  Feedback,
  formValues,
  grid,
  IntervalFields,
  panel,
  reasonOptions,
  Select,
  useFeedback,
} from './SchedulingControls';

export function ScheduleExceptionsPage({
  items,
  physicians,
  rooms,
  schedules,
  refresh,
}: {
  items: Exception[];
  physicians: Physician[];
  rooms: ConsultationRoomDto[];
  schedules: Schedule[];
  refresh: () => Promise<void>;
}) {
  const feedback = useFeedback();
  const [type, setType] = useState('');
  const labels = { SCHEDULE: 'Agenda', PHYSICIAN: 'Médico', ROOM: 'Consultorio' };
  const options = {
    SCHEDULE: schedules.map((row) => [row.id, row.date + ' · ' + row.startLocal] as const),
    PHYSICIAN: physicians.map((row) => [row.id, row.displayName] as const),
    ROOM: rooms.map((row) => [row.id, row.name] as const),
  };
  return (
    <section className={panel}>
      <h2 className="text-lg font-semibold">Bloqueos y excepciones</h2>
      <p>
        Al levantar un bloqueo, reanuda la agenda expresamente para volver a ofrecer cupos
        elegibles.
      </p>
      <form
        className="space-y-4"
        onSubmit={(event) => {
          const read = formValues(event);
          void feedback.run(async () => {
            await change('post', routes.exceptions, {
              targetType: type,
              targetId: read('targetId'),
              date: read('date'),
              startLocal: read('startLocal'),
              endLocal: read('endLocal'),
              reasonCode: read('reasonCode'),
            });
            await refresh();
          }, 'Bloqueo registrado.');
        }}
      >
        <div className={grid}>
          <Select
            name="targetType"
            title="Tipo de recurso"
            options={Object.entries(labels)}
            value={type}
            onChange={setType}
          />
          <Select
            key={type}
            name="targetId"
            title="Recurso a bloquear"
            options={options[type as keyof typeof options] ?? []}
          />
          <IntervalFields />
          <Select name="reasonCode" title="Motivo del bloqueo" options={reasonOptions()} />
        </div>
        <button className={button} disabled={feedback.busy}>
          Registrar bloqueo
        </button>
      </form>
      <ul className="space-y-4">
        {items.map((row) => (
          <li key={row.id} className="border-t border-slate-300 pt-3">
            <p>
              {row.date} · {row.startLocal}–{row.endLocal} · {labels[row.targetType]}{' '}
              {options[row.targetType].find(([id]) => id === row.targetId)?.[1]}
            </p>
            {row.endedAt ? (
              <p>Levantado</p>
            ) : (
              <form
                className={grid}
                onSubmit={(event) => {
                  const read = formValues(event);
                  void feedback.run(async () => {
                    await change('post', routes.exceptions + '/' + row.id + '/end', {
                      reasonCode: read('reasonCode'),
                    });
                    await refresh();
                  }, 'Bloqueo levantado. La oferta no se reanuda automáticamente.');
                }}
              >
                <Select
                  name="reasonCode"
                  title="Motivo para levantar el bloqueo"
                  options={reasonOptions()}
                />
                <button className={button} disabled={feedback.busy}>
                  Levantar bloqueo
                </button>
              </form>
            )}
          </li>
        ))}
      </ul>
      <Feedback {...feedback} />
    </section>
  );
}
