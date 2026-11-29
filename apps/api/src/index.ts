import { pathToFileURL } from 'node:url';
import express, { type Express } from 'express';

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
  const port = Number(process.env.API_PORT ?? 4000);
  const host = process.env.API_HOST ?? '127.0.0.1';
  const app = createBaseApp();

  app.listen(port, host, () => {
    console.log(`HRA Citas V2 API listening on http://${host}:${port}`);
  });
}
