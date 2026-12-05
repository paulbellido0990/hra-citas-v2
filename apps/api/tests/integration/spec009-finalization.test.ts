import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync, type SpawnSyncOptionsWithStringEncoding } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { withSpec009GenerationDatabase } from '../support/test-database-target.js';

const repo = path.resolve(import.meta.dirname, '../../../..');
const shell = process.platform === 'win32' ? 'powershell.exe' : 'pwsh';

async function observeSupervisorExit(args: string[], options: SpawnSyncOptionsWithStringEncoding) {
  return await new Promise<{
    status: number | null;
    stdout: string;
    stderr: string;
    error?: Error;
  }>((resolve) => {
    const child = spawn(shell, args, { env: options.env, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (data: Buffer) => {
      stdout += data.toString('utf8');
    });
    child.stderr.on('data', (data: Buffer) => {
      stderr += data.toString('utf8');
    });
    const timer = setTimeout(() => {
      child.kill();
      resolve({
        status: null,
        stdout,
        stderr,
        error: new Error('Supervisor exit deadline exceeded'),
      });
    }, 20_000);
    child.once('error', (error) => {
      clearTimeout(timer);
      resolve({ status: null, stdout, stderr, error });
    });
    // OS exit is independent of close of inherited transport pipes. The next
    // supervisor must close the orphan before the first transport can close.
    child.once('exit', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr });
    });
    child.stdin.end(options.input);
  });
}

