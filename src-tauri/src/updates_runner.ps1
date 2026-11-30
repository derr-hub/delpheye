# DelphEye's update runner: installs a queue of winget upgrades in one session, so a person allows
# administrator rights once for the whole queue (or never, when the "DelphEye\Updates" task runs it).
#
# The queue is a text file: "RUN <token>" on the first line, then "<package id> <source>" per line.
# Only well-formed ids are passed on, and only to "winget upgrade": this can update programs that are
# already installed, nothing else. Progress goes to the log as START / END <exit code> / DONE lines.
param(
  [Parameter(Mandatory = $true)][string]$Queue,
  [Parameter(Mandatory = $true)][string]$Log
)
$ErrorActionPreference = 'Continue'
$utf8 = New-Object System.Text.UTF8Encoding($false)
function Write-Step([string]$text) { [System.IO.File]::AppendAllText($Log, "$text`r`n", $utf8) }

$lines = [System.IO.File]::ReadAllLines($Queue, $utf8)
$run = if ($lines.Count) { $lines[0].Trim([char]0xFEFF).Trim() } else { '' }
if ($run -notmatch '^RUN [0-9a-f]{16,64}$') { exit 2 }
[System.IO.File]::WriteAllText($Log, "$run`r`n", $utf8)

$winget = (Get-Command winget.exe -ErrorAction SilentlyContinue).Source
if (-not $winget) { $winget = Join-Path $env:LOCALAPPDATA 'Microsoft\WindowsApps\winget.exe' }
try {
  foreach ($line in ($lines | Select-Object -Skip 1)) {
    if (Test-Path -LiteralPath "$Queue.cancel") { break }
    $parts = $line.Trim() -split '\s+'
    $id = $parts[0]
    if ($id -notmatch '^[A-Za-z0-9][A-Za-z0-9.+_-]{0,127}$') { continue }
    $source = @()
    if ($parts.Count -gt 1 -and $parts[1] -match '^[a-z]{1,20}$') { $source = @('--source', $parts[1]) }
    Write-Step "START $id"
    # An installer that waits on a window of its own must not hold the whole queue: it gets a time limit
    # (a long one for the big ones), then it and its installer are ended and the queue goes on.
    $minutes = if ($id -match 'VisualStudio|PostgreSQL|VirtualBox|AndroidStudio|Unity|Unreal|Docker|Office') { 180 } else { 40 }
    $argv = @('upgrade', '--id', $id, '--exact', '--silent', '--include-unknown') + $source + @('--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity')
    $p = Start-Process -FilePath $winget -ArgumentList $argv -WindowStyle Hidden -PassThru
    $null = $p.Handle
    if ($p.WaitForExit($minutes * 60 * 1000)) {
      Write-Step "END $id $($p.ExitCode)"
    } else {
      & taskkill.exe /PID $p.Id /T /F | Out-Null
      Write-Step "END $id -2"
    }
  }
}
finally {
  Write-Step 'DONE'
}
