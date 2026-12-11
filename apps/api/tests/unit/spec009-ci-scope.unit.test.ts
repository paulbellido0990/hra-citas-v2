import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const repoRoot = resolve(import.meta.dirname, '../../../..');
const ciPath = resolve(repoRoot, '.github/workflows/ci.yml');
const composePath = resolve(repoRoot, 'docker/docker-compose.spec009-test.yml');

const PINNED_REDIS_IMAGE =
  'redis:8.12.0@sha256:56a1737794e36c3ebe8a4544a8ab421af3ab1a6488fb2238aec228c404933fed';

describe('T113/T114 SPEC-009 CI change classification and lane separation', () => {
  it('classifies doc-only paths without triggering heavy code/workspace or 2000 VU suites', () => {
    const ci = readFileSync(ciPath, 'utf8');
    expect(ci).toContain('detect-changes:');
    expect(ci).toContain('docs-checks:');
    expect(ci).toContain("if: needs.detect-changes.outputs.docs_changed == 'true'");
    expect(ci).toContain("if: needs.detect-changes.outputs.code_changed == 'true'");

    const grepMatches = [...ci.matchAll(/grep -Eq '([^']+)'/g)].map((m) => m[1]!);
    const codePattern = grepMatches.find((p) => p.includes('apps/'));
    const docsPattern = grepMatches.find((p) => p.includes('.specify/'));
    expect(codePattern).toBeDefined();
    expect(docsPattern).toBeDefined();

    const codeRegex = new RegExp(codePattern!);
    const docsRegex = new RegExp(docsPattern!);

    // Ordinary documentation: docs_changed=true, code_changed=false
    for (const docPath of [
      'specs/011-dni-adapter/spec.md',
      'specs/011-dni-adapter/tasks.md',
      'specs/012-ai-chatbot/spec.md',
      'specs/012-ai-chatbot/tasks.md',
      'specs/009-performance/plan.md',
      '.specify/memory/constitution.md',
      'AGENTS.md',
      'README.md',
    ]) {
      expect(docsRegex.test(docPath), `docsRegex should match ${docPath}`).toBe(true);
      expect(codeRegex.test(docPath), `codeRegex must NOT match ordinary doc ${docPath}`).toBe(
        false,
      );
    }

    // Code paths across apps/, services/, docker/, scripts/ and executable SPEC-011 contracts: code_changed=true
    for (const codePath of [
      'apps/api/src/index.ts',
      'services/dni-adapter/app/internal_auth.py',
      'services/ai-assistant/app/main.py',
      'docker/docker-compose.deploy.yml',
      'scripts/deploy/validate-env.sh',
      'specs/011-dni-adapter/contracts/dni-lookup-openapi.yaml',
      'specs/012-ai-chatbot/contracts/chatbot-openapi.yaml',
    ]) {
      expect(codeRegex.test(codePath), `codeRegex should match ${codePath}`).toBe(true);
    }
  });

  it('pins Redis TEST by exact version and digest in both ordinary CI lane and spec009 compose', () => {
    const ci = readFileSync(ciPath, 'utf8');
    const compose = readFileSync(composePath, 'utf8');
    expect(compose).toContain(`image: ${PINNED_REDIS_IMAGE}`);
    expect(ci).toContain(`image: ${PINNED_REDIS_IMAGE}`);
    expect(ci).toContain('redis:');
    expect(ci).toContain('redis-cli ping');
  });

  it('separates manual intensive lane via workflow_dispatch without running on push/PR or exposing secrets', () => {
    const ci = readFileSync(ciPath, 'utf8');
    expect(ci).toContain('workflow_dispatch:');
    expect(ci).toContain('intensive-campaign-manual:');
    expect(ci).toContain("if: github.event_name == 'workflow_dispatch'");
    expect(ci).toContain('confirm_dedicated_host:');
    // Ordinary push/PR workspace-checks must never invoke 2000 VU intensive acceptance campaigns
    expect(ci).not.toMatch(/npm test[\s\S]{0,120}spec009-capacity\.k6\.js/);
  });
});