async function scenario(mode: string) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'spec009-finalization-'));
  if (
    path.dirname(root) !== path.resolve(os.tmpdir()) ||
    !path.basename(root).startsWith('spec009-finalization-')
  ) {
    throw new Error('Invalid cleanup path');
  }
  const runId = randomUUID();
  const owner = 'spec009-finalization-test';
  const secretFile = path.join(root, 'credentials.json');
  const entryFile = path.join(root, `${randomUUID()}.cjs`);
  const readyFile = path.join(root, 'child.ready');
  const releaseFile = path.join(root, 'child.release');
  writeFileSync(secretFile, '{}', { mode: 0o600 });
  // Real child with a readiness barrier; no network or SQL, including PG-down cases.
  writeFileSync(
    entryFile,
    `require('node:fs').writeFileSync(${JSON.stringify(readyFile)}, String(process.pid)); ${['exit-during-stop', 'exit-after-probe'].includes(mode) ? `setInterval(()=>{if(require('node:fs').existsSync(${JSON.stringify(releaseFile)}))process.exit(0)},5);` : 'setInterval(() => {}, 1000);'}`,
  );
  const manifest = {
    manifestVersion: 1,
    runId,
    owner,
    codeSha: 'a'.repeat(40),
    configurationSha: 'b'.repeat(64),
    runDirectory: root,
    secretFile,
    environment: { NODE_ENV: 'test', source: 'explicit', loadDotEnv: false },
    closure: { retentionDays: 7, stopIndependentOfAccept: true, preservePendingEvidence: true },
    resources: {
      postgres: {
        host: '127.0.0.1',
        port: 59431,
        database: `hra_test_spec009_${runId.replaceAll('-', '')}`,
        container: `spec009-${runId}-pg`,
        incarnation: randomUUID(),
        exclusive: true,
        owner,
        runId,
      },
      redis: {
        host: '127.0.0.1',
        port: 59432,
        database: 0,
        container: `spec009-${runId}-redis`,
        incarnation: randomUUID(),
        exclusive: true,
        owner,
        runId,
      },
    },
    topology: { instances: 1 },
    resourcesMeasured: {},
    phases: [],
    windows: {},
    clock: {},
  };
  const context = { runId, owner, repositoryRoot: repo };
  let result = await observeSupervisorExit(
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `
    $ErrorActionPreference = 'Stop'
    $p = [Console]::In.ReadToEnd() | ConvertFrom-Json
    . (Join-Path $env:SPEC009_REPO 'scripts/performance/spec009-finalization.ps1')
    $m = $p.manifest; $c = $p.context
    try {
      Initialize-Spec009Manifest -Manifest $m -Context $c
      $child = Start-Spec009BaseProcess -Manifest $m -Context $c -Node $p.node -EntryFile $p.entry
      $deadline = [DateTime]::UtcNow.AddSeconds(5)
      while (-not (Test-Path -LiteralPath $p.ready)) {
        if ([DateTime]::UtcNow -gt $deadline) { throw 'Readiness barrier failed' }
        Start-Sleep -Milliseconds 10
      }
      if ($p.mode -eq 'resume') { [Environment]::Exit(23) }
      if ($p.mode -eq 'exit-during-stop') {
        $script:originalStamp=(Get-Command Get-Spec009ProcessStamp).ScriptBlock
        $script:exitInjected=$false
        function Get-Spec009ProcessStamp {
          param($Process)
          $stamp=& $script:originalStamp $Process
          if (-not $script:exitInjected) {
            $script:exitInjected=$true
            [IO.File]::WriteAllText($p.release,'EXIT')
            Assert-Spec009Condition ($Process.WaitForExit(1000)) 'CONTROLLED_EXIT_UNPROVEN'
          }
          return $stamp
        }
      }

      if ($p.mode -eq 'exit-after-probe') {
        $receipt=@(Get-Spec009Events -Manifest $m -Context $c | Where-Object type -eq 'PROCESS_CREATED')[-1].data
        $script:nativeGetProcess=Get-Command Get-Process -CommandType Cmdlet
        $script:probeInjected=$false
        function Get-Process {
          [CmdletBinding()]param([int[]]$Id)
          $found=@(& $script:nativeGetProcess @PSBoundParameters)
          if (-not $script:probeInjected -and $Id -contains $child.Id) {
            $script:probeInjected=$true
            [IO.File]::WriteAllText($p.release,'EXIT')
            Assert-Spec009Condition ($child.WaitForExit(1000)) 'CONTROLLED_EXIT_UNPROVEN'
            return [pscustomobject]@{Id=$child.Id;HasExited=$false}
          }
          $found
        }
        Assert-Spec009Condition (Test-Spec009ProcessClosed -Identity $receipt) 'KERNEL_ABSENCE_AFTER_STALE_PROBE_UNPROVEN'
      }
      if ($p.mode -eq 'partial') {
        try {
          Invoke-Spec009Finalized -Manifest $m -Context $c -Work { throw 'Provision partial failure' }
        } catch { }
      } elseif ($p.mode -eq 'child-failure') {
        Stop-Process -Id $child.Id -ErrorAction Stop
        Stop-Spec009Run -Manifest $m -Context $c
      } elseif ($p.mode -eq 'foreign') {
        $foreign = [pscustomobject]@{ runId = $c.runId; owner = 'foreign'; repositoryRoot = $c.repositoryRoot }
        $rejected = $false
        try { Clear-Spec009Run -Manifest $m -Context $foreign } catch { $rejected = $true }
        if (-not $rejected -or -not (Get-Process -Id $child.Id -ErrorAction SilentlyContinue)) { throw 'Foreign cleanup was not rejected' }
        Stop-Spec009Run -Manifest $m -Context $c
      } elseif ($p.mode -eq 'custody') {
        Write-Spec009Event -Manifest $m -Context $c -Type 'EVIDENCE_PENDING' -Data @{ reason='unresolved'; attempts=@('opaque:1') }
        Stop-Spec009Run -Manifest $m -Context $c
        $first = Clear-Spec009Run -Manifest $m -Context $c
        $second = Clear-Spec009Run -Manifest $m -Context $c
        if ($first.status -ne 'CUSTODY' -or $first.expiresAt -ne $second.expiresAt -or -not (Test-Path -LiteralPath $m.secretFile)) { throw 'Custody was destructive or renewed' }
        $instant = Get-Spec009Instant $first.expiresAt
        if ((Get-Spec009Instant $instant.UtcDateTime).UtcTicks -ne $instant.UtcTicks) { throw 'JSON DateTime conversion changed the custody instant' }
        # The base fixture has no SQL work. Its independent PID oracle proves
        # closure, resolving the artificial pending attempt before test cleanup.
        Write-Spec009Event -Manifest $m -Context $c -Type 'EVIDENCE_RECONCILED' -Data @{ attempts=@('opaque:1'); oracle='base process closure; no SQL/Redis ever provisioned' }
        $cleaned = Clear-Spec009Run -Manifest $m -Context $c
        if ($cleaned.status -ne 'CLEAN') { throw 'Resolved evidence did not permit eligible cleanup' }
      } elseif ($p.mode -eq 'unavailable') {
        # A real child exists while no DB/Redis exists: Stop cannot depend on either.
        Stop-Spec009Run -Manifest $m -Context $c
      } elseif ($p.mode -eq 'failed-mode') {
        $env:SPEC009_RUN_ID = $c.runId
        $env:SPEC009_OWNER = $c.owner
        try { & (Join-Path $env:SPEC009_REPO 'scripts/performance/spec009.ps1') -Mode Run -Manifest (Join-Path $m.runDirectory 'manifest.json') } catch { }
        Clear-Spec009Run -Manifest $m -Context $c | Out-Null
      } else {
        Stop-Spec009Run -Manifest $m -Context $c
        Stop-Spec009Run -Manifest $m -Context $c
      }
      $pidValue = [int](Get-Content -LiteralPath $p.ready)
      if (Get-Process -Id $pidValue -ErrorAction SilentlyContinue) { throw 'Child still alive' }
      'FINALIZATION_CAUSAL_PASS'
    } finally {
      Stop-Spec009Run -Manifest $m -Context $c
    }
  `,
    ],
    {
      encoding: 'utf8',
      timeout: 25_000,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        TEMP: os.tmpdir(),
        SPEC009_REPO: repo,
      },
      input: JSON.stringify({
        manifest,
        context,
        mode,
        node: process.execPath,
        entry: entryFile,
        ready: readyFile,
        release: releaseFile,
      }),
    },
  );
  if (mode === 'resume' && result.status === 23) {
    const supervisorError = result.error;
    // A second real supervisor recovers the orphan after abrupt process death.
    result = spawnSync(
      shell,
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `
      $ErrorActionPreference = 'Stop'
      $p = [Console]::In.ReadToEnd() | ConvertFrom-Json
      . (Join-Path $env:SPEC009_REPO 'scripts/performance/spec009-finalization.ps1')
      Stop-Spec009Run -Manifest $p.manifest -Context $p.context
      if (Get-Process -Id ([int](Get-Content -LiteralPath $p.ready)) -ErrorAction SilentlyContinue) { throw 'Orphan still alive' }
      'FINALIZATION_CAUSAL_PASS'
    `,
      ],
      {
        encoding: 'utf8',
        timeout: 15_000,
        env: {
          PATH: process.env.PATH,
          SystemRoot: process.env.SystemRoot,
          TEMP: os.tmpdir(),
          SPEC009_REPO: repo,
        },
        input: JSON.stringify({ manifest, context, ready: readyFile }),
      },
    );
    expect(
      supervisorError,
      'Supervisor exit must be observed without a transport timeout',
    ).toBeUndefined();
  }
  try {
    if (result.error) throw result.error;
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('FINALIZATION_CAUSAL_PASS');
    expect(readFileSync(path.join(root, 'operations.ndjson'), 'utf8')).toContain('STOPPED');
  } finally {
    // On test failure leave the exact run directory for inspection, never erase
    // evidence or a process inventory before closure has been proved.
    if (result.status === 0) {
      rmSync(root, { recursive: true });
    }
  }
}

