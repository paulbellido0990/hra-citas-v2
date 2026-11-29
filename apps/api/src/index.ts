import { pathToFileURL } from 'node:url';
import express, { type Express } from 'express';
import { startServer } from './server.js';

export function createBaseApp(): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', false);

  app.get('/health', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      service: 'hra-citas-v2-api',
    });
  });

  return app;
}

const isMainModule =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainModule) {
  startServer();
}
