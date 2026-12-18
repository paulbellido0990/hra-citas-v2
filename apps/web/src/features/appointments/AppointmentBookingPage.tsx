import { AssistanceConsentForm } from './AssistanceConsentForm';
import { useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useOutletContext, useSearchParams } from 'react-router';
import type { LayoutOutletContext } from '../../app/Layout';
import { Journey } from '../../shared/ui/Journey';
import { Icon } from '../../shared/ui/Icon';
import type { Slot } from '../medical-schedules/scheduling.api';
import { createIdempotencyKey } from '../catalogs/catalogs.api';
import { httpClient } from '../../shared/api/httpClient';
import {
  button,
  Feedback,
  Label,
  panel,
  SchedulingAccess,
  Select,
  useFeedback,
} from '../medical-schedules/SchedulingControls';

type Result = { appointmentId: string; ticketId: string };

function Booking() {
  const outletContext = useOutletContext<LayoutOutletContext | null>();
  const liveMode = Boolean(outletContext?.liveMode);
  const [query] = useSearchParams();
  const slotId = query.get('cupo') ?? '';
  const location = useLocation();
  const selection = (location.state as { selectedSlot?: Slot } | null)?.selectedSlot;
  const selectedSlot = selection?.id === slotId ? selection : undefined;
  const [result, setResult] = useState<Result>();
  const [assistedModality, setAssistedModality] = useState('SIS');
  const feedback = useFeedback();
  const previous = useRef<{ intent: string; key: string } | null>(null);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const modality = form.get('modality');
    const payload = {
      targetSlotId: slotId,
      modality,
      confirmed: true,
      ...(modality === 'PARTICULAR' ? { acceptsDemoTerms: form.has('demo') } : {}),
    };
    const intent = JSON.stringify(payload);
    if (previous.current?.intent !== intent)
      previous.current = { intent, key: createIdempotencyKey('booking') };
    const key = previous.current.key;
    await feedback.run(async () => {
      const { data } = await httpClient.post<Result, typeof payload>('/appointments', payload, {
        idempotencyKey: key,
      });
      setResult(data);
    }, 'Cita confirmada.');
  }
  return (
    <section className={panel}>
      <Journey current={result ? 3 : 2} />
      <h1 className="text-2xl font-bold">Confirmar reserva</h1>
      {!slotId && (
        <div className="hra-feedback">
          <Icon name="calendar" />
          <p>Primero elige un cupo disponible para continuar con tu reserva.</p>
        </div>
      )}
      {selectedSlot && !result && (
        <div className="hra-booking-summary">
          <Icon name="calendar" />
          <div>
            <strong>{selectedSlot.specialtyName}</strong>
            <p>{selectedSlot.physicianName}</p>
            <p>
              {selectedSlot.date} ·{' '}
              {new Intl.DateTimeFormat('es-PE', {
                timeZone: 'America/Lima',
                hour: '2-digit',
                minute: '2-digit',
              }).format(new Date(selectedSlot.startsAt))}
            </p>
          </div>
          <span>La disponibilidad se valida al confirmar.</span>
        </div>
      )}
      {slotId && !result && (
        <form onSubmit={(event) => void submit(event)} className="space-y-4">
          <Select
            name="modality"
            title="Modalidad"
            options={[
              ['SIS', liveMode ? 'Seguro Integral de Salud (SIS)' : 'SIS sintético'],
              ['PARTICULAR', liveMode ? 'Atención particular' : 'Particular sintético'],
            ]}
          />
          <Label
            title={
              liveMode
                ? 'Confirmo los términos de atención particular (el pago se realiza presencialmente en caja del HRA)'
                : 'Entiendo que la modalidad particular es una simulación sin pago'
            }
          >
            <input name="demo" type="checkbox" className="size-6" />
          </Label>
          <Label title="Confirmo la reserva del cupo seleccionado">
            <input name="confirmed" type="checkbox" className="size-6" required />
          </Label>
          <button className={button} disabled={feedback.busy}>
            Confirmar reserva
          </button>
        </form>
      )}
      <Feedback {...feedback} />
      {slotId && !result && (
        <details className="space-y-3">
          <summary className="cursor-pointer font-semibold">Solicitar reserva asistida</summary>
          <Select
            name="assistedModality"
            title="Modalidad de reserva asistida"
            value={assistedModality}
            onChange={setAssistedModality}
            options={[
              ['SIS', liveMode ? 'Seguro Integral de Salud (SIS)' : 'SIS sintético'],
              ['PARTICULAR', liveMode ? 'Atención particular' : 'Particular sintético'],
            ]}
          />
          {assistedModality && (
            <AssistanceConsentForm
              key={assistedModality}
              requireDemoTerms={assistedModality === 'PARTICULAR'}
              payload={{ purpose: 'BOOK', targetSlotId: slotId, modality: assistedModality }}
            />
          )}
        </details>
      )}
      {result && (
        <div className="hra-feedback">
          <Icon name="check" />
          <strong>Tu reserva fue confirmada.</strong>
          <p>Consulta tu ticket para revisar la información vigente de la atención.</p>
        </div>
      )}
      {result && (
        <Link
          className={button}
          to={`/mis-citas/${result.appointmentId}/tickets/${result.ticketId}`}
        >
          Ver ticket
        </Link>
      )}
      <p>
        <Link
          className="inline-flex min-h-11 items-center text-sky-900 underline"
          to="/disponibilidad"
        >
          Volver a disponibilidad
        </Link>
      </p>
    </section>
  );
}

export function AppointmentBookingPage() {
  return (
    <SchedulingAccess roles={['PACIENTE']}>
      <Booking />
    </SchedulingAccess>
  );
}
