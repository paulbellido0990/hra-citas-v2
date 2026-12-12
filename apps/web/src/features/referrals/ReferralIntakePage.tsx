import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { catalogsApi, createIdempotencyKey, type SpecialtyDto } from '../catalogs/catalogs.api';
import { httpClient } from '../../shared/api/httpClient';
import { ReferralSimulationLabel, ReferralValidationMessage } from './ReferralFeedback';
import {
  button,
  field,
  Feedback,
  grid,
  Label,
  panel,
  SchedulingAccess,
  useFeedback,
} from '../medical-schedules/SchedulingControls';
import {
  listReferralOrigins,
  receiptSources,
  referralRoot,
  type Page,
  type ReferralOrigin,
} from './referrals.api';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const formFields = [
  ['patientId', 'Identificador de paciente sintético'],
  ['issueDate', 'Fecha de emisión'],
  ['sourceReceivedAt', 'Recepción de la fuente (UTC)'],
] as const;

function Intake() {
  const [origins, setOrigins] = useState<Page<ReferralOrigin>>({ items: [], nextCursor: null });
  const [specialties, setSpecialties] = useState<Page<SpecialtyDto>>({
    items: [],
    nextCursor: null,
  });
  const [invalid, setInvalid] = useState<string[]>([]);
  const [ready, setReady] = useState(false);
  const invalidSummary = useRef<HTMLParagraphElement>(null);
  const attempt = useRef<{ intent: string; key: string } | null>(null);
  const feedback = useFeedback();
  const { run } = feedback;
  useEffect(() => {
    void run(async () => {
      setOrigins(await listReferralOrigins());
      setSpecialties((await catalogsApi.listActiveSpecialties({ limit: 50 })).data);
      setReady(true);
    });
  }, [run]);
  useEffect(() => {
    if (invalid.length) invalidSummary.current?.focus();
  }, [invalid]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const value = (name: string) => String(form.get(name) ?? '').trim();
    const sourceTime = Date.parse(value('sourceReceivedAt') + 'Z');
    const body = {
      originId: value('originId'),
      folio: value('folio').replace(/[a-z]/g, (letter) => letter.toUpperCase()),
      patientId: value('patientId'),
      requestedSpecialtyId: value('requestedSpecialtyId'),
      issueDate: value('issueDate'),
      sourceRef: value('sourceRef'),
      sourceReceivedAt: Number.isFinite(sourceTime) ? new Date(sourceTime).toISOString() : '',
    };
    const checks = {
      originId: uuid.test(body.originId),
      folio: /^[A-Z0-9][A-Z0-9-]{0,39}$/.test(body.folio),
      patientId: uuid.test(body.patientId),
      requestedSpecialtyId: uuid.test(body.requestedSpecialtyId),
      issueDate: Boolean(body.issueDate),
      sourceRef: Boolean(body.sourceRef),
      sourceReceivedAt: Number.isFinite(Date.parse(body.sourceReceivedAt)),
    };
    const errors = Object.keys(checks).filter((name) => !checks[name as keyof typeof checks]);
    setInvalid(errors);
    if (errors.length) return;
    const intent = JSON.stringify(body);
    if (attempt.current?.intent !== intent)
      attempt.current = { intent, key: createIdempotencyKey('referral') };
    const key = attempt.current.key;
    await run(async () => {
      await httpClient.post(referralRoot, body, { idempotencyKey: key });
    }, 'Referencia registrada.');
  }
  const errorAttrs = (field: string) => ({
    'aria-invalid': invalid.includes(field) || undefined,
    'aria-describedby': invalid.includes(field) ? 'intake-error' : undefined,
  });
  return (
    <section className={panel}>
      <h1 className="text-2xl font-bold">Registrar recepción</h1>
      <ReferralSimulationLabel />
      <form onSubmit={(event) => void submit(event)} className={grid} noValidate>
        <Label title="Establecimiento remitente">
          <select name="originId" className={field} required {...errorAttrs('originId')}>
            <option value="">Selecciona un establecimiento</option>
            {origins.items.map((origin) => (
              <option key={origin.originId} value={origin.originId}>
                {origin.label}
              </option>
            ))}
          </select>
        </Label>
        <Label title="Folio sintético">
          <input name="folio" className={field} required maxLength={42} {...errorAttrs('folio')} />
        </Label>
        <Label title="Especialidad solicitada">
          <select
            name="requestedSpecialtyId"
            className={field}
            required
            {...errorAttrs('requestedSpecialtyId')}
          >
            <option value="">Selecciona una especialidad</option>
            {specialties.items.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </Label>
        {formFields.map(([name, label]) => (
          <Label key={name} title={label}>
            <input
              name={name}
              className={field}
              required
              type={
                name === 'issueDate'
                  ? 'date'
                  : name === 'sourceReceivedAt'
                    ? 'datetime-local'
                    : 'text'
              }
              {...errorAttrs(name)}
            />
          </Label>
        ))}

        <Label title="Fuente administrativa de prueba">
          <select className={field} name="sourceRef" required {...errorAttrs('sourceRef')}>
            <option value="">Selecciona una fuente</option>
            {receiptSources.map(([code, name]) => (
              <option key={code} value={code}>
                {name}
              </option>
            ))}
          </select>
        </Label>
        <button className={button} disabled={feedback.busy || !ready} type="submit">
          Registrar referencia
        </button>
      </form>
      {origins.nextCursor && (
        <button
          type="button"
          className={button}
          onClick={() =>
            void run(async () => {
              const next = await listReferralOrigins(origins.nextCursor);
              setOrigins({ items: [...origins.items, ...next.items], nextCursor: next.nextCursor });
            })
          }
        >
          Cargar más establecimientos
        </button>
      )}
      {specialties.nextCursor && (
        <button
          type="button"
          className={button}
          onClick={() =>
            void run(async () => {
              const next = (
                await catalogsApi.listActiveSpecialties({
                  limit: 50,
                  cursor: specialties.nextCursor ?? undefined,
                })
              ).data;
              setSpecialties({
                items: [...specialties.items, ...next.items],
                nextCursor: next.nextCursor,
              });
            })
          }
        >
          Cargar más especialidades
        </button>
      )}
      {invalid.length > 0 && (
        <ReferralValidationMessage
          ref={invalidSummary}
          id="intake-error"
          text="Revise los campos obligatorios o inválidos."
        />
      )}
      <Feedback {...feedback} />
      <Link
        className="inline-flex min-h-11 items-center text-sky-900 underline"
        to="/admin/referencias"
      >
        Volver a referencias recibidas
      </Link>
    </section>
  );
}

export function ReferralIntakePage() {
  return (
    <SchedulingAccess roles={['ADMISION_HRA']} admin>
      <Intake />
    </SchedulingAccess>
  );
}
