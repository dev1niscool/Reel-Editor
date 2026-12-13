# Dedicated Windows CI runner only. A real NSIS install updates per-user registry entries.
param([Parameter(Mandatory)][string]$Installer)
$ErrorActionPreference = "Stop"
if ($env:GITHUB_ACTIONS -ne "true") { throw "Use a disposable GitHub runner for this test." }
$dir = Join-Path $env:TEMP ("Reel install " + [Guid]::NewGuid().ToString("N"))
$installerPath = (Resolve-Path -LiteralPath $Installer).Path
$uninstaller = Join-Path $dir "Uninstall Reel Editor.exe"
try {
  # NSIS expects /D last, without embedded quotes even if the directory has spaces.
  $process = Start-Process -FilePath $installerPath -ArgumentList @("/S", "/D=$dir") -Wait -PassThru
  if ($process.ExitCode -ne 0) { throw "Installer failed with code $($process.ExitCode)" }
  $exe = Join-Path $dir "Reel Editor.exe"
  if (-not (Test-Path -LiteralPath $exe)) { throw "No installed app at $exe" }
  node (Join-Path $PSScriptRoot "smoke.cjs") $exe
  if ($LASTEXITCODE -ne 0) { throw "Installed app check failed" }
  if (-not (Test-Path -LiteralPath $uninstaller)) { throw "No uninstaller at $uninstaller" }
} finally {
  if (Test-Path -LiteralPath $uninstaller) {
    $result = Start-Process -FilePath $uninstaller -ArgumentList "/S" -Wait -PassThru
    if ($result.ExitCode -ne 0) { throw "Uninstaller failed with code $($result.ExitCode)" }
  }
}
