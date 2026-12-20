# Spike A kill test: start the 5-step Omega workflow, kill it hard during step 3, restart it,
# and print which steps resumed and which were skipped. Exits 1 unless the spike passes.
#
#   powershell -File scripts/kill-test.ps1 [-StepMs 5000] [-RunsDir runs]
param(
  [int]$StepMs = 5000,
  [string]$RunsDir = "runs"
)
$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)

$runs = [System.IO.Path]::GetFullPath((Join-Path (Get-Location) $RunsDir))
New-Item -ItemType Directory -Force -Path $runs | Out-Null
foreach ($name in "spike.log", "spike-progress.log", "omega-workflow-runs.json", "run1.out.log", "run1.err.log", "run2.out.log", "run2.err.log") {
  Remove-Item -Force -ErrorAction SilentlyContinue (Join-Path $runs $name)
}
Write-Host "kill-test: cleared spike files in $runs"

# The real node binary, so the kill hits the workflow process and not a version-manager shim.
$node = (& node -p "process.execPath").Trim()
$progress = Join-Path $runs "spike-progress.log"

$run1 = Start-Process -FilePath $node -PassThru -NoNewWindow `
  -ArgumentList "src/spike/run.ts --runs-dir `"$runs`" --step-ms $StepMs" `
  -RedirectStandardOutput (Join-Path $runs "run1.out.log") -RedirectStandardError (Join-Path $runs "run1.err.log")
Write-Host "kill-test: run 1 started, pid $($run1.Id)"

$deadline = (Get-Date).AddSeconds(30 + 5 * $StepMs / 1000)
while (-not ((Test-Path $progress) -and (Select-String -Path $progress -Pattern "^step 3 started" -Quiet))) {
  if ($run1.HasExited) { throw "kill-test: run 1 exited (code $($run1.ExitCode)) before step 3 started; see $runs\run1.err.log" }
  if ((Get-Date) -gt $deadline) { Stop-Process -Id $run1.Id -Force; throw "kill-test: step 3 never started" }
  Start-Sleep -Milliseconds 100
}
Start-Sleep -Milliseconds ([int]($StepMs / 2))
Stop-Process -Id $run1.Id -Force
$run1.WaitForExit()
Write-Host "kill-test: killed pid $($run1.Id) with Stop-Process -Force halfway through step 3"

Write-Host "kill-test: run 2 - restarting the same workflow"
$run2 = Start-Process -FilePath $node -PassThru -NoNewWindow -Wait `
  -ArgumentList "src/spike/run.ts --runs-dir `"$runs`" --step-ms $StepMs" `
  -RedirectStandardOutput (Join-Path $runs "run2.out.log") -RedirectStandardError (Join-Path $runs "run2.err.log")
Get-Content (Join-Path $runs "run2.out.log") | Write-Host
if ($run2.ExitCode -ne 0) { throw "kill-test: run 2 failed (exit $($run2.ExitCode)); see $runs\run2.err.log" }

& $node scripts/kill-test-report.ts --runs-dir $runs --killed-pid $run1.Id
exit $LASTEXITCODE
