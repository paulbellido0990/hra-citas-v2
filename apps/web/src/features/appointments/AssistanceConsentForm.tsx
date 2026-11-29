import { useState, type FormEvent } from 'react';
import { change } from '../medical-schedules/scheduling.api';
import {
  button,
  field,
  Label,
  Feedback,
  useFeedback,
} from '../medical-schedules/SchedulingControls';

export function AssistanceConsentForm({ payload }: { payload: Record<string, unknown> }) {
  const [reference, setReference] = useState('');
  const feedback = useFeedback();
  async function issue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const employeeAccountId = String(new FormData(event.currentTarget).get('employee'));
    await feedback.run(async () => {
      const grant = await change<{ id: string }>('post', '/appointments/assistance-grants', {
        ...payload,
        employeeAccountId,
        confirmed: true,
      });
      setReference(grant.id);
    }, 'Conformidad emitida.');
  }
  return (
    <div className="space-y-3">
      {reference ? (
        <>
          <p role="status">
            Comparte esta referencia con el personal asignado. Vigencia de 15 minutos.
          </p>
          <code className="break-all">{reference}</code>
          <button
            className={button}
            disabled={feedback.busy}
            onClick={() =>
              void feedback.run(async () => {
                await change(
                  'post',
                  '/appointments/assistance-grants/' + reference + '/revoke',
                  {},
                );
                setReference('');
              }, 'Conformidad revocada.')
            }
          >
            Revocar conformidad
          </button>
        </>
      ) : (
        <form onSubmit={(e) => void issue(e)} className="space-y-3">
          <Label title="Referencia del empleado asignado">
            <input name="employee" className={field} required maxLength={36} />
          </Label>
          <Label title="Otorgo mi conformidad expresa para el trámite indicado">
            <input type="checkbox" required />
          </Label>
          <button className={button} disabled={feedback.busy}>
            Autorizar a Admisión
          </button>
        </form>
      )}
      <Feedback {...feedback} />
    </div>
  );
}