describe('SPEC-009 causal early finalization, Setup only (T007–T009)', () => {
  it.each([
    'partial',
    'child-failure',
    'repeat',
    'foreign',
    'custody',
    'unavailable',
    'resume',
    'failed-mode',
    'exit-during-stop',
    'exit-after-probe',
  ])('%s', (mode) => scenario(mode), 30_000);
});

it('recovers exact Docker intents when creation succeeded before the supervisor could register receipts', async () => {
  await withSpec009GenerationDatabase(
    async (fixture) => {
      expect(await fixture.stopAndObserve()).toBe(true);
      const events = readFileSync(
        path.join(path.dirname(fixture.manifestPath), 'operations.ndjson'),
        'utf8',
      )
        .trim()
        .split('\n')
        .map((line) => JSON.parse(JSON.parse(line).payload));
      expect(events.filter((event) => event.type === 'CONTAINER_CREATED')).toHaveLength(1);
      expect(events.filter((event) => event.type === 'VOLUME_CREATED')).toHaveLength(1);
      expect(events.find((event) => event.type === 'CONTAINER_CREATED').data.recovered).toBe(true);
      expect(events.find((event) => event.type === 'VOLUME_CREATED').data.recovered).toBe(true);
    },
    { omitCreationReceiptsForRecoveryTest: true },
  );
}, 90_000);

