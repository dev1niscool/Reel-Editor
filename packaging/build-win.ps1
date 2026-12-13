# Requires Node 24, Python 3.12 and the MSYS2 UCRT64 packages in ffmpeg/README.md.
param(
  [string]$MsysRoot = "C:\msys64",
  [switch]$Sign
)
$ErrorActionPreference = "Stop"
$Repo = Split-Path $PSScriptRoot -Parent
$Msys = Join-Path $MsysRoot "msys2_shell.cmd"
if (-not (Test-Path -LiteralPath $Msys)) { throw "MSYS2 is missing at $Msys" }

# 0. signing preflight, before the slow steps. Only the NAMES of missing variables are printed, never a value.
if ($env:RS_WIN_SIGN -eq "1") { $Sign = $true }
if ($Sign) {
  $env:RS_WIN_SIGN = "1"
  $missing = @("RS_AZURE_ENDPOINT", "RS_AZURE_ACCOUNT", "RS_AZURE_PROFILE", "RS_AZURE_PUBLISHER", "AZURE_TENANT_ID", "AZURE_CLIENT_ID", "AZURE_CLIENT_SECRET" |
    Where-Object { -not [Environment]::GetEnvironmentVariable($_) })
  if ($missing.Count) { throw "-Sign needs these environment variables (packaging\README.md, 'Optional signing outside CI'): $($missing -join ', ')" }
  # electron-builder runs Invoke-TrustedSigning in pwsh.exe when that exists, else in Windows PowerShell; each has its own
  # module folder, so the module must be installed for THAT shell. after-pack.js makes the same choice.
  $signShell = "powershell.exe"
  if (Get-Command pwsh.exe -ErrorAction SilentlyContinue) { $signShell = "pwsh.exe" }
  $module = & $signShell -NoProfile -NonInteractive -Command "Get-Module -ListAvailable TrustedSigning | Where-Object { `$_.Version -ge [version]'0.5.0' } | Sort-Object Version | Select-Object -Last 1 | ForEach-Object { `$_.Version.ToString() }"
  if (-not $module) {
    throw "The TrustedSigning PowerShell module (0.5.0 or newer) is not installed for $signShell. Install it, then build again:`n  $signShell -NoProfile -Command `"Install-Module -Name TrustedSigning -Scope CurrentUser`""
  }
  # On first use the module downloads signtool.exe and the Azure signing client, and installs its `sign` tool with
  # `dotnet tool install`, which is a .NET SDK command: the runtime alone is not enough.
  $dotnet = Get-Command dotnet -ErrorAction SilentlyContinue
  $sdks = @()
  if ($dotnet) { $sdks = @(& $dotnet.Source --list-sdks) }
  if (-not $sdks.Count) { throw "No .NET SDK found (dotnet --list-sdks lists none). The TrustedSigning module needs one: winget install -e --id Microsoft.DotNet.SDK.8" }
  "signing with Azure Artifact Signing: TrustedSigning $module in $signShell, .NET SDK $(($sdks[-1] -split ' ')[0])"
}

Push-Location $Repo
try {
  npm.cmd ci --ignore-scripts --no-audit --no-fund
  if ($LASTEXITCODE -ne 0) { throw "npm ci failed" }
  python packaging/desktop.py prepare
  if ($LASTEXITCODE -ne 0) { throw "Desktop preparation failed" }
  & $Msys -ucrt64 -defterm -here -no-start -c "bash packaging/ffmpeg/build.sh packaging/cache/ffmpeg"
  if ($LASTEXITCODE -ne 0) { throw "FFmpeg build failed" }
  python packaging/desktop.py package
  if ($LASTEXITCODE -ne 0) { throw "Windows packaging failed" }
} finally {
  Pop-Location
}
