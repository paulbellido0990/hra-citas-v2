import { useState } from 'react';
import { useOutletContext } from 'react-router';
import type { LayoutOutletContext } from '../../app/Layout';
import { type SpecialtyDto } from '../catalogs/catalogs.api';
import { change, routes, type Physician } from './scheduling.api';
import {
  button,
  field,
  Feedback,
  formValues,
  grid,
  Label,
  panel,
  reasonOptions,
  Select,
  useFeedback,
} from './SchedulingControls';

export function PhysiciansPage({
  items,
  specialties,
  refresh,
}: {
  items: Physician[];
  specialties: SpecialtyDto[];
  refresh: () => Promise<void>;
}) {
  const outletContext = useOutletContext<LayoutOutletContext | null>();
  const liveMode = Boolean(outletContext?.liveMode);
  const [edit, setEdit] = useState<Physician>();
  const feedback = useFeedback();
  return (
    <section className={panel}>
      <h2 className="text-lg font-semibold">
        {liveMode ? 'Médicos especialistas' : 'Médicos sintéticos'}
      </h2>
      <ul className="space-y-2">
        {items.map((row) => (
          <li key={row.id}>
            <button
              type="button"
              onClick={() => {
                setEdit(row);
                requestAnimationFrame(() => document.getElementById('physician-code')?.focus());
              }}
              className="min-h-11 text-sky-900 underline"
            >
              Editar {row.displayName} ({row.code}, {row.isActive ? 'activo' : 'inactivo'})
            </button>
          </li>
        ))}
      </ul>
      <h3 className="font-semibold">{edit ? 'Editar médico' : 'Registrar médico'}</h3>
      <form
        key={edit?.id + ':' + edit?.version}
        className="space-y-4"
        onSubmit={(event) => {
          const read = formValues(event);
          const specialtyIds = new FormData(event.currentTarget).getAll('specialtyId').map(String);
          const input = { code: read('code'), displayName: read('displayName'), specialtyIds };
          void feedback.run(async () => {
            await change(
              edit ? 'patch' : 'post',
              routes.physicians + (edit ? '/' + edit.id : ''),
              edit
                ? {
                    ...input,
                    expectedVersion: edit.version,
                    isActive: read('active') === 'true',
                    reasonCode: read('reasonCode'),
                  }
                : input,
            );
            await refresh();
            setEdit(undefined);
          }, 'Médico guardado.');
        }}
      >
        <div className={grid}>
          <Label title="Código">
            <input
              id="physician-code"
              name="code"
              className={field}
              minLength={2}
              maxLength={32}
              defaultValue={edit?.code}
              required
            />
          </Label>
          <Label title={liveMode ? 'Nombre completo' : 'Nombre sintético'}>
            <input
              name="displayName"
              className={field}
              minLength={3}
              maxLength={120}
              defaultValue={edit?.displayName}
              required
            />
          </Label>
          {edit && (
            <>
              <Select
                name="active"
                title="Estado"
                defaultValue={String(edit.isActive)}
                options={[
                  ['true', 'Activo'],
                  ['false', 'Inactivo'],
                ]}
              />
              <Select name="reasonCode" title="Motivo del cambio" options={reasonOptions()} />
            </>
          )}
        </div>
        <fieldset className="space-y-1">
          <legend className="font-medium">Especialidades</legend>
          {specialties.map((item) => (
            <label key={item.id} className="flex min-h-11 items-center gap-2">
              <input
                type="checkbox"
                name="specialtyId"
                value={item.id}
                defaultChecked={edit?.specialtyIds.includes(item.id)}
              />{' '}
              {item.name}
            </label>
          ))}
        </fieldset>
        <div className="flex flex-wrap gap-2">
          <button className={button} disabled={feedback.busy}>
            Guardar médico
          </button>
          {edit && (
            <button
              type="button"
              className="min-h-11 px-3 underline"
              onClick={() => setEdit(undefined)}
            >
              Cancelar edición
            </button>
          )}
        </div>
      </form>
      <Feedback {...feedback} />
    </section>
  );
}