it('finalizes a real port-conflicted provision before creating a fresh run and calls work only once', async () => {
  let calls = 0;
  await withSpec009GenerationDatabase(
    async (fixture) => {
      calls++;
      expect(fixture.provisionAttempt).toBe(1);
      expect(fixture.retryFrom?.runId).not.toBe(fixture.runId);
      const previous = JSON.parse(
        readFileSync(path.join(fixture.retryFrom!.directory, 'manifest.json'), 'utf8'),
      );
      expect(previous.runId).toBe(fixture.retryFrom!.runId);
      const events = readFileSync(
        path.join(fixture.retryFrom!.directory, 'operations.ndjson'),
        'utf8',
      )
        .trim()
        .split('\n')
        .map((line) => JSON.parse(JSON.parse(line).payload));
      expect(events.some((event) => event.type === 'CONTAINER_REMOVED')).toBe(true);
      expect(events.some((event) => event.type === 'VOLUME_REMOVED')).toBe(true);
      expect(events.some((event) => event.type === 'CLEAN_ELIGIBLE')).toBe(true);
      expect(existsSync(previous.secretFile)).toBe(false);
      expect((await fixture.client.query('SELECT current_database() AS name')).rows[0].name).toBe(
        `hra_test_spec009_${fixture.runId.replaceAll('-', '')}`,
      );
    },
    { injectPortConflictForRecoveryTest: true },
  );
  expect(calls).toBe(1);
}, 90000);

