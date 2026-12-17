# Run in the backend on the networked deployment machine. No switch means read-only production checks.
[CmdletBinding()]
param([switch]$ProductionDatabaseConfirmed)

$ErrorActionPreference = "Stop"
$PSNativeCommandUseErrorActionPreference = $false
$backend = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$frontend = (Resolve-Path (Join-Path $backend "..\axivon-frontend")).Path
$migration = "20261215173500_contract_document_data"
$previousColor = $env:NO_COLOR
$previousFallback = $env:ALLOW_CONTENT_FALLBACK_ON_BUILD
$env:NO_COLOR = "1"
$env:ALLOW_CONTENT_FALLBACK_ON_BUILD = "false"

# Keep CLI output private, including database URLs and Wrangler bindings.
function Invoke-AxivonReleaseStep {
    param([string]$Label, [string]$Program, [string[]]$Arguments, [switch]$Inspect)
    $ErrorActionPreference = "Continue"
    $report = & $Program @Arguments 2>&1 | Out-String
    $code = $LASTEXITCODE
    if ($Inspect) { return [pscustomobject]@{ Code=$code; Text=$report } }
    if ($code -ne 0) {
        $reason = [regex]::Match($report, 'P[0-9]{4}|EACCES|ENOTFOUND|EPERM|ETIMEDOUT|fetch failed|non-fast-forward|not authenticated|unable to access|Could not connect to server').Value
        throw "$Label failed (exit $code) $reason"
    }
    Write-Host "Passed - $Label"
}

Push-Location -LiteralPath $backend
try {
    $sql = (Get-Content -Raw -LiteralPath ".\prisma\migrations\$migration\migration.sql").Trim()
    if ($sql -cne 'ALTER TABLE "Contract" ADD COLUMN IF NOT EXISTS "documentData" JSONB;') {
        throw "The agreement migration changed. Review the SQL before deploying."
    }

    Invoke-AxivonReleaseStep "Prisma validation" npx.cmd @("prisma","validate")
    Invoke-AxivonReleaseStep "Prisma generation" npx.cmd @("prisma","generate")
    Invoke-AxivonReleaseStep "Database target consistency" node.exe @("-e", "require('dotenv').config({quiet:true});try{const db=new URL(process.env.DATABASE_URL),d=new URL(process.env.DIRECT_URL),host=u=>u.hostname.replace(/-pooler\./,'.');if(!host(d).endsWith('.neon.tech')||host(db)!==host(d)||db.pathname!==d.pathname||![db,d].every(u=>['require','verify-full','verify-ca'].includes(u.searchParams.get('sslmode'))))process.exit(1)}catch{process.exit(1)}")
    $status = Invoke-AxivonReleaseStep "Migration status" npx.cmd @("prisma","migrate","status") -Inspect
    $list = Invoke-AxivonReleaseStep "Cloudflare bindings" npx.cmd @("wrangler","secret","list","--format","json") -Inspect
    $problems = @()
    $pending = @([regex]::Matches($status.Text, '\b\d{14}_[a-zA-Z0-9_]+\b') | ForEach-Object { $_.Value })
    $upToDate = $status.Code -eq 0 -and $status.Text -match 'Database schema is up to date'
    $onlyExpected = $status.Code -eq 1 -and $status.Text -match 'have not yet been applied' -and
        $pending.Count -eq 1 -and $pending[0] -ceq $migration -and
        $status.Text -notmatch 'P[0-9]{4}|failed migration|diverged|modified after'
    if (-not ($upToDate -or $onlyExpected)) {
        $reason = [regex]::Match($status.Text, 'P[0-9]{4}|EACCES|ENOTFOUND|ETIMEDOUT').Value
        $problems += "Cannot confirm the pending migrations ($reason)."
    }
    if ($list.Code -ne 0) {
        $problems += "Cloudflare bindings unavailable. Check network access and Wrangler login."
    } elseif ($list.Text -notmatch '"(RESEND_API_KEY|BREVO_API_KEY|EMAIL_WEBHOOK_URL)"' -or $list.Text -notmatch '"DATABASE_URL"') {
        $problems += "The Worker needs a mail provider secret and its database binding."
    }
    if ($problems.Count) { throw ($problems -join " ") }
    if (-not $ProductionDatabaseConfirmed) {
        Write-Host "Preflight only. Verify that .env targets the production Neon branch before using -ProductionDatabaseConfirmed."
        return
    }

    Invoke-AxivonReleaseStep "Backend typecheck" npx.cmd @("tsc","--noEmit")
    Invoke-AxivonReleaseStep "Worker packaging" npx.cmd @("wrangler","deploy","--dry-run")
    Set-Location -LiteralPath $frontend
    $branch = Invoke-AxivonReleaseStep "Frontend branch" git.exe @("branch","--show-current") -Inspect
    $state = Invoke-AxivonReleaseStep "Frontend status" git.exe @("status","--porcelain") -Inspect
    if ($branch.Text.Trim() -ne "main" -or $state.Code -ne 0 -or $state.Text.Trim()) { throw "Review frontend branch or changes before release." }
    Invoke-AxivonReleaseStep "Frontend typecheck" npx.cmd @("tsc","--noEmit")
    Invoke-AxivonReleaseStep "Cloudflare build with live content" npm.cmd @("run","build:cf")
    Invoke-AxivonReleaseStep "Check GitHub access" git.exe @("ls-remote","--exit-code","origin","refs/heads/main")
    Set-Location -LiteralPath $backend
    if ($onlyExpected) { Invoke-AxivonReleaseStep "Agreement migration" npx.cmd @("prisma","migrate","deploy") }
    Invoke-AxivonReleaseStep "Migration verification" npx.cmd @("prisma","migrate","status")
    Invoke-AxivonReleaseStep "Publish backend" npx.cmd @("wrangler","deploy")
    $health = Invoke-RestMethod -Uri "https://api.axivontech.in/health" -TimeoutSec 30
    if ($health.status -ne "ok") { throw "Backend health check did not pass." }
    Write-Host "API responded with status ok."
    Set-Location -LiteralPath $frontend
    Invoke-AxivonReleaseStep "Push frontend main" git.exe @("push","origin","main")
    $home = Invoke-WebRequest -Uri "https://axivontech.in" -UseBasicParsing -TimeoutSec 30
    Write-Host "Homepage HTTP $($home.StatusCode). Verify the new commit in Cloudflare."
    Write-Host "In Admin > Settings > Email delivery, send a test to info@axivontech.in and check the inbox."
} finally {
    $env:NO_COLOR = $previousColor
    $env:ALLOW_CONTENT_FALLBACK_ON_BUILD = $previousFallback
    Pop-Location
}
