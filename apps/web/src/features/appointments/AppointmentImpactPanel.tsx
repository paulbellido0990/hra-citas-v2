import { useState, type FormEvent } from 'react';
import { AssistanceConsentForm } from './AssistanceConsentForm';
import { change, get, routes, type Offer } from '../medical-schedules/scheduling.api';
import {
  button,
  field,
  Feedback,
  Label,
  panel,
  timeFormat,
  useFeedback,
} from '../medical-schedules/SchedulingControls';

type Detail = {
  appointment: {
    appointmentId: string;
    assignmentId: string;
    slotId: string;
    version: number;
    state: string;
    modality: 'SIS' | 'PARTICULAR';
  };
  impacts: { id: string; resolvedAt: string | null }[];
};
export function AppointmentImpactPanel({
  appointmentId,
  onChanged,
}: {
  appointmentId: string;
  onChanged: () => Promise<void>;
}) {
  const [detail, setDetail] = useState<Detail>();
  const [offer, setOffer] = useState<Offer>();
  const [date, setDate] = useState('');
  const [target, setTarget] = useState('');
  const feedback = useFeedback();
  const load = async () => setDetail(await get<Detail>('/appointments/' + appointmentId));
  const a = detail?.appointment;
  const impactIds = detail?.impacts.filter((i) => !i.resolvedAt).map((i) => i.id) ?? [];
  const impacted = impactIds.length > 0;
  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await feedback.run(async () => {
      setTarget('');
      setOffer(await get<Offer>(routes.availability, { date }));
    });
  }
  async function mutate(event: FormEvent<HTMLFormElement>, operation: 'cancel' | 'reschedule') {
    event.preventDefault();
    if (!a) return;
    await feedback.run(
      async () => {
        await change('post', '/appointments/' + appointmentId + '/' + operation, {
          expectedVersion: a.version,
          confirmed: true,
          ...(operation === 'reschedule'
            ? { targetSlotId: target, reasonCode: 'PATIENT_REQUEST' }
            : {}),
        });
        await load();
        await onChanged();
      },
      operation === 'cancel' ? 'Cita cancelada.' : 'Cita reprogramada.',
    );
  }
  return (
    <div className="space-y-3">
      {!detail && (
        <button className={button} disabled={feedback.busy} onClick={() => void feedback.run(load)}>
          Ver opciones de la cita
        </button>
      )}
      <Feedback {...feedback} />
      {a?.state === 'CONFIRMED' && (
        <div className={panel}>
          <form onSubmit={(e) => void mutate(e, 'cancel')} className="space-y-3">
            <Label title="Confirmo que quiero cancelar esta cita">
              <input type="checkbox" className="size-6" required />
            </Label>
            <button className={button} disabled={feedback.busy}>
              Cancelar cita
            </button>
          </form>
          {impacted && (
            <div className={panel}>
              <h3 className="font-semibold">
                Conservar el cupo original si vuelve a ser atendible
              </h3>
              <AssistanceConsentForm
                payload={{
                  purpose: 'IMPACT_RESOLVE',
                  appointmentId,
                  sourceAssignmentId: a.assignmentId,
                  targetSlotId: a.slotId,
                  expectedVersion: a.version,
                  modality: a.modality,
                  impactIds,
                }}
              />
            </div>
          )}
          <form onSubmit={(e) => void search(e)} className="space-y-3">
            <Label title="Fecha alternativa">
              <input
                className={field}
                type="date"
                required
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
            </Label>
            <button className={button} disabled={feedback.busy}>
              Buscar otro cupo
            </button>
          </form>
          {offer && (
            <div className="space-y-3">
              <Label title="Cupo alternativo">
                <select
                  className={field}
                  value={target}
                  onChange={(e) => setTarget(e.target.value)}
                >
                  <option value="">Seleccionar cupo</option>
                  {offer.items.map((slot) => (
                    <option key={slot.id} value={slot.id}>
                      {slot.specialtyName} · {timeFormat.format(new Date(slot.startsAt))}
                    </option>
                  ))}
                </select>
              </Label>
              {offer.nextCursor && (
                <button
                  className={button}
                  onClick={() =>
                    void feedback.run(async () => {
                      setTarget('');
                      setOffer(
                        await get<Offer>(routes.availability, { date, cursor: offer.nextCursor! }),
                      );
                    })
                  }
                >
                  Página siguiente de cupos
                </button>
              )}
              {target &&
                (impacted ? (
                  <AssistanceConsentForm
                    key={target}
                    payload={{
                      purpose: 'IMPACT_RESCHEDULE',
                      appointmentId,
                      sourceAssignmentId: a.assignmentId,
                      targetSlotId: target,
                      expectedVersion: a.version,
                      modality: a.modality,
                      impactId: impactIds[0],
                    }}
                  />
                ) : (
                  <form onSubmit={(e) => void mutate(e, 'reschedule')} className="space-y-3">
                    <Label title="Confirmo el cambio al cupo seleccionado">
                      <input type="checkbox" className="size-6" required />
                    </Label>
                    <button className={button} disabled={feedback.busy}>
                      Reprogramar cita
                    </button>
                  </form>
                ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