it('unifies closed-process observation with canonical Test-Spec009ProcessClosed across live, stale, zombie, recycled and uncertain states (T050)', async () => {
  const fixtureSource = readFileSync(
    path.join(repo, 'apps/api/tests/support/spec009-two-api-fixture.ts'),
    'utf8',
  );
  expect(fixtureSource).toContain('Get-Spec009UnclosedProcessCount -Manifest $m -Context $c');

  const root = mkdtempSync(path.join(os.tmpdir(), 'spec009-observe-closed-'));
  const runId = randomUUID();
  const owner = 'spec009-observe-closed-test';
  const secretFile = path.join(root, 'credentials.json');
  const entryFile = path.join(root, `${randomUUID()}.cjs`);
  const readyFile = path.join(root, 'child.ready');
  const releaseFile = path.join(root, 'child.release');
  writeFileSync(secretFile, '{}', { mode: 0o600 });
  writeFileSync(
    entryFile,
    `require('node:fs').writeFileSync(${JSON.stringify(readyFile)}, String(process.pid)); setInterval(()=>{if(require('node:fs').existsSync(${JSON.stringify(releaseFile)}))process.exit(0)},5);`,
  );
  const manifest = {
    manifestVersion: 1,
    runId,
    owner,
    codeSha: 'a'.repeat(40),
    configurationSha: 'b'.repeat(64),
    runDirectory: root,
    secretFile,
    environment: { NODE_ENV: 'test', source: 'explicit', loadDotEnv: false },
    closure: { retentionDays: 7, stopIndependentOfAccept: true, preservePendingEvidence: true },
    resources: {
      postgres: {
        host: '127.0.0.1',
        port: 59431,
        database: `hra_test_spec009_${runId.replaceAll('-', '')}`,
        container: `spec009-${runId}-pg`,
        incarnation: randomUUID(),
        exclusive: true,
        owner,
        runId,
      },
      redis: {
        host: '127.0.0.1',
        port: 59432,
        database: 0,
        container: `spec009-${runId}-redis`,
        incarnation: randomUUID(),
        exclusive: true,
        owner,
        runId,
      },
    },
    topology: { instances: 1 },
    resourcesMeasured: {},
    phases: [],
    windows: {},
    clock: {},
  };
  const context = { runId, owner, repositoryRoot: repo };
  const result = await observeSupervisorExit(
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `
    $ErrorActionPreference = 'Stop'
    $p = [Console]::In.ReadToEnd() | ConvertFrom-Json
    . (Join-Path $env:SPEC009_REPO 'scripts/performance/spec009-finalization.ps1')
    $m = $p.manifest; $c = $p.context
    try {
      Initialize-Spec009Manifest -Manifest $m -Context $c
      $child = Start-Spec009BaseProcess -Manifest $m -Context $c -Node $p.node -EntryFile $p.entry
      $deadline = [DateTime]::UtcNow.AddSeconds(5)
      while (-not (Test-Path -LiteralPath $p.ready)) {
        if ([DateTime]::UtcNow -gt $deadline) { throw 'Readiness barrier failed' }
        Start-Sleep -Milliseconds 10
      }
      $receipt = @(Get-Spec009Events -Manifest $m -Context $c | Where-Object type -eq 'PROCESS_CREATED')[-1].data
      # 1. Live process must report unclosed=1 even if a stale PROCESS_CLOSED_PROVEN event exists.
      Write-Spec009Event -Manifest $m -Context $c -Type 'PROCESS_CLOSED_PROVEN' -Data @{pid=$receipt.pid;incarnation=$receipt.incarnation;started=$receipt.started;stage='synthetic';oracle='stale'}
      $liveCount = Get-Spec009UnclosedProcessCount -Manifest $m -Context $c
      Assert-Spec009Condition ($liveCount -eq 1) ('LIVE_EXPECTED_1_GOT_' + $liveCount)

      # 2. Recycled PID (different birth stamp on a live PID) must NOT prove closure.
      $recycled = [pscustomobject]@{pid=$receipt.pid;incarnation=$receipt.incarnation;started='different-birth-stamp'}
      Assert-Spec009Condition (-not (Test-Spec009ProcessClosed -Identity $recycled)) 'RECYCLED_PID_FALSELY_CLOSED'

      # 3. Unknown lookup error must retain uncertainty (unclosed=1).
      $script:nativeGetProcess = Get-Command Get-Process -CommandType Cmdlet
      function Get-Process {
        [CmdletBinding()]param([int[]]$Id)
        Write-Error -Message 'Simulated access denied' -ErrorId 'AccessDenied,Microsoft.PowerShell.Commands.GetProcessCommand'
      }
      $uncertainCount = Get-Spec009UnclosedProcessCount -Manifest $m -Context $c
      Remove-Item Function:\\Get-Process
      Assert-Spec009Condition ($uncertainCount -eq 1) ('UNCERTAIN_EXPECTED_1_GOT_' + $uncertainCount)

      # 4. On Linux, an unreaped zombie (Z) with matching birth proves closure (true),
      #    whereas mismatched birth on that exact zombie retains uncertainty (false).
      if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
        [IO.File]::WriteAllText($p.release, 'EXIT')
        Assert-Spec009Condition ($child.WaitForExit(5000)) 'LINUX_EXIT_UNPROVEN'
        $afterExitCount = Get-Spec009UnclosedProcessCount -Manifest $m -Context $c
        Assert-Spec009Condition ($afterExitCount -eq 0) ('LINUX_EXIT_EXPECTED_0_GOT_' + $afterExitCount)
        $zParent = $null
        try {
          $zsi = [Diagnostics.ProcessStartInfo]::new('python3')
          $zsi.ArgumentList.Add('-c')
          $zsi.ArgumentList.Add('import os,time; pid=os.fork(); os._exit(0) if pid==0 else (print(pid,flush=True), time.sleep(5))')
          $zsi.RedirectStandardOutput = $true
          $zParent = [Diagnostics.Process]::Start($zsi)
          $zpid = [int]($zParent.StandardOutput.ReadLine().Trim())
          $zDeadline = [DateTime]::UtcNow.AddSeconds(5)
          $zBirth = $null
          while ([DateTime]::UtcNow -lt $zDeadline) {
            if (Test-Path ('/proc/' + $zpid + '/stat')) {
              $zstat = [IO.File]::ReadAllText('/proc/' + $zpid + '/stat')
              $zfields = $zstat.Substring($zstat.LastIndexOf(') ') + 2) -split ' '
              if ($zfields[0] -in @('Z','X')) { $zBirth = 'linux:' + $zfields[19]; break }
            }
            Start-Sleep -Milliseconds 10
          }
          Assert-Spec009Condition ($null -ne $zBirth) 'LINUX_ZOMBIE_NOT_OBSERVED'
          $zMatching = [pscustomobject]@{pid=$zpid;incarnation='z';started=$zBirth}
          $zMismatched = [pscustomobject]@{pid=$zpid;incarnation='z';started='different-birth-stamp'}
          Assert-Spec009Condition (Test-Spec009ProcessClosed -Identity $zMatching) 'LINUX_ZOMBIE_MATCHING_BIRTH_NOT_CLOSED'
          Assert-Spec009Condition (-not (Test-Spec009ProcessClosed -Identity $zMismatched)) 'LINUX_ZOMBIE_WRONG_BIRTH_FALSELY_CLOSED'
        } finally {
          if ($zParent) {
            try { $zParent.Kill($true); $zParent.WaitForExit(2000) | Out-Null } catch {}
          }
        }
      } else {
        # 5. Stale probe after real exit (HasExited=false) must re-observe kernel absence -> 0.
        $script:probeInjected = $false
        function Get-Process {
          [CmdletBinding()]param([int[]]$Id)
          $found = @(& $script:nativeGetProcess @PSBoundParameters)
          if (-not $script:probeInjected -and $Id -contains $child.Id) {
            $script:probeInjected = $true
            [IO.File]::WriteAllText($p.release, 'EXIT')
            Assert-Spec009Condition ($child.WaitForExit(1000)) 'CONTROLLED_EXIT_UNPROVEN'
            return [pscustomobject]@{Id=$child.Id;HasExited=$false}
          }
          $found
        }
        $staleCount = Get-Spec009UnclosedProcessCount -Manifest $m -Context $c
        Remove-Item Function:\\Get-Process
        Assert-Spec009Condition ($staleCount -eq 0) ('STALE_PROBE_EXPECTED_0_GOT_' + $staleCount)
      }

      Stop-Spec009Run -Manifest $m -Context $c
      $finalCount = Get-Spec009UnclosedProcessCount -Manifest $m -Context $c
      Assert-Spec009Condition ($finalCount -eq 0) ('FINAL_EXPECTED_0_GOT_' + $finalCount)
      'OBSERVE_CLOSED_UNIFIED_PASS'
    } finally {
      Stop-Spec009Run -Manifest $m -Context $c
    }
  `,
    ],
    {
      encoding: 'utf8',
      timeout: 25_000,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        TEMP: os.tmpdir(),
        SPEC009_REPO: repo,
      },
      input: JSON.stringify({
        manifest,
        context,
        node: process.execPath,
        entry: entryFile,
        ready: readyFile,
        release: releaseFile,
      }),
    },
  );
  try {
    if (result.error) throw result.error;
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('OBSERVE_CLOSED_UNIFIED_PASS');
  } finally {
    if (result.status === 0) {
      rmSync(root, { recursive: true });
    }
  }
}, 30_000);

