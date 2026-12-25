# Install (or update) the Windows Scheduled Tasks for the Betting Tracker
# models that still have to run on this PC. Each task runs
# scripts\run-job.cmd <npm-script> [args] through `conhost.exe --headless`
# (no window), which logs to .claude\logs\<area>.log, returns the script's real
# exit code, writes a "lokal:<script>" row to SyncLog (the pages' "Uppdaterad"
# indicator) and sends an ntfy alert on failure (NTFY_TOPIC), at most one per
# job and day.
#
#   BettingTracker-Cs2Update   daily 10:00 - HLTV ingest (Scrapling, hidden), demos, Unibet lines, facit, roles
#   BettingTracker-Dataset     daily 11:00 - odds archive: new matches, price history, facit, CSV files, prices on own bets
#   BettingTracker-Backup      daily 12:00 - encrypted journal backup, keeps 30 daily + 12 monthly files (needs BACKUP_KEY)
#   BettingTracker-CatchUp     3 min after the PC wakes - starts the jobs above if their time passed during sleep
#
# Everything else runs in GitHub Actions since 2026-12-04, without this PC
# (.github/workflows/moln-*.yml, "moln:<script>" rows in SyncLog, switched on
# per job by the repo variable MOLN_JOBB):
#
#   cs2:fixtures + cs2:lines   every 2 h      (was BettingTracker-Cs2Lines, -Cs2MajorMorning)
#   shots:ingest:espn          daily 09:07    (was BettingTracker-Shots, Sofascore)
#   nba:update / nba:closing   13:07 / 23:37  (was BettingTracker-NbaUpdate / -NbaClosing)
#   nba:lineups / nba:smarkets 00:07-04:07 / hourly 12:05-03:05
#   nba:live-watch             12-06, self-chaining passes (was BettingTracker-NbaLive)
#
# HLTV stays here: its map stats pages block every cloud IP (tested 2026-12-04).
# This script removes the tasks that moved to the cloud if they still exist,
# so a re-install never runs a job twice.
#
#   npm run install:tasks
#
# The tasks run scripts from the main checkout: run this from there, or pass
# -RepoRoot "<main checkout>" when running it from a worktree.
#
# Catching up after sleep: the PC often sleeps through the morning. Windows'
# own "run as soon as possible after a missed start" (StartWhenAvailable) did
# not fire after resume on 2026-11-21 or -24, so BettingTracker-CatchUp does it
# on the wake event instead. Catch-up runs are logged to .claude\logs\catchup.log.
#
# Temporary tasks registered by hand (e.g. BettingTracker-Cs2MajorEvening during
# a major) are not touched.
#
# Remove everything with:
#   Get-ScheduledTask BettingTracker-* | Unregister-ScheduledTask -Confirm:$false
#
# Retiring HLTV (cs2:results reads finished matches from Liquipedia + bo3.gg in
# GitHub Actions since PR "CS2-resultat i molnet"): once moln:cs2:results has run
# cleanly for a few days, remove the HLTV tasks with
#   npm run install:tasks -- -RetireHltv
# The backup and the odds archive stay. -KeepMoved leaves the old, disabled cloud tasks alone.

param(
  [string]$Cs2At = "10:00",
  [string]$DatasetAt = "11:00",
  [string]$BackupAt = "12:00",
  [string]$RepoRoot = "",
  [switch]$RetireHltv,
  [switch]$KeepMoved
)

$ErrorActionPreference = "Stop"

$RepoRoot = if ($RepoRoot) { (Resolve-Path $RepoRoot).Path } else { (Resolve-Path (Join-Path $PSScriptRoot "..")).Path }
$Runner = Join-Path $RepoRoot "scripts\run-job.cmd"
if (-not (Test-Path $Runner)) {
  throw "Missing runner script: $Runner"
}
New-Item -ItemType Directory -Force -Path (Join-Path $RepoRoot ".claude\logs") | Out-Null

$Principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType Interactive -RunLevel Limited

# Moved to GitHub Actions on 2026-12-04. BettingTracker-NbaResume belonged to
# the NBA tasks (re-enabled them after the Neon quota pause).
$MovedToCloud = @(
  "BettingTracker-Shots",
  "BettingTracker-Cs2Lines",
  "BettingTracker-Cs2MajorMorning",
  "BettingTracker-NbaUpdate",
  "BettingTracker-NbaClosing",
  "BettingTracker-NbaLineups",
  "BettingTracker-NbaSmarkets",
  "BettingTracker-NbaLive",
  "BettingTracker-NbaResume"
)
foreach ($n in $MovedToCloud) {
  if ($KeepMoved) { break }
  if (Get-ScheduledTask -TaskName $n -ErrorAction SilentlyContinue) {
    Unregister-ScheduledTask -TaskName $n -Confirm:$false
    Write-Host "Removed '$n' - it runs in GitHub Actions now."
  }
}

if ($RetireHltv) {
  foreach ($n in @("BettingTracker-Cs2Update", "BettingTracker-Cs2MajorEvening")) {
    if (Get-ScheduledTask -TaskName $n -ErrorAction SilentlyContinue) {
      Unregister-ScheduledTask -TaskName $n -Confirm:$false
      Write-Host "Removed '$n' - finished CS2 matches come from cs2:results in GitHub Actions now."
    }
  }
  Write-Host "No HLTV jobs left on this PC."
}

