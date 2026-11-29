import { useEffect, useRef, useState } from 'react';
import { type SpecialtyDto, type ConsultationRoomDto } from '../catalogs/catalogs.api';
import {
  change,
  get,
  routes,
  type Physician,
  type Schedule,
  type Policy,
  type Override,
  type Window,
} from './scheduling.api';
import {
  button,
  field,
  Feedback,
  formValues,
  grid,
  IntervalFields,
  Label,
  panel,
  reasonOptions,
  Select,
  states,
  useFeedback,
} from './SchedulingControls';

export function SchedulePreparationPage({
  items,
  physicians,
  rooms,
  specialties,
  refresh,
}: {
  items: Schedule[];
  physicians: Physician[];
  rooms: ConsultationRoomDto[];
  specialties: SpecialtyDto[];
  refresh: () => Promise<void>;
}) {
  const scheduleList = useRef<HTMLHeadingElement>(null);
  const [edit, setEdit] = useState<Schedule>();
  const [selected, setSelected] = useState('');
  const [specialty, setSpecialty] = useState('');
  const [policy, setPolicy] = useState<
    Pick<Policy, 'version' | 'slotMinutes' | 'horizonDays' | 'shifts'> & {
      override: Override | null;
    }
  >();
  const [draftWindows, setDraftWindows] = useState<Window[]>([]);
  const [owner, setOwner] = useState<Physician>();
  const feedback = useFeedback();
  const physicianOptions = physicians.map(
    (physician) => [physician.id, physician.displayName] as const,
  );
  const current = physicians.find((physician) => physician.id === selected);
  async function loadPolicy(date: string) {
    setPolicy(undefined);
    await feedback.run(async () =>
      setPolicy(await get(routes.policy, { view: 'preparation', date })),
    );
  }
  return (
    <section className={panel}>
      <h2 className="text-lg font-semibold">Preparación de agendas</h2>
      <form
        className="space-y-3"
        onSubmit={(event) => {
          const read = formValues(event);
          void loadPolicy(read('date'));
        }}
      >
        <Label title="Fecha para consultar parámetros">
          <input className={field} name="date" type="date" required />
        </Label>
        <button className={button} disabled={feedback.busy}>
          Consultar parámetros de preparación
        </button>
      </form>
      {policy && (
        <div>
          <p>
            Revisión {policy.version} · {policy.slotMinutes} min por cupo · Horizonte de{' '}
            {policy.horizonDays} días.
          </p>
          {policy.override && (
            <p>
              {policy.override.mode === 'CLOSED'
                ? 'Fecha cerrada por excepción.'
                : 'Fecha abierta por excepción.'}
            </p>
          )}
          <ul>
            {policy.shifts.map((s) => (
              <li key={s.code}>
                {s.code} · {s.startLocal}–{s.endLocal} · Hasta {s.maxCapacity} cupos
              </li>
            ))}
          </ul>
        </div>
      )}
      <section className="space-y-3">
        <h3 className="font-semibold">Disponibilidad del médico</h3>
        <Select
          title="Médico para disponibilidad"
          name="owner"
          value={owner?.id ?? ''}
          options={physicianOptions}
          onChange={(id) => {
            const found = physicians.find((row) => row.id === id);
            setOwner(found);
            setDraftWindows(found?.availability ?? []);
          }}
        />
        {owner && (
          <>
            <ul>
              {draftWindows.map((row, index) => (
                <li key={index}>
                  {row.date} · {row.startLocal}–{row.endLocal}{' '}
                  <button
                    type="button"
                    className="min-h-11 text-sky-900 underline"
                    aria-label={'Quitar ventana ' + row.date + ' ' + row.startLocal}
                    onClick={() => setDraftWindows(draftWindows.filter((_, i) => i !== index))}
                  >
                    Quitar
                  </button>
                </li>
              ))}
            </ul>
            <form
              className={grid}
              onSubmit={(event) => {
                const read = formValues(event);
                setDraftWindows([
                  ...draftWindows,
                  {
                    date: read('date'),
                    startLocal: read('startLocal'),
                    endLocal: read('endLocal'),
                  },
                ]);
              }}
            >
              <IntervalFields />
              <button className={button}>Añadir ventana</button>
            </form>
            <form
              className={grid}
              onSubmit={(event) => {
                const read = formValues(event);
                void feedback.run(async () => {
                  const updated = await change<Physician>(
                    'put',
                    routes.physicians + '/' + owner.id + '/availability',
                    {
                      expectedVersion: owner.version,
                      windows: draftWindows,
                      reasonCode: read('reasonCode'),
                    },
                  );
                  setOwner(updated);
                  await refresh();
                }, 'Disponibilidad del médico guardada.');
              }}
            >
              <Select
                title="Motivo de disponibilidad"
                name="reasonCode"
                options={reasonOptions()}
              />
              <button className={button} disabled={feedback.busy}>
                Guardar disponibilidad
              </button>
            </form>
          </>
        )}
      </section>
      <h3 className="font-semibold">{edit ? 'Editar agenda' : 'Nueva agenda'}</h3>
      <form
        key={edit?.id ?? 'new'}
        className="space-y-4"
        onSubmit={(event) => {
          const read = formValues(event);
          const capacity = Number(read('capacity'));
          const assignment = {
            physicianId: selected,
            specialtyId: specialty,
            roomId: read('roomId'),
            shiftCode: read('shiftCode'),
            date: read('date'),
            startLocal: read('startLocal'),
            endLocal: read('endLocal'),
          };
          void feedback.run(async () => {
            await change(
              edit ? 'patch' : 'post',
              routes.schedules + (edit ? '/' + edit.id : ''),
              edit
                ? {
                    ...assignment,
                    expectedVersion: edit.version,
                    ...(edit.capacity === capacity ? {} : { capacity }),
                    reasonCode: read('reasonCode'),
                  }
                : { ...assignment, capacity },
            );
            setEdit(undefined);
            setSelected('');
            setSpecialty('');
            await refresh();
          }, 'Agenda guardada.');
        }}
      >
        <div className={grid}>
          <Select
            title="Médico de la agenda"
            name="physicianId"
            value={selected}
            options={physicianOptions}
            onChange={(id) => {
              setSelected(id);
              setSpecialty('');
            }}
          />
          <Select
            title="Especialidad de la agenda"
            name="specialtyId"
            value={specialty}
            options={specialties
              .filter((item) => current?.specialtyIds.includes(item.id))
              .map((item) => [item.id, item.name])}
            onChange={setSpecialty}
          />
          <Select
            key={specialty}
            title="Consultorio"
            name="roomId"
            defaultValue={edit?.roomId}
            options={rooms
              .filter((item) => item.specialtyId === specialty)
              .map((item) => [item.id, item.name])}
          />
          <Label title="Código de turno">
            <input
              className={field}
              name="shiftCode"
              maxLength={16}
              defaultValue={edit?.shiftCode}
              required
            />
          </Label>
          <IntervalFields initial={edit} />
          <Label title="Capacidad">
            <input
              className={field}
              name="capacity"
              type="number"
              min={0}
              max={1440}
              defaultValue={edit?.capacity}
              required
            />
          </Label>
          {edit && (
            <Select name="reasonCode" title="Motivo de la edición" options={reasonOptions()} />
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <button className={button} disabled={feedback.busy}>
            Guardar agenda
          </button>
          {edit && (
            <button
              type="button"
              className="min-h-11 px-3 underline"
              onClick={() => {
                setEdit(undefined);
                setSelected('');
                setSpecialty('');
              }}
            >
              Cancelar edición
            </button>
          )}
        </div>
      </form>
      <h3 ref={scheduleList} tabIndex={-1} className="font-semibold">
        Agendas registradas
      </h3>
      {items.length === 0 && <p>No hay agendas registradas.</p>}
      <ul className="space-y-4">
        {items.map((row) => (
          <li key={row.id} className="space-y-2 border-t border-slate-300 pt-3">
            <p>
              {physicians.find((physician) => physician.id === row.physicianId)?.displayName} ·{' '}
              {row.date} · {row.startLocal}–{row.endLocal} · {states[row.state]} · {row.capacity}{' '}
              cupos
            </p>
            {row.state !== 'PUBLISHED' && (
              <button
                type="button"
                className="min-h-11 text-sky-900 underline"
                onClick={() => {
                  setSelected(row.physicianId);
                  setSpecialty(row.specialtyId);
                  setEdit(row);
                  requestAnimationFrame(() =>
                    document
                      .querySelector<HTMLSelectElement>('select[name="physicianId"]')
                      ?.focus(),
                  );
                }}
              >
                Editar agenda del {row.date} a las {row.startLocal}
              </button>
            )}
            <form
              className="flex flex-wrap items-end gap-2"
              onSubmit={(event) => {
                const transition = (event.nativeEvent as SubmitEvent).submitter?.getAttribute(
                  'value',
                );
                const read = formValues(event);
                if (!transition) return;
                void feedback.run(
                  async () => {
                    await change('post', routes.schedules + '/' + row.id + '/' + transition, {
                      expectedVersion: row.version,
                      reasonCode: read('reasonCode'),
                    });
                    await refresh();
                    scheduleList.current?.focus();
                  },
                  transition === 'publish'
                    ? 'Agenda publicada.'
                    : transition === 'withdraw'
                      ? 'Agenda retirada.'
                      : 'Reanudación registrada.',
                );
              }}
            >
              <Select
                name="reasonCode"
                title={'Motivo para agenda del ' + row.date + ' a las ' + row.startLocal}
                options={reasonOptions()}
              />
              {row.state !== 'PUBLISHED' && (
                <button className={button} value="publish" disabled={feedback.busy}>
                  Publicar agenda
                </button>
              )}
              {row.state === 'PUBLISHED' && (
                <>
                  <button className={button} value="withdraw" disabled={feedback.busy}>
                    Retirar agenda
                  </button>
                  <button className={button} value="resume" disabled={feedback.busy}>
                    Reanudar oferta
                  </button>
                </>
              )}
            </form>
          </li>
        ))}
      </ul>
      <Feedback {...feedback} />
    </section>
  );
}

export function SchedulingPolicyPanel() {
  const [policy, setPolicy] = useState<Policy>();
  const [shifts, setShifts] = useState<Policy['shifts']>([]);
  const [overrides, setOverrides] = useState<Policy['overrides']>([]);
  const feedback = useFeedback();
  const load = (next: Policy) => {
    setPolicy(next);
    setShifts(next.shifts);
    setOverrides(next.overrides);
  };
  useEffect(() => {
    let active = true;
    void get<Policy>(routes.policy)
      .then((next) => {
        if (active) load(next);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);
  if (!policy)
    return (
      <section className={panel}>
        <h2 className="text-lg font-semibold">Parámetros de la demostración</h2>
        <button
          className={button}
          disabled={feedback.busy}
          onClick={() => void feedback.run(async () => load(await get(routes.policy)))}
        >
          Cargar parámetros
        </button>
        <Feedback {...feedback} />
      </section>
    );
  return (
    <section className={panel}>
      <h2 className="text-lg font-semibold">Parámetros de la demostración</h2>
      <p>
        Revisión {policy.version} · Hora de Lima. Los horarios configurados corresponden a la
        demostración.
      </p>
      <form
        key={policy.version}
        className="space-y-4"
        onSubmit={(event) => {
          const read = formValues(event);
          const weekdays = new FormData(event.currentTarget).getAll('weekday').map(Number);
          void feedback.run(
            async () =>
              load(
                await change('put', routes.policy, {
                  expectedVersion: policy.version,
                  reasonCode: read('reasonCode'),
                  zone: 'America/Lima',
                  horizonDays: Number(read('horizonDays')),
                  slotMinutes: Number(read('slotMinutes')),
                  weekdays,
                  effectiveUntil: read('effectiveUntil')
                    ? read('effectiveUntil') + ':00-05:00'
                    : null,
                  shifts,
                  overrides,
                }),
              ),
            'Política actualizada.',
          );
        }}
      >
        <div className={grid}>
          <Label title="Horizonte en días">
            <input
              className={field}
              type="number"
              name="horizonDays"
              min={1}
              max={3650}
              defaultValue={policy.horizonDays}
              required
            />
          </Label>
          <Label title="Minutos por cupo">
            <input
              className={field}
              type="number"
              name="slotMinutes"
              min={1}
              max={1440}
              defaultValue={policy.slotMinutes}
              required
            />
          </Label>
          <Label title="Fin de vigencia en Lima (opcional)">
            <input
              className={field}
              type="datetime-local"
              name="effectiveUntil"
              defaultValue={
                policy.effectiveUntil
                  ? new Date(new Date(policy.effectiveUntil).getTime() - 18_000_000)
                      .toISOString()
                      .slice(0, 16)
                  : ''
              }
            />
          </Label>
          <Select
            name="reasonCode"
            title="Motivo del cambio de política"
            options={reasonOptions()}
          />
        </div>
        <fieldset>
          <legend className="font-medium">Días de atención</legend>
          <div className="flex flex-wrap gap-3">
            {['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'].map(
              (day, i) => (
                <label key={day} className="flex min-h-11 items-center gap-2">
                  <input
                    type="checkbox"
                    name="weekday"
                    value={i + 1}
                    defaultChecked={policy.weekdays.includes(i + 1)}
                  />
                  {day}
                </label>
              ),
            )}
          </div>
        </fieldset>
        {shifts.map((shift, i) => {
          function update(next: Partial<typeof shift>) {
            setShifts(shifts.map((row, index) => (i === index ? { ...row, ...next } : row)));
          }
          return (
            <fieldset className={grid} key={i}>
              <legend className="font-medium">Turno {i + 1}</legend>
              <Label title="Código de turno">
                <input
                  className={field}
                  value={shift.code}
                  maxLength={16}
                  required
                  onChange={(event) => update({ code: event.currentTarget.value })}
                />
              </Label>
              <Label title="Inicio de turno">
                <input
                  className={field}
                  type="time"
                  value={shift.startLocal}
                  required
                  onChange={(event) => update({ startLocal: event.currentTarget.value })}
                />
              </Label>
              <Label title="Fin de turno">
                <input
                  className={field}
                  type="time"
                  value={shift.endLocal}
                  required
                  onChange={(event) => update({ endLocal: event.currentTarget.value })}
                />
              </Label>
              <Label title="Capacidad máxima del turno">
                <input
                  className={field}
                  type="number"
                  value={shift.maxCapacity}
                  min={0}
                  max={1440}
                  required
                  onChange={(event) => update({ maxCapacity: Number(event.currentTarget.value) })}
                />
              </Label>
              <button
                className="min-h-11 underline"
                type="button"
                onClick={() => setShifts(shifts.filter((_, index) => i !== index))}
              >
                Quitar turno {i + 1}
              </button>
            </fieldset>
          );
        })}
        <button
          type="button"
          className="min-h-11 underline"
          onClick={() =>
            setShifts([
              ...shifts,
              { code: '', startLocal: '08:00', endLocal: '12:00', maxCapacity: 0 },
            ])
          }
        >
          Añadir turno
        </button>
        {overrides.map((override, i) => {
          function update(next: Override) {
            setOverrides(overrides.map((row, index) => (i === index ? next : row)));
          }
          return (
            <fieldset className={grid} key={i}>
              <legend className="font-medium">Excepción de calendario {i + 1}</legend>
              <Label title="Fecha de excepción">
                <input
                  className={field}
                  type="date"
                  value={override.date}
                  required
                  onChange={(event) => update({ ...override, date: event.currentTarget.value })}
                />
              </Label>
              <Select
                title="Modo de excepción"
                name={'mode-' + i}
                value={override.mode}
                options={[
                  ['CLOSED', 'Cerrada'],
                  ['OPEN', 'Abierta'],
                ]}
                onChange={(mode) =>
                  update(
                    mode === 'OPEN'
                      ? { date: override.date, mode, shiftCodes: [] }
                      : { date: override.date, mode: 'CLOSED' },
                  )
                }
              />
              {override.mode === 'OPEN' && (
                <div>
                  {shifts
                    .filter((shift) => shift.code)
                    .map((shift) => (
                      <label className="flex min-h-11 items-center gap-2" key={shift.code}>
                        <input
                          type="checkbox"
                          checked={override.shiftCodes.includes(shift.code)}
                          onChange={(event) =>
                            update({
                              ...override,
                              shiftCodes: event.currentTarget.checked
                                ? [...override.shiftCodes, shift.code]
                                : override.shiftCodes.filter((code) => code !== shift.code),
                            })
                          }
                        />
                        {shift.code}
                      </label>
                    ))}
                </div>
              )}
              <button
                type="button"
                className="min-h-11 underline"
                onClick={() => setOverrides(overrides.filter((_, index) => i !== index))}
              >
                Quitar excepción {i + 1}
              </button>
            </fieldset>
          );
        })}
        <div className="flex flex-wrap gap-4">
          <button
            type="button"
            className="min-h-11 underline"
            onClick={() => setOverrides([...overrides, { date: '', mode: 'CLOSED' }])}
          >
            Añadir excepción
          </button>
          <button className={button} disabled={feedback.busy}>
            Guardar política
          </button>
        </div>
      </form>
      <Feedback {...feedback} />
    </section>
  );
}
