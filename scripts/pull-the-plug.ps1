# Spec 05 pull-the-plug test: start Sedena, wait until a sweep item is in progress (checking_gate),
# kill Sedena hard with Stop-Process -Force, restart it, wait for every item to finish, and print
# from the ledger and run log which items resumed and which steps were NOT repeated.
#
#   powershell -File scripts/pull-the-plug.ps1 [-Dir <temp-dir>]
param(
  [string]$Dir = ""
)
$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)

$node = (& node -p "process.execPath").Trim()
if ($Dir -eq "") {
  $Dir = Join-Path ([System.IO.Path]::GetTempPath()) ("sedena-plug-" + [guid]::NewGuid().ToString("N").Substring(0, 8))
}
New-Item -ItemType Directory -Force -Path $Dir | Out-Null

$worldJson = Join-Path $Dir "world.json"
$worldOut = Join-Path $Dir "world.out.log"
$worldErr = Join-Path $Dir "world.err.log"
$world = $null
$run1 = $null
$run2 = $null

function Stop-IfRunning($proc) {
  if ($null -ne $proc -and -not $proc.HasExited) {
    Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
    $proc.WaitForExit()
  }
}

try {
  $world = Start-Process -FilePath $node -PassThru -NoNewWindow `
    -ArgumentList "scripts/pull-the-plug-world.ts --dir `"$Dir`"" `
    -RedirectStandardOutput $worldOut -RedirectStandardError $worldErr

  $deadline = (Get-Date).AddSeconds(20)
  while (-not (Test-Path $worldJson)) {
    if ($world.HasExited) { throw "pull-the-plug: world exited ($($world.ExitCode)): $(Get-Content $worldErr -Raw -ErrorAction SilentlyContinue)" }
    if ((Get-Date) -gt $deadline) { throw "pull-the-plug: world did not become ready" }
    Start-Sleep -Milliseconds 100
  }
  $w = Get-Content $worldJson -Raw | ConvertFrom-Json
  Write-Host "pull-the-plug: world ready in $($w.root)"

  $env:OMEGA_HOME = $w.omegaHome
  $env:WATCHED_REPO_DIR = $w.shopDir
  $env:GITHUB_REPO = "o/shop"
  $env:GITHUB_TOKEN = "fake-gh-token"
  $env:GITHUB_API_URL = $w.mockUrl
  $env:GITHUB_GIT_REMOTE = $w.bare
  $env:SONAR_TOKEN = "fake-sonar-token"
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
  Write-Host "pull-the-plug: sedena run 1 started, pid $($run1.Id)"

  # Wait for ingest server, then send one crash (bug A).
  $ingestUrl = "http://127.0.0.1:$($w.ingestPort)/ingest"
  $posted = $false
  $deadline = (Get-Date).AddSeconds(20)
  while (-not $posted) {
    if ($run1.HasExited) { throw "pull-the-plug: sedena run 1 exited early ($($run1.ExitCode)): $(Get-Content "$Dir\sedena1.err.log" -Raw -ErrorAction SilentlyContinue)" }
    try {
      $payload = @{
        service = "shop-api"
        level = "error"
        message = "Reduce of empty array with no initial value"
        stack = "TypeError: Reduce of empty array with no initial value`n    at total ($($w.shopDir)\src\routes\cart.ts:3:17)"
        url = "/cart/total"
        count = 1
      } | ConvertTo-Json -Compress
      Invoke-RestMethod -Uri $ingestUrl -Method Post -ContentType "application/json" -Body $payload | Out-Null
      $posted = $true
    } catch {
      if ((Get-Date) -gt $deadline) { throw "pull-the-plug: ingest never listened on $ingestUrl" }
      Start-Sleep -Milliseconds 150
    }
  }
  Write-Host "pull-the-plug: sent crash to $ingestUrl"

  # 2. Poll `sedena status` until a sweep item is in progress (checking_gate, after fix_1/verify_1/pr_1 finished).
  $deadline = (Get-Date).AddSeconds(60)
  $statusOut = ""
  while ($true) {
    if ($run1.HasExited) { throw "pull-the-plug: sedena run 1 exited ($($run1.ExitCode)) before sweep was in progress" }
    $statusOut = (& $node src/cli.ts status --runs-dir "$runs" | Out-String)
    if ($statusOut -match "sweep\s+checking_gate") { break }
    if ((Get-Date) -gt $deadline) { throw "pull-the-plug: sweep item never entered checking_gate. Status:`n$statusOut" }
    Start-Sleep -Milliseconds 200
  }
  Write-Host "pull-the-plug: status before kill:`n$($statusOut.TrimEnd())"

  # 3. Kill Sedena hard.
  Stop-Process -Id $run1.Id -Force
  $run1.WaitForExit()
  Write-Host "pull-the-plug: killed pid $($run1.Id) with Stop-Process -Force"

  # 4. Start Sedena again and wait until all items reach pr_opened.
  $run2 = Start-Process -FilePath $node -PassThru -NoNewWindow `
    -ArgumentList "src/cli.ts start --runs-dir `"$runs`"" `
    -RedirectStandardOutput (Join-Path $Dir "sedena2.out.log") -RedirectStandardError (Join-Path $Dir "sedena2.err.log")
  Write-Host "pull-the-plug: sedena run 2 started, pid $($run2.Id)"

  $deadline = (Get-Date).AddSeconds(60)
  while ($true) {
    if ($run2.HasExited) { throw "pull-the-plug: sedena run 2 exited early ($($run2.ExitCode)): $(Get-Content "$Dir\sedena2.err.log" -Raw -ErrorAction SilentlyContinue)" }
    $statusOut = (& $node src/cli.ts status --runs-dir "$runs" | Out-String)
    $sweepCount = ([regex]::Matches($statusOut, "sweep\s+pr_opened")).Count
    if ($statusOut -match "incident\s+pr_opened" -and $sweepCount -ge 2) { break }
    if ((Get-Date) -gt $deadline) { throw "pull-the-plug: items did not finish after restart. Status:`n$statusOut" }
    Start-Sleep -Milliseconds 200
  }
  Stop-IfRunning $run2
  Write-Host "pull-the-plug: status after resume:`n$($statusOut.TrimEnd())"

  # 5. Report from the ledger and run log.
  & $node scripts/pull-the-plug-report.ts --runs-dir "$runs" --world-dir "$Dir"
  exit $LASTEXITCODE
}
finally {
  Stop-IfRunning $run1
  Stop-IfRunning $run2
  Stop-IfRunning $world
}
