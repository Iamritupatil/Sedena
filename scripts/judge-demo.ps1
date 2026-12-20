# Spec 07: the whole Sedena flow in about two minutes:
# start in FAST mode, trigger bug A in demo-shop, pull the plug mid-sweep, restart, show what resumed,
# print status and print the morning report.
#
#   powershell -File scripts/judge-demo.ps1 [-Dir <temp-dir>]
param(
  [string]$Dir = ""
)
$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)

$node = (& node -p "process.execPath").Trim()
if ($Dir -eq "") {
  $Dir = Join-Path ([System.IO.Path]::GetTempPath()) ("sedena-judge-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
}
New-Item -ItemType Directory -Force -Path $Dir | Out-Null

$worldJson = Join-Path $Dir "world.json"
$world = $null
$shop = $null
$run1 = $null
$run2 = $null

function Stop-IfRunning($proc) {
  if ($null -ne $proc -and -not $proc.HasExited) {
    Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
    $proc.WaitForExit()
  }
}

try {
  $env:FAST = "1"
  $world = Start-Process -FilePath $node -PassThru -NoNewWindow `
    -ArgumentList "scripts/pull-the-plug-world.ts --dir `"$Dir`"" `
    -RedirectStandardOutput (Join-Path $Dir "world.out.log") -RedirectStandardError (Join-Path $Dir "world.err.log")

  $deadline = (Get-Date).AddSeconds(20)
  while (-not (Test-Path $worldJson)) {
    if ($world.HasExited) { throw "judge-demo: world exited ($($world.ExitCode))" }
    if ((Get-Date) -gt $deadline) { throw "judge-demo: world timeout" }
    Start-Sleep -Milliseconds 100
  }
  $w = Get-Content $worldJson -Raw | ConvertFrom-Json

  $shopPort = [int]$w.ingestPort + 1
  $shopDir = (Resolve-Path "demo-shop").Path

  $env:OMEGA_HOME = $w.omegaHome
  $env:WATCHED_REPO_DIR = $w.shopDir
  $env:GITHUB_REPO = "o/shop"
  $env:GITHUB_TOKEN = "local-demo-gh"
  $env:GITHUB_API_URL = $w.mockUrl
  $env:GITHUB_GIT_REMOTE = $w.bare
  $env:SONAR_TOKEN = "local-demo-sonar"
  $env:SONAR_ORG = "org"
  $env:SONAR_PROJECT_KEY = "org_shop"
  $env:SONAR_HOST = $w.mockUrl
  $env:TIRION_BIN = $w.tirionBin
  $env:OMEGA_MODEL = ""
  $env:TIRION_MODEL = ""
  $env:INGEST_PORT = "$($w.ingestPort)"

  $runs = $w.runsDir
  $run1 = Start-Process -FilePath $node -PassThru -NoNewWindow `
    -ArgumentList "src/cli.ts start --runs-dir `"$runs`"" `
    -RedirectStandardOutput (Join-Path $Dir "sedena1.out.log") -RedirectStandardError (Join-Path $Dir "sedena1.err.log")
  Write-Host "judge-demo: [1/5] Sedena started in FAST=1 mode (pid $($run1.Id), runs $runs)"

  $env:PORT = "$shopPort"
  $env:SEDENA_INGEST_URL = "http://127.0.0.1:$($w.ingestPort)"
  $shop = Start-Process -FilePath $node -WorkingDirectory $shopDir -PassThru -NoNewWindow `
    -ArgumentList "src/server.ts" `
    -RedirectStandardOutput (Join-Path $Dir "shop.out.log") -RedirectStandardError (Join-Path $Dir "shop.err.log")

  $deadline = (Get-Date).AddSeconds(20)
  while ($true) {
    if ($shop.HasExited) { throw "judge-demo: demo-shop exited early" }
    try {
      Invoke-RestMethod -Uri "http://127.0.0.1:$shopPort/products" -Method Get | Out-Null
      break
    } catch {
      if ((Get-Date) -gt $deadline) { throw "judge-demo: demo-shop did not listen on :$shopPort" }
      Start-Sleep -Milliseconds 150
    }
  }

  # Wait for Sedena's ingest server to listen before triggering the crash.
  $deadline = (Get-Date).AddSeconds(20)
  $sedenaOut = Join-Path $Dir "sedena1.out.log"
  while (-not ((Test-Path $sedenaOut) -and (Select-String -Path $sedenaOut -Pattern "POST http://" -Quiet))) {
    if ($run1.HasExited) { throw "judge-demo: sedena 1 exited early: $(Get-Content "$Dir\sedena1.err.log" -Raw -ErrorAction SilentlyContinue)" }
    if ((Get-Date) -gt $deadline) { throw "judge-demo: sedena 1 never started listening" }
    Start-Sleep -Milliseconds 150
  }

  curl.exe -s -o NUL -X POST "http://127.0.0.1:$shopPort/cart/total" -H "content-type: application/json" --data-raw '{\"items\":[]}'
  Write-Host "judge-demo: [2/5] Triggered bug A on demo-shop :$shopPort -> POST /ingest"

  $deadline = (Get-Date).AddSeconds(60)
  while ($true) {
    if ($run1.HasExited) { throw "judge-demo: sedena 1 exited early" }
    $st = (& $node src/cli.ts status --runs-dir "$runs" | Out-String)
    if ($st -match "sweep\s+checking_gate") { break }
    if ((Get-Date) -gt $deadline) { throw "judge-demo: sweep never entered checking_gate:`n$st" }
    Start-Sleep -Milliseconds 200
  }

  Stop-Process -Id $run1.Id -Force
  $run1.WaitForExit()
  Write-Host "judge-demo: [3/5] Pulled the plug (Stop-Process -Force on pid $($run1.Id)) mid-sweep"

  $run2 = Start-Process -FilePath $node -PassThru -NoNewWindow `
    -ArgumentList "src/cli.ts start --runs-dir `"$runs`"" `
    -RedirectStandardOutput (Join-Path $Dir "sedena2.out.log") -RedirectStandardError (Join-Path $Dir "sedena2.err.log")

  $deadline = (Get-Date).AddSeconds(60)
  while ($true) {
    if ($run2.HasExited) { throw "judge-demo: sedena 2 exited early" }
    $st = (& $node src/cli.ts status --runs-dir "$runs" | Out-String)
    $sweepCount = ([regex]::Matches($st, "sweep\s+pr_opened")).Count
    if ($st -match "incident\s+pr_opened" -and $sweepCount -ge 2) { break }
    if ((Get-Date) -gt $deadline) { throw "judge-demo: did not finish after restart:`n$st" }
    Start-Sleep -Milliseconds 200
  }
  Stop-IfRunning $run2
  Write-Host "judge-demo: [4/5] Resumed pid $($run2.Id) and finished:"
  & $node scripts/pull-the-plug-report.ts --runs-dir "$runs" --world-dir "$Dir"
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

  Write-Host "judge-demo: [5/5] Status and morning report:"
  & $node src/cli.ts status --runs-dir "$runs"
  & $node src/cli.ts report --runs-dir "$runs"
}
finally {
  Stop-IfRunning $shop
  Stop-IfRunning $run1
  Stop-IfRunning $run2
  Stop-IfRunning $world
}
