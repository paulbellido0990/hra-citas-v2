import type { Server } from 'node:http';
import { pathToFileURL } from 'node:url';
import { sweepAppointmentImpacts } from './modules/appointments/appointment-impact-sweep.js';
import { createApp } from './app.js';
import { getEnv } from './config/env.js';
import { disconnectDatabase, getDatabaseContext } from './shared/db/prisma.js';
import { createLogger } from './shared/observability/logger.js';

export interface StartedServer {
  server: Server;
  close: () => Promise<void>;
}

export function startServer(): StartedServer {
  const env = getEnv();
  const logger = createLogger();
  const db = getDatabaseContext();
  const { app, services, drainBackgroundWork } = createApp({ env, db, logger });

  const server = app.listen(env.API_PORT, env.API_HOST, () => {
    logger.info(
      { host: env.API_HOST, port: env.API_PORT, nodeEnv: env.NODE_ENV },
      'HRA Citas V2 API escuchando conexiones',
    );
  });

  let sweeping: Promise<void> | undefined;
  const sweepTimer = setInterval(() => {
    if (sweeping) return;
    sweeping = sweepAppointmentImpacts(db.prisma, services.auditRepository)
      .catch(() => {
        logger.error('No fue posible conciliar afectaciones de citas.');
      })
      .finally(() => {
        sweeping = undefined;
      });
  }, 30_000).unref();

  const close = async (): Promise<void> => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => {
        if (err) {
          reject(err);
          return;
        }
        resolve();
      });
    });
    clearInterval(sweepTimer);
    await sweeping;
    await drainBackgroundWork();
    await disconnectDatabase();
  };

  const handleSignal = (signal: NodeJS.Signals) => {
    logger.info({ signal }, 'Iniciando apagado ordenado del servidor API');
    void close()
      .then(() => process.exit(0))
      .catch((err: unknown) => {
        logger.error({ err }, 'Error al cerrar el servidor API');
        process.exit(1);
      });
  };

  process.once('SIGINT', handleSignal);
  process.once('SIGTERM', handleSignal);

  return { server, close };
}

const isMainModule =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainModule) {
  startServer();
}
