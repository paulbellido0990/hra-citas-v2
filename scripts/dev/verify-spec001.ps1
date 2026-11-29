[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repo = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$npm = if ($env:OS -eq 'Windows_NT') { 'npm.cmd' } else { 'npm' }
$reports = Join-Path ([IO.Path]::GetTempPath()) ('hra-spec001-' + [guid]::NewGuid())
$apiReport = Join-Path $reports 'backend.json'
$webReport = Join-Path $reports 'browser.json'
$previousWebReport = $env:PLAYWRIGHT_JSON_OUTPUT_FILE
$findings = [Collections.Generic.List[string]]::new()

function Invoke-Check([string] $Name, [scriptblock] $Command) {
    Write-Host "`n== $Name =="
    & $Command
    if ($LASTEXITCODE -eq 0) {
        Write-Host "PASS $Name"
    } else {
        $findings.Add("$Name failed (exit $LASTEXITCODE)")
    }
}

function Get-BrowserChecks($Suites) {
    foreach ($suite in $Suites) {
        if ($suite.PSObject.Properties['specs']) {
            foreach ($spec in $suite.specs) {
                foreach ($run in $spec.tests) {
                    [pscustomobject]@{
                        Name = $spec.title
                        Passed = $run.status -eq 'expected' -and $run.expectedStatus -eq 'passed' -and
                            @($run.results).Count -eq 1 -and $run.results[0].status -eq 'passed'
                    }
                }
            }
        }
        if ($suite.PSObject.Properties['suites']) { Get-BrowserChecks $suite.suites }
    }
}

function Write-Evidence([string] $Criterion, [string[]] $Titles) {
    $complete = $true
    foreach ($title in $Titles) {
        $runs = @($checks | Where-Object { $_.Name -eq $title })
        if ($runs.Count -ne 1 -or -not $runs[0].Passed) {
            $findings.Add("$Criterion missing unique passing evidence: $title")
            $complete = $false
        }
    }
    if ($complete) { Write-Host "$Criterion PASS ($($Titles.Count) named automated checks)" }
}

Push-Location $repo
try {
    # The suites create random TEST databases through the postgres maintenance database.
    $guard = @(
        "const assert = require('node:assert/strict');"
        "require('dotenv').config({ path: '.env' });"
        "const host = (value) => ['localhost', '127.0.0.1', '::1', '[::1]'].includes(value);"
        "const db = URL.parse(process.env.DATABASE_URL ?? ''); assert(db, 'Missing or invalid database URL');"
        "assert(['postgres:', 'postgresql:'].includes(db.protocol) && host(db.hostname));"
        "assert(!['host', 'hostaddr', 'service', 'port'].some((key) => db.searchParams.has(key)));"
        "assert(host(process.env.SMTP_HOST ?? 'localhost'));"
    ) -join ' '
    & node -e $guard
    if ($LASTEXITCODE -ne 0) { throw 'Expected loopback PostgreSQL and Mailpit for synthetic SPEC-001 validation.' }
    [void] [IO.Directory]::CreateDirectory($reports)
    Invoke-Check 'Lint' { & $npm run lint }
    Invoke-Check 'Typecheck' { & $npm run typecheck }
    Invoke-Check 'Build' { & $npm run build }
    Invoke-Check 'Backend' {
        & $npm --workspace apps/api run test -- --reporter=verbose --reporter=json "--outputFile=$apiReport"
    }
    $env:PLAYWRIGHT_JSON_OUTPUT_FILE = $webReport
    Invoke-Check 'Browser and accessibility' { & $npm --workspace apps/web run test:e2e -- --reporter=list,json }
    Invoke-Check 'Git whitespace' { & git diff --check }

    $checks = @(
        if (Test-Path -LiteralPath $apiReport) {
            $result = Get-Content -LiteralPath $apiReport -Raw -Encoding UTF8 | ConvertFrom-Json
            foreach ($file in $result.testResults) {
                foreach ($test in $file.assertionResults) {
                    [pscustomobject]@{ Name = $test.title; Passed = $test.status -eq 'passed' }
                }
            }
            if ($result.numPendingTests -or $result.numTodoTests) {
                $findings.Add('The backend report contains pending or todo tests.')
            }
        } else {
            $findings.Add('Backend JSON report missing.')
        }
        if (Test-Path -LiteralPath $webReport) {
            $result = Get-Content -LiteralPath $webReport -Raw -Encoding UTF8 | ConvertFrom-Json
            Get-BrowserChecks $result.suites
            if ($result.stats.skipped -or $result.stats.flaky) {
                $findings.Add('The browser report contains skipped or flaky tests.')
            }
        } else {
            $findings.Add('Browser JSON report missing.')
        }
    )

    $contract = 'validates successful HTTP responses across all 18 OpenAPI operations'
    $registration = 'registers without role, session or hospital link, resends and consumes once under concurrency'
    $invalid = 'returns the same denial for ineligible and unknown accounts, wrong passwords and DNI'
    $session = 'issues a STANDARD cookie and identity, rotates CSRF and revokes it at logout'
    $expiry = 'persists idle and absolute expiration at the exact boundaries'
    $mfa = 'enrolls once, stores only ciphertext and rotates the pending session and CSRF'
    $mfaLimit = 'rejects ordinary and expired contexts and revokes the pre-session at five failed codes'
    $mfaReset = 'enforces another verified admin, idempotency and rollback of a failed reset audit'
    $ownership = 'links via a verified privileged actor and reads only the linked summary as its owner'
    $rbac = 'requires MFA for administration, forbids self-escalation and revokes on privilege changes'
    $noEnumeration = 'returns one generic response for known, absent and ineligible accounts without awaiting delivery'
    $recovery = 'consumes one token across concurrent confirmations and revokes every active session'
    $abuse = @(
        'uses the socket origin and keeps the shared registration quota under parallel requests'
        'rejects expired and altered tokens, audits a real rollback and returns 429 at the threshold'
        'enforces separate five-failure quotas for account and IP and audits blocking'
        $mfaLimit
        'blocks on the third request and fifth failed confirmation independently of eligibility'
    )
    $audit = @(
        'combines all filters, projects only AuditLogItem and records filter names without values'
        'rejects SQL UPDATE and DELETE and persists failure independently after read audit rollback'
        'keeps live contact, recovery and MFA secrets out of Pino and persisted audit'
    )
    $a11y = 'SC-009 real registration, contact verification and login by keyboard'

    Write-Host "`n== Quickstart =="
    Write-Evidence 'A' @($contract, $registration, $invalid, $ownership,
        'US1 browser registration, synthetic Mailpit delivery and contact activation')
    Write-Evidence 'B' @($session, $expiry, 'keeps CSRF bound to its preauthentication or rotated session context')
    Write-Evidence 'C' @($contract, $mfa, $mfaLimit, $mfaReset)
    Write-Evidence 'D' @($ownership, $rbac,
        'commits one concurrent link, supports optional keys and revalidates permission before replay')
    Write-Evidence 'E' (@($noEnumeration, $recovery) + $abuse)
    Write-Evidence 'F' ($audit + @($a11y,
        'requires verified MFA, searches by correlation and paginates the accessible audit view'))

    Write-Host "`n== Success criteria (automated evidence) =="
    Write-Evidence 'SC-001' @($contract, $registration)
    Write-Evidence 'SC-002' @($registration, $invalid, $ownership, $noEnumeration)
    Write-Evidence 'SC-003' @($mfa, $mfaLimit, $mfaReset, $rbac)
    Write-Evidence 'SC-004' @($ownership, $rbac,
        'revalidates a permission withdrawn while waiting for the account lock')
    Write-Evidence 'SC-005' @($session, $expiry, $recovery, $rbac)
    Write-Evidence 'SC-006' @($noEnumeration)
    Write-Evidence 'SC-007' $abuse
    Write-Evidence 'SC-008' $audit
    Write-Evidence 'SC-009' @($a11y)
    Write-Host 'Manual accessibility review and human timing were not run by this verifier.'

    $schedulingContract = 'enforces capacity and policy boundaries, preserves slot identity and reopens only by express action'
    $schedulingPreparation = 'serializes both arrival orders for physician overlap, room overlap and accumulated shift capacity'
    $schedulingBrowser = 'SPEC-003 automated keyboard publication, filtered availability and blocking at 320 px'

    Write-Host "`n== SPEC-003 quickstart (automated evidence) =="
    Write-Evidence 'A' @('creates, lists and edits physicians through live HRA authorization and rejects unsafe variants',
        'migrates a populated SPEC-002 database and preserves historical migrations, rows and grants')
    Write-Evidence 'B' @($schedulingPreparation,
        'uses Lima calendar boundaries and excludes the first day outside the horizon',
        'adds SPEC-003 on a clean database with physical exclusion on each resource')
    Write-Evidence 'C (17 HTTP operations)' @($schedulingContract)
    Write-Evidence 'D' @($schedulingPreparation,
        'keeps occupancy and suppresses each slot once when blockers race publication, capacity changes and reactivation in either order')
    Write-Evidence 'E' @($schedulingContract,
        'extends DEMO grants by action while retaining prior permissions and denying cross-role actions',
        'retains typed capacity and revision evidence in real append-only audit rows')
    Write-Evidence 'F (automated portion only)' @($schedulingBrowser)
    Write-Host 'For human evidence and observed limitations see specs/003-medical-schedules/quickstart.md (COM-045).'

    if ($findings.Count) {
        Write-Host "`n== Open findings =="
        $findings | ForEach-Object { Write-Host $_ }
        exit 1
    }
    exit 0
} finally {
    $env:PLAYWRIGHT_JSON_OUTPUT_FILE = $previousWebReport
    foreach ($file in @($apiReport, $webReport, $reports)) {
        if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
    }
    Pop-Location
}
