import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { catalogsApi, type SpecialtyDto, type ConsultationRoomDto } from '../catalogs/catalogs.api';
import {
  all,
  get,
  routes,
  type Physician,
  type Schedule,
  type Exception,
  type Page,
} from './scheduling.api';
import { PhysiciansPage } from './PhysiciansPage';
import { ScheduleExceptionsPage } from './ScheduleExceptionsPage';
import { SchedulePreparationPage, SchedulingPolicyPanel } from './SchedulePreparationPage';
import { button, Feedback, panel, SchedulingAccess, useFeedback } from './SchedulingControls';

function SchedulingAdminContent() {
  const [data, setData] = useState<{
    physicians: Physician[];
    schedules: Schedule[];
    exceptions: Exception[];
    specialties: SpecialtyDto[];
    rooms: ConsultationRoomDto[];
  }>();
  const feedback = useFeedback();
  const run = feedback.run;
  const refresh = useCallback(async () => {
    const [physicians, schedules, exceptions, specialties, rooms] = await Promise.all([
      all((cursor) => get<Page<Physician>>(routes.physicians, { cursor })),
      all((cursor) => get<Page<Schedule>>(routes.schedules, { cursor })),
      all((cursor) => get<Page<Exception>>(routes.exceptions, { cursor })),
      all((cursor) => catalogsApi.listActiveSpecialties({ cursor }).then(({ data }) => data)),
      all((cursor) => catalogsApi.listActiveConsultationRooms({ cursor }).then(({ data }) => data)),
    ]);
    setData({ physicians, schedules, exceptions, specialties, rooms });
  }, []);
  useEffect(() => {
    void run(refresh);
  }, [refresh, run]);

  return (
    <section className="space-y-5">
      <h1 className="text-2xl font-bold">Programación médica</h1>
      {!data && (
        <button className={button} disabled={feedback.busy} onClick={() => void run(refresh)}>
          Cargar programación
        </button>
      )}
      <Feedback {...feedback} />
      {data && (
        <>
          <PhysiciansPage
            items={data.physicians}
            specialties={data.specialties}
            refresh={refresh}
          />
          <SchedulePreparationPage
            items={data.schedules}
            physicians={data.physicians}
            rooms={data.rooms}
            specialties={data.specialties}
            refresh={refresh}
          />
          <ScheduleExceptionsPage
            items={data.exceptions}
            physicians={data.physicians}
            rooms={data.rooms}
            schedules={data.schedules}
            refresh={refresh}
          />
        </>
      )}
    </section>
  );
}

export function SchedulingAdminPage() {
  return (
    <SchedulingAccess roles={['ADMISION_HRA']} admin>
      <SchedulingAdminContent />
    </SchedulingAccess>
  );
}

export function SchedulingPolicyPage() {
  return (
    <SchedulingAccess roles={['ADMIN_SEGURIDAD']} admin>
      <section className="space-y-5">
        <h1 className="text-2xl font-bold">Política de programación</h1>
        <SchedulingPolicyPanel />
      </section>
    </SchedulingAccess>
  );
}

type AuditDetail = {
  capacityBefore: number | null;
  capacityAfter: number | null;
  correlationId: string;
  occurredAt: string;
  action: string;
  reasonCode: string | null;
};

function SchedulingAuditContent() {
  const { eventId } = useParams();
  const [data, setData] = useState<AuditDetail>();
  const { run, ...feedback } = useFeedback();
  useEffect(() => {
    void run(async () => setData(await get<AuditDetail>(routes.audit + '/' + eventId)));
  }, [eventId, run]);
  return (
    <section className={panel}>
      <h1 className="text-2xl font-bold">Evidencia de programación</h1>
      <Feedback {...feedback} />
      {data && (
        <dl className="space-y-2 break-words">
          <div>
            <dt className="font-medium">Acción</dt>
            <dd>{data.action}</dd>
          </div>
          <div>
            <dt className="font-medium">Motivo</dt>
            <dd>{data.reasonCode ?? 'Sin motivo registrado'}</dd>
          </div>
          <div>
            <dt className="font-medium">Capacidad anterior</dt>
            <dd>{data.capacityBefore ?? 'No aplica'}</dd>
          </div>
          <div>
            <dt className="font-medium">Capacidad posterior</dt>
            <dd>{data.capacityAfter ?? 'No aplica'}</dd>
          </div>
          <div>
            <dt className="font-medium">Identificador de correlación</dt>
            <dd>{data.correlationId}</dd>
          </div>
        </dl>
      )}
    </section>
  );
}

export function SchedulingAuditPage() {
  return (
    <SchedulingAccess roles={['ADMIN_SEGURIDAD']} admin>
      <SchedulingAuditContent />
    </SchedulingAccess>
  );
}
