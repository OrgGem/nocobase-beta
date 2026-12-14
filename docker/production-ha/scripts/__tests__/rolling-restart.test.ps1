# Run with pwsh -NoProfile -File ./scripts/__tests__/rolling-restart.test.ps1
# Simulate only the external commands. Never contact a Docker daemon or a live backend.
$ErrorActionPreference = 'Stop'
$restartScript = Join-Path $PSScriptRoot '../rolling-restart.ps1'
$previousPassword = $env:HAPROXY_DATAPLANE_PASSWORD

function Invoke-RestMethod($Method, $Uri, $Headers, $ContentType, $Body, $TimeoutSec) {
  if ($Method -eq 'Put') {
    $state.Admin = ($Body | ConvertFrom-Json).admin_state
  }
  $target = @{ name = 'app1'; operational_state = 'up'; admin_state = $state.Admin }
  if ($Uri.EndsWith('/servers/app1')) { return $target }
  if ($Uri.EndsWith('/servers')) {
    $peer = if ($state.LosePeer -and $state.Admin -eq 'drain') { 'down' } else { 'up' }
    return @($target, @{ name = 'app2'; operational_state = $peer; admin_state = 'ready' })
  }
  throw "Unexpected request to $Uri"
}

function Invoke-WebRequest($Uri, [switch]$UseBasicParsing, $TimeoutSec) {
  $status = if ($state.Admin -eq 'drain') { 'DRAIN' } else { 'UP' }
  $rows = @(
    '# pxname,svname,scur,status,'
    "be_nocobase,app1,$($state.Sessions),$status,"
    'be_nocobase,app2,0,UP,'
  )
  return @{ Content = $rows -join [Environment]::NewLine }
}

function docker {
  if ($args[0] -ne 'compose' -or $args -notcontains 'up') { throw 'Unexpected Docker command' }
  $state.Recreates++
  $global:LASTEXITCODE = 0
}

try {
  $env:HAPROXY_DATAPLANE_PASSWORD = 'local-test'
  foreach ($case in @(
    @{ Name = 'busy'; Sessions = '1'; Error = 'Drain timed out' }
    @{ Name = 'unknown'; Sessions = ''; Error = 'Invalid HAProxy stats' }
    @{ Name = 'peer unavailable'; Sessions = '0'; LosePeer = $true; Error = 'no other peer' }
    @{ Name = 'idle'; Sessions = '0' }
  )) {
    $state = @{ Admin = 'ready'; Recreates = 0; Sessions = $case.Sessions; LosePeer = $case.LosePeer }
    $failure = $null
    try {
      & $restartScript -Nodes app1 -ComposeFile $PSCommandPath -MinDrainSeconds 0 -DrainTimeoutSeconds 1
    } catch {
      $failure = $_.Exception.Message
    }
    if ($case.Error) {
      if ($state.Recreates -ne 0 -or $failure -notmatch $case.Error) {
        throw "Expected refusal for $($case.Name), got $failure"
      }
    } elseif ($failure -or $state.Recreates -ne 1) {
      throw "Expected a single recreate for idle node, got $failure"
    }
    if ($state.Admin -ne 'ready') { throw "Unexpected state for $($case.Name)" }
    Write-Host "PASS $($case.Name)"
  }
} finally {
  $env:HAPROXY_DATAPLANE_PASSWORD = $previousPassword
}
