param(
  [ValidateSet('Status','Prepare','Preview','Owner','Activate','Start','Stop','Invite','Disable')]
  [string]$Action = 'Status',
  [Parameter(Mandatory=$true)][string]$Config,
  [string]$Revision,
  [switch]$ApproveExposure
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$configPath = (Resolve-Path -LiteralPath $Config).Path
$repository = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$configuration = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
if ([IO.Path]::GetFullPath($configuration.repository) -ine $repository) {
  throw 'Use the launcher from the checkout named in the beta configuration.'
}

[string[]]$pilotArguments = switch ($Action) {
  Status         { 'status' }
  Prepare        {
    if (-not $Revision) { $Revision = & git -C $repository rev-parse HEAD; if ($LASTEXITCODE -ne 0) { throw 'Cannot resolve release revision.' } }
    if ($Revision -cnotmatch '^[0-9a-f]{40}$') { throw 'Use a full release SHA.' }
    'prepare-new'; '--password-only'; '--sha'; $Revision
  }
  Preview        { 'preview-new' }
  Owner          { 'accounts-new'; '--account'; 'owner' }
  Activate       { 'activate-new'; '--password-only' }
  Start          { 'start' }
  Stop           { 'stop-sharing' }
  Invite         { 'account'; '--account'; 'invite' }
  Disable        { 'account'; '--account'; 'disable' }
}
if ($Action -in 'Activate','Start','Stop','Invite','Disable') {
  if ($Action -in 'Activate','Start' -and -not $ApproveExposure) {
    throw 'Opening the HTTPS endpoint requires -ApproveExposure.'
  }
  $pilotArguments += @('--approve', [string]$configuration.installationId)
}

Push-Location -LiteralPath $repository
try {
  & npm.cmd run beta -- @pilotArguments --config $configPath
  if ($LASTEXITCODE -ne 0) { throw "Beta operation failed: $Action." }
} finally { Pop-Location }
