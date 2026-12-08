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
    // Doc-only regex covers specs/, .specify/, AGENTS.md, *.md; code regex does not include specs/
    expect(ci).toMatch(/grep -Eq '\^\(specs\/\|\\\.specify\/\|AGENTS\\\.md\|\.\*\\\.md\$\)'/);
    const codeLine = ci.split(/\r?\n/).find((l) => l.includes('^(apps/|docker/|scripts/'));
    expect(codeLine).toBeDefined();
    expect(codeLine).not.toContain('specs/');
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