$Tasks = @(
  @{
    Name = "BettingTracker-Cs2Update"
    Job = "cs2:update --scrapling --headless"
    At = $Cs2At
    StartWhenAvailable = $true
    CatchUp = $true
    ExecutionHours = 3
    Description = "Betting Tracker: HLTV ingest (Scrapling, hidden window), demos, Unibet lines, facit and roles."
  },
  @{
    Name = "BettingTracker-Dataset"
    Job = "dataset:daily"
    At = $DatasetAt
    StartWhenAvailable = $true
    CatchUp = $true
    ExecutionHours = 3
    Description = "Betting Tracker: odds archive in .cache\odds - new matches, price history, facit, CSV files and prices on own bets."
  },
  @{
    Name = "BettingTracker-Backup"
    Job = "backup:daily"
    At = $BackupAt
    StartWhenAvailable = $true
    CatchUp = $true
    ExecutionHours = 1
    Description = "Betting Tracker: encrypted journal backup to BACKUP_DIR, keeps 30 daily and 12 monthly files."
  }
)
if ($RetireHltv) { $Tasks = @($Tasks | Where-Object { $_.Name -ne "BettingTracker-Cs2Update" }) }

foreach ($t in $Tasks) {
  # run-job.cmd stops the job (with every child process) 10 min before the Task
  # Scheduler limit: the scheduler's own limit only kills cmd.exe, and node kept
  # running for 11 h. The scheduler limit stays as a backstop.
  $MaxMinutes = $t.ExecutionHours * 60 - 10
  # conhost --headless: no console window at all (a window per run kept stealing
  # focus and getting tiled by the window manager). It does not pass the exit
  # code on, so Task Scheduler always shows 0 - failures show in SyncLog, the
  # ntfy alert and the pages' "Uppdaterad" indicator instead.
  $Action = New-ScheduledTaskAction -Execute "conhost.exe" -Argument "--headless `"$Runner`" --max-minutes $MaxMinutes $($t.Job)" -WorkingDirectory $RepoRoot
  $Trigger = New-ScheduledTaskTrigger -Daily -At ([datetime]::Today.Add([timespan]$t.At))
  $Limit = New-TimeSpan -Hours $t.ExecutionHours
  $Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
    -MultipleInstances IgnoreNew -ExecutionTimeLimit $Limit
  Register-ScheduledTask `
    -TaskName $t.Name `
    -Action $Action `
    -Trigger $Trigger `
    -Settings $Settings `
    -Principal $Principal `
    -Description $t.Description `
    -Force | Out-Null
  Write-Host "Installed '$($t.Name)': $($t.Job), daily at $($t.At), stopped after $MaxMinutes min."
}

# BettingTracker-CatchUp: 3 min after a wake from sleep (time for the network to
# come back - shots:ingest failed on "database server not reachable" 7 s after a
# wake), start each CatchUp task whose start time today has passed since it last
# ran. A wake before the start time does nothing; the normal trigger runs it.
$CatchUpJobs = ($Tasks | Where-Object { $_.CatchUp } | ForEach-Object { "@{n='$($_.Name)';s='$($_.At)'}" }) -join ","
$CatchUpLog = Join-Path $RepoRoot ".claude\logs\catchup.log"
# No double quotes inside: the command goes on the command line in "...".
$CatchUpCmd = (@'
$now = Get-Date; foreach ($j in @(__JOBS__)) { $t = Get-ScheduledTask -TaskName $j.n -ErrorAction SilentlyContinue; if (-not $t -or $t.State -ne 'Ready') { continue }; $due = $j.s.Split(',') | ForEach-Object { [datetime]::Today.Add([timespan]$_) } | Where-Object { $_ -le $now } | Sort-Object | Select-Object -Last 1; if ($due -and ($t | Get-ScheduledTaskInfo).LastRunTime -lt $due) { Start-ScheduledTask -TaskName $j.n; Add-Content -LiteralPath '__LOG__' -Value ('[{0:yyyy-MM-dd HH:mm:ss}] wake: started {1} (missed {2:HH:mm})' -f $now, $j.n, $due) } }
'@).Trim().Replace("__JOBS__", $CatchUpJobs).Replace("__LOG__", $CatchUpLog)
$Action = New-ScheduledTaskAction -Execute "conhost.exe" `
  -Argument "--headless powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command `"$CatchUpCmd`"" `
  -WorkingDirectory $RepoRoot
$WakeTrigger = Get-CimClass -ClassName MSFT_TaskEventTrigger -Namespace Root/Microsoft/Windows/TaskScheduler | New-CimInstance -ClientOnly
$WakeTrigger.Enabled = $true
$WakeTrigger.Delay = "PT3M"
# Event 1 from Power-Troubleshooter: "The system has returned from a low power state."
$WakeTrigger.Subscription = "<QueryList><Query Id=`"0`" Path=`"System`"><Select Path=`"System`">*[System[Provider[@Name='Microsoft-Windows-Power-Troubleshooter'] and EventID=1]]</Select></Query></QueryList>"
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries `
  -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 5)
Register-ScheduledTask -TaskName "BettingTracker-CatchUp" -Action $Action -Trigger $WakeTrigger -Settings $Settings `
  -Principal $Principal -Description "Betting Tracker: after a wake from sleep, starts the daily jobs whose start time passed while the PC slept." -Force | Out-Null
Write-Host "Installed 'BettingTracker-CatchUp': 3 min after wake, catches up $(($Tasks | Where-Object { $_.CatchUp }).Name -join ', ')."

Write-Host ""
Write-Host "Runs while you are logged in. Logs: $(Join-Path $RepoRoot '.claude\logs')"
Write-Host "Verify:  Get-ScheduledTask BettingTracker-* | Select TaskName,State"
Write-Host "Run now: Start-ScheduledTask -TaskName BettingTracker-Cs2Update"
