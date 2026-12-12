import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';

export function chatbotContract(schemaName: string) {
  const yaml = createRequire(import.meta.url)('js-yaml') as { load: (value: string) => unknown };
  const doc = yaml.load(
    readFileSync(
      path.resolve(
        import.meta.dirname,
        '../../../../specs/012-ai-chatbot/contracts/chatbot-openapi.yaml',
      ),
      'utf8',
    ),
  ) as { components: unknown };
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  ajv.addFormat('uuid', /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
  ajv.addFormat('date', /^\d{4}-\d{2}-\d{2}$/);
  ajv.addFormat(
    'date-time',
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/,
  );
  ajv.addSchema({ $id: 'chatbot-openapi', components: doc.components });
  return ajv.compile({ $ref: `chatbot-openapi#/components/schemas/${schemaName}` });
}
