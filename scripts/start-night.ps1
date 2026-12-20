# Spec 07: start a full 6-hour night (or a 15-minute FAST=1 practice run).
#
#   powershell -File scripts/start-night.ps1 [-RunsDir runs] [-ShopPort 3000] [-Fast]
param(
  [string]$RunsDir = "runs",
  [int]$ShopPort = 3000,
  [switch]$Fast
)
$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)

if ($Fast) { $env:FAST = "1" }
$isFast = ($env:FAST -eq "1")

# Load .env into the script's environment so we know WATCHED_REPO_DIR and INGEST_PORT.
if (Test-Path ".env") {
  foreach ($line in Get-Content ".env") {
    if ($line -match '^\s*([^#\s=]+)\s*=\s*(.*)$') {
      $k = $Matches[1].Trim()
      $v = $Matches[2].Trim()
      if ($v.StartsWith('"') -and $v.EndsWith('"') -and $v.Length -ge 2) { $v = $v.Substring(1, $v.Length - 2) }
      if (-not [Environment]::GetEnvironmentVariable($k)) {
        [Environment]::SetEnvironmentVariable($k, $v, "Process")
      }
    }
  }
}

$node = (& node -p "process.execPath").Trim()
$runs = [System.IO.Path]::GetFullPath((Join-Path (Get-Location) $RunsDir))
New-Item -ItemType Directory -Force -Path $runs | Out-Null

Write-Host "start-night: checking config..."
& $node src/cli.ts check
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

$shopDir = [System.IO.Path]::GetFullPath($env:WATCHED_REPO_DIR)
$ingestPort = if ($env:INGEST_PORT) { $env:INGEST_PORT } else { "8787" }
$utcDate = (Get-Date).ToUniversalTime().ToString("yyyy-MM-dd")
$runLog = Join-Path $runs "night-$utcDate.jsonl"

$shop = $null
$sedena = $null
$traffic = $null

function Stop-Proc($p) {
  if ($null -ne $p -and -not $p.HasExited) {
    Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
    $p.WaitForExit()
  }
}

try {
  $sedena = Start-Process -FilePath $node -PassThru -NoNewWindow `
    -ArgumentList "src/cli.ts start --runs-dir `"$runs`"" `
    -RedirectStandardOutput (Join-Path $runs "sedena.out.log") -RedirectStandardError (Join-Path $runs "sedena.err.log")
  Write-Host "start-night: sedena started (pid $($sedena.Id))"

  $prevIngestUrl = $env:SEDENA_INGEST_URL
  try {
    $env:PORT = "$ShopPort"
    $env:SEDENA_INGEST_URL = "http://localhost:$ingestPort"
    $shop = Start-Process -FilePath $node -WorkingDirectory $shopDir -PassThru -NoNewWindow `
      -ArgumentList "src/server.ts" `
      -RedirectStandardOutput (Join-Path $runs "shop.out.log") -RedirectStandardError (Join-Path $runs "shop.err.log")
    Write-Host "start-night: shop started in $shopDir on http://localhost:$ShopPort (pid $($shop.Id))"
  } finally {
    $env:SEDENA_INGEST_URL = $prevIngestUrl
  }

  # Wait briefly for shop to listen before starting traffic.
  $deadline = (Get-Date).AddSeconds(20)
  while ($true) {
    if ($shop.HasExited) { throw "start-night: shop exited early ($($shop.ExitCode))" }
    try {
      Invoke-RestMethod -Uri "http://localhost:$ShopPort/products" -Method Get | Out-Null
      break
    } catch {
      if ((Get-Date) -gt $deadline) { throw "start-night: shop never answered on :$ShopPort" }
      Start-Sleep -Milliseconds 200
    }
  }

  $traffic = Start-Process -FilePath $node -WorkingDirectory $shopDir -PassThru -NoNewWindow `
    -ArgumentList "scripts/traffic.ts --base http://localhost:$ShopPort" `
    -RedirectStandardOutput (Join-Path $runs "traffic.out.log") -RedirectStandardError (Join-Path $runs "traffic.err.log")
  $fastLabel = if ($isFast) { "1" } else { "0" }
  Write-Host "start-night: traffic started (pid $($traffic.Id), FAST=$fastLabel)"
  Write-Host "start-night: run log is $runLog"
  Write-Host "start-night: check progress anytime with: node src/cli.ts status --runs-dir `"$runs`""

  $traffic.WaitForExit()
  Write-Host "start-night: traffic finished (exit $($traffic.ExitCode))"

  if ($isFast) {
    Write-Host "start-night: FAST=1 mode - generating and sending morning report..."
    & $node src/cli.ts report --runs-dir "$runs"
  }
}
finally {
  Stop-Proc $traffic
  Stop-Proc $sedena
  Stop-Proc $shop
}