it('T095 controlled ledger failure keeps Collect, Stop and eligible Clean independent without claiming all I4 scenarios', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'spec009-t095-accept-fail-'));
  const runId = randomUUID();
  const owner = 'spec009-t095-accept-fail';
  const secretFile = path.join(root, 'credentials.json');
  writeFileSync(secretFile, '{}', { mode: 0o600 });
  const manifest = {
    manifestVersion: 1,
    runId,
    owner,
    codeSha: 'a'.repeat(40),
    configurationSha: 'b'.repeat(64),
    runDirectory: root,
    secretFile,
    environment: { NODE_ENV: 'test', source: 'explicit', loadDotEnv: false },
    closure: { retentionDays: 7, stopIndependentOfAccept: true, preservePendingEvidence: true },
    versions: {
      node: '24.23.0',
      postgres: '16.8',
      redis: '8.12.0',
      redisClient: '6.4.0',
      k6: '2.4.0',
    },
    resources: {
      postgres: {
        host: '127.0.0.1',
        port: 59441,
        database: `hra_test_spec009_${runId.replaceAll('-', '')}`,
        container: `spec009-${runId}-pg`,
        incarnation: randomUUID(),
        exclusive: true,
        owner,
        runId,
      },
      redis: {
        host: '127.0.0.1',
        port: 59442,
        database: 0,
        container: `spec009-${runId}-redis`,
        incarnation: randomUUID(),
        exclusive: true,
        owner,
        runId,
      },
    },
    topology: { instances: 1 },
    phases: { warmupSeconds: 0, effectiveSeconds: 60 },
    windows: { startUtc: '2026-12-04T12:00:00.000Z', cutUtc: '2026-12-04T12:01:00.000Z' },
    clock: { accredited: true, maxDriftMs: 1, jumped: false, regressed: false },
  };
  const manifestPath = path.join(root, 'manifest.json');
  writeFileSync(manifestPath, JSON.stringify(manifest), 'utf8');
  // Ledger with deliberate ACCEPT failure (100% saturation S + missing FIN crash -> executionOutcome FAILED/INVALID)
  writeFileSync(
    path.join(root, 'ledger.ndjson'),
    [
      JSON.stringify({
        type: 'EMIT',
        attemptId: { runId, actorOpaque: 'actor-fail-1', ordinal: 1 },
        operationId: 'listActiveSpecialties',
        category: 'F',
        instanceId: randomUUID(),
        emittedAtUtc: '2026-12-04T12:00:10.000Z',
        legitimacy: { legitimate: true, source: 'LEGITIMATE' },
        correlationId: randomUUID(),
      }),
      JSON.stringify({
        type: 'FIN',
        attemptId: { runId, actorOpaque: 'actor-fail-1', ordinal: 1 },
        finishedAtUtc: '2026-12-04T12:00:10.050Z',
        elapsedObservedMs: 50,
        operationalOutcome: 'SATURATION',
        httpOutcome: { status: 503, complete: true },
        acceptanceClass: 'S',
      }),
      JSON.stringify({
        type: 'EMIT',
        attemptId: { runId, actorOpaque: 'actor-crash-2', ordinal: 1 },
        operationId: 'confirmOwnAppointment',
        category: 'M',
        instanceId: randomUUID(),
        emittedAtUtc: '2026-12-04T12:00:20.000Z',
        legitimacy: { legitimate: true, source: 'LEGITIMATE' },
        correlationId: randomUUID(),
      }),
    ].join('\n') + '\n',
    'utf8',
  );
  const res = await observeSupervisorExit(
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      `
      $ErrorActionPreference = 'Stop'
      . (Join-Path $env:SPEC009_REPO 'scripts/performance/spec009-evidence.ps1')
      $m = [IO.File]::ReadAllText($env:SPEC009_MANIFEST) | ConvertFrom-Json
      $c = [pscustomobject]@{ runId=$env:SPEC009_RUN_ID; owner=$env:SPEC009_OWNER; repositoryRoot=$env:SPEC009_REPO }
      # The deliberate failure is a C acceptance fixture with a sealed identity,
      # not a failure caused accidentally by a missing/unknown profile.
      $m | Add-Member -NotePropertyName evaluation -NotePropertyValue ([pscustomobject]@{
        profile='C'; purpose='acceptance'; configurationSha=$m.configurationSha
        bindingSha=(Get-Spec009Digest ('C|acceptance|' + $m.configurationSha))
      })
      $sealed = $m | ConvertTo-Json -Depth 30 -Compress
      [IO.File]::WriteAllText($env:SPEC009_MANIFEST, $sealed, [Text.UTF8Encoding]::new($false))
      [IO.File]::WriteAllText((Join-Path $m.runDirectory 'manifest.sha256'), (Get-Spec009Digest $sealed), [Text.UTF8Encoding]::new($false))
      Write-Spec009Event -Manifest $m -Context $c -Type 'RUN_STARTED' -Data @{profile='C'} | Out-Null
      $collected = Invoke-Spec009Collect -Manifest $m -Context $c | ConvertFrom-Json
      if ($collected.invalidationReasons -contains 'PROFILE_UNKNOWN') { throw 'PROFILE_IDENTITY_MUST_BE_VALID' }
      if ($collected.executionOutcome -ceq 'APPROVED') { throw 'ACCEPT_MUST_NOT_APPROVE' }
      # Freeze manifest and prove Stop + Clean still succeed independently of ACCEPT failure
      $sha = Join-Path $m.runDirectory 'manifest.sha256'
      $json = $m | ConvertTo-Json -Depth 30 -Compress
      [IO.File]::WriteAllText($env:SPEC009_MANIFEST, $json, [Text.UTF8Encoding]::new($false))
      [IO.File]::WriteAllText($sha, (Get-Spec009Digest $json), [Text.UTF8Encoding]::new($false))
      Stop-Spec009Run -Manifest $m -Context $c
      $cleaned = Clear-Spec009Run -Manifest $m -Context $c
      if ($cleaned.status -cne 'CLEAN') { throw 'CLEAN_NOT_ELIGIBLE' }
      'T095_I4_ACCEPT_FAIL_CLOSED_PASS'
      `,
    ],
    {
      encoding: 'utf8',
      timeout: 25_000,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        TEMP: os.tmpdir(),
        NODE_ENV: 'test',
        SPEC009_REPO: repo,
        SPEC009_MANIFEST: manifestPath,
        SPEC009_RUN_ID: runId,
        SPEC009_OWNER: owner,
      },
    },
  );
  try {
    if (res.error) throw res.error;
    expect(res.status, res.stderr).toBe(0);
    expect(res.stdout).toContain('T095_I4_ACCEPT_FAIL_CLOSED_PASS');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 30_000);
