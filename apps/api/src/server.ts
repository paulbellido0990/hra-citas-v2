import { ChatbotPurgeService } from './modules/chatbot/chatbot-purge.service.js';
import type { Server } from 'node:http';
import { pathToFileURL } from 'node:url';
import { sweepAppointmentImpacts } from './modules/appointments/appointment-impact-sweep.js';
import { createApp, type CreateAppOptions } from './app.js';
import { getEnv, requireReportSealConfiguration } from './config/env.js';
import { disconnectDatabase, getDatabaseContext } from './shared/db/prisma.js';
import { createLogger } from './shared/observability/logger.js';

export interface StartedServer {
  server: Server;
  close: () => Promise<void>;
}

export function startServer(options?: CreateAppOptions): StartedServer {
  const env = options?.env ?? getEnv();
  requireReportSealConfiguration(env);
  const logger = options?.logger ?? createLogger();
  const db = options?.db ?? getDatabaseContext();
  const { app, services, drainBackgroundWork } = createApp({
    env,
    db,
    logger,
    clock: options?.clock,
    chatbotQuotaClock: options?.chatbotQuotaClock,
  });

  const server = app.listen(env.API_PORT, env.API_HOST, () => {
    logger.info(
      { host: env.API_HOST, port: env.API_PORT, nodeEnv: env.NODE_ENV },
      'HRA Citas V2 API escuchando conexiones',
    );
  });

  const chatbotPurge = new ChatbotPurgeService(db.prisma);
  let sweeping: Promise<void> | undefined;
  function reconcile() {
    if (sweeping) return;
    sweeping = sweepAppointmentImpacts(
      db.prisma,
      services.auditRepository,
      options?.clock,
      services.notificationSource,
    )
      .finally(async () => {
        await chatbotPurge.purgeExpiredOperationalData();
      })
      .catch(() => {
        logger.error('No fue posible conciliar afectaciones de citas.');
      })
      .finally(() => {
        sweeping = undefined;
      });
  }
  reconcile();
  const sweepTimer = setInterval(reconcile, 30_000).unref();
  services.notificationWorker.start();

  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => {
    if (closing) return closing;
    clearInterval(sweepTimer);
    process.off('SIGINT', handleSignal);
    process.off('SIGTERM', handleSignal);
    closing = (async () => {
      const closed = new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
      try {
        await closed;
      } finally {
        await sweeping;
        await drainBackgroundWork();
        await (options ? db.disconnect() : disconnectDatabase());
      }
    })();
    return closing;
  };

  function handleSignal(signal: NodeJS.Signals) {
    logger.info({ signal }, 'Iniciando apagado ordenado del servidor API');
    void close()
      .then(() => process.exit(0))
      .catch((err: unknown) => {
        logger.error({ err }, 'Error al cerrar el servidor API');
        process.exit(1);
      });
  }

  if (!options) {
    process.once('SIGINT', handleSignal);
    process.once('SIGTERM', handleSignal);
  }

  return { server, close };
}

const isMainModule =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainModule) {
  startServer();
}
