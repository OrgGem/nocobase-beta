# ==============================================================================
# Rolling Restart for NocoBase HA behind HAProxy 3.0 + Data Plane API v3
# ==============================================================================
# Flow per node (default: app2 -> app1):
#   1. Preflight: verify at least one other peer in be_nocobase is UP & READY.
#   2. Active Drain: switch target server to admin_state=drain via Data Plane API (0ms, zero-reload).
#   3. Wait In-Flight: wait until active sessions (scur) on target drop to 0 (bounded by DrainTimeoutSeconds).
#   4. Restart/Recreate: run docker compose up --force-recreate --wait (or restart) and wait for Docker healthy
#      (/api/clusterManagerHealth:readiness === 200 ready).
#   5. Un-Drain & Verify UP: switch admin_state=ready and wait for HAProxy operational_state=up (rise 3).
#   6. Stabilize: pause StabilizationSeconds so slowstart warms up the node before touching the next peer.
#
# Never runs `docker compose down -v`. Stops immediately on any failure so the remaining healthy node stays UP.
# ==============================================================================
param(
  [string[]]$Nodes = @('app2', 'app1'),
  [string]$ComposeFile = 'compose.ha.yml',
  [ValidateSet('recreate', 'restart')]
  [string]$Mode = 'recreate',
  [string]$Backend = 'be_nocobase',
  [string]$ProjectName = 'nocobase-portal',
  [string]$HaproxyContainer = "${ProjectName}-haproxy-1",
  [string]$DataPlaneUrl = 'http://127.0.0.1:15555',
  [string]$StatsUrl = 'http://127.0.0.1:18404/stats;csv',
  [string]$DataPlaneUser = 'dpadmin',
  [ValidateRange(1, 86400)]
  [int]$DrainTimeoutSeconds = 15,
  [ValidateRange(0, 86400)]
  [int]$MinDrainSeconds = 3,
  [int]$ReadyTimeoutSeconds = 180,
  [int]$StabilizationSeconds = 10,
  [switch]$AllowSingleNode
)

$ErrorActionPreference = 'Stop'

function Get-DataPlaneHeaders {
  $pass = $env:HAPROXY_DATAPLANE_PASSWORD
  if (-not $pass) {
    $pass = (docker exec $HaproxyContainer cat /etc/haproxy-dp/.dataplane-secret 2>$null)
    if ($LASTEXITCODE -ne 0 -or -not $pass) {
      throw "Failed to read Data Plane API secret from container '$HaproxyContainer'."
    }
    $pass = $pass.Trim()
  }
  $pair = "${DataPlaneUser}:${pass}"
  $encoded = [Convert]::ToBase64String([System.Text.Encoding]::ASCII.GetBytes($pair))
  return @{
    Authorization = "Basic $encoded"
    Accept        = 'application/json'
  }
}

function Get-RuntimeServers($Headers) {
  $uri = "$DataPlaneUrl/v3/services/haproxy/runtime/backends/$Backend/servers"
  $raw = Invoke-RestMethod -Method Get -Uri $uri -Headers $Headers -TimeoutSec 10
  # Unroll PowerShell 5.1's non-enumerated JSON array so pipelines iterate individual server objects.
  return @($raw | ForEach-Object { $_ })
}

function Get-RuntimeServer($Headers, [string]$ServerName) {
  $uri = "$DataPlaneUrl/v3/services/haproxy/runtime/backends/$Backend/servers/$ServerName"
  return Invoke-RestMethod -Method Get -Uri $uri -Headers $Headers -TimeoutSec 10
}

function Set-ServerAdminState($Headers, [string]$ServerName, [string]$AdminState) {
  $uri = "$DataPlaneUrl/v3/services/haproxy/runtime/backends/$Backend/servers/$ServerName"
  $body = (@{ admin_state = $AdminState } | ConvertTo-Json -Compress)
  return Invoke-RestMethod -Method Put -Uri $uri -Headers $Headers -ContentType 'application/json' -Body $body -TimeoutSec 10
}

function Get-ServerStats([string]$ServerName) {
  $resp = Invoke-WebRequest -Uri $StatsUrl -UseBasicParsing -TimeoutSec 5
  $lines = $resp.Content -split "`n"
  $columns = $lines[0].TrimStart('#', ' ').Trim().Split(',')
  $sessions = [array]::IndexOf($columns, 'scur')
  $status = [array]::IndexOf($columns, 'status')
  if ($sessions -lt 0 -or $status -lt 0) {
    throw "Missing scur or status column in HAProxy stats."
  }
  foreach ($line in $lines) {
    if ($line.StartsWith("$Backend,$ServerName,")) {
      $cols = $line.Split(',')
      if ($cols[$sessions] -notmatch '^[0-9]+$' -or -not $cols[$status]) {
        throw "Invalid HAProxy stats for '$Backend/$ServerName'."
      }
      return [pscustomobject]@{ Sessions = [int]$cols[$sessions]; Status = $cols[$status].Trim() }
    }
  }
  throw "No HAProxy stats for '$Backend/$ServerName'."
}

function Assert-HealthyPeer($Headers, [string]$ServerName) {
  $peers = @(Get-RuntimeServers -Headers $Headers | Where-Object {
    $_.name -ne $ServerName -and $_.operational_state -eq 'up' -and $_.admin_state -eq 'ready' -and (Get-ServerStats $_.name).Status -eq 'UP'
  })
  if ($peers.Count -eq 0 -and -not $AllowSingleNode) {
    throw "Refusing to restart '$ServerName': no other peer in '$Backend' is UP & READY."
  }
}

function Wait-ContainerHealthy([string]$ContainerName, [int]$TimeoutSec) {
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    $health = (docker inspect -f '{{.State.Health.Status}}' $ContainerName 2>$null)
    if ($LASTEXITCODE -eq 0 -and $health.Trim() -eq 'healthy') {
      return
    }
    Start-Sleep -Seconds 2
  }
  throw "Container '$ContainerName' did not become healthy within ${TimeoutSec}s."
}

function Wait-HaproxyServerUp($Headers, [string]$ServerName, [int]$TimeoutSec) {
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    $srv = Get-RuntimeServer -Headers $Headers -ServerName $ServerName
    $csvStatus = (Get-ServerStats $ServerName).Status
    if ($srv.operational_state -eq 'up' -and $srv.admin_state -eq 'ready' -and $csvStatus -eq 'UP') {
      return $srv
    }
    Start-Sleep -Seconds 2
  }
  throw "HAProxy server '$Backend/$ServerName' did not reach UP+READY within ${TimeoutSec}s."
}

if (-not (Test-Path $ComposeFile)) {
  throw "Compose file '$ComposeFile' not found in current directory '$(Get-Location)'."
}

if ($MinDrainSeconds -gt $DrainTimeoutSeconds) {
  throw "MinDrainSeconds must not exceed DrainTimeoutSeconds."
}

$headers = Get-DataPlaneHeaders

Write-Host "=== Rolling Restart ($Mode): $($Nodes -join ' -> ') ===" -ForegroundColor Cyan

for ($i = 0; $i -lt $Nodes.Count; $i++) {
  $node = $Nodes[$i]
  $containerName = "${ProjectName}-${node}-1"

  # 1. Preflight: ensure at least one OTHER peer is healthy & ready in HAProxy before draining target.
  Assert-HealthyPeer $headers $node
  $previous = Get-RuntimeServer $headers $node
  if ($previous.admin_state -notin @('ready', 'drain')) {
    throw "Refusing to change the admin state of '$Backend/$node' ($($previous.admin_state))."
  }
  Write-Host ("[{0}/{1}] Preflight OK for {2}" -f ($i + 1), $Nodes.Count, $node) -ForegroundColor Green

  # 2-3. Only proceed after a confirmed drain and a fresh peer check.
  try {
    Write-Host "  -> Draining $Backend/$node on HAProxy..." -ForegroundColor Yellow
    $null = Set-ServerAdminState $headers $node 'drain'
    $timer = [System.Diagnostics.Stopwatch]::StartNew()
    while ($true) {
      $stats = Get-ServerStats $node
      $elapsed = $timer.Elapsed.TotalSeconds
      if ($elapsed -ge $MinDrainSeconds -and $stats.Sessions -eq 0) {
        Assert-HealthyPeer $headers $node
        $current = Get-RuntimeServer $headers $node
        if ($current.admin_state -ne 'drain') {
          throw "Drain state changed for '$Backend/$node'."
        }
        $stats = Get-ServerStats $node
        if ($stats.Sessions -eq 0) { break }
      }
      if ($elapsed -ge $DrainTimeoutSeconds) {
        throw "Drain timed out for '$Backend/$node' (scur=$($stats.Sessions)). Container untouched."
      }
      Start-Sleep -Seconds 1
    }
    Write-Host ("  -> Drain settled for {0} after {1:N1}s (scur=0)" -f $node, $timer.Elapsed.TotalSeconds)
  } catch {
    # No container operation has started. Undo only the drain we initiated.
    if ($previous.admin_state -eq 'ready') {
      try {
        if ((Get-RuntimeServer $headers $node).admin_state -eq 'drain') {
          $null = Set-ServerAdminState $headers $node 'ready'
        }
      } catch {
        Write-Warning "Could not restore '$Backend/$node' to ready. Check its runtime state."
      }
    }
    throw
  }

  # 4. Restart or Recreate container and wait for Docker readiness healthcheck
  if ($Mode -eq 'recreate') {
    Write-Host "  -> Recreating $node via docker compose up --no-deps --force-recreate --wait..." -ForegroundColor Cyan
    docker compose -p $ProjectName -f $ComposeFile up -d --no-deps --force-recreate --wait --wait-timeout $ReadyTimeoutSeconds $node
    if ($LASTEXITCODE -ne 0) {
      throw "docker compose recreate failed for '$node'. Stopping rolling restart; remaining peers untouched."
    }
  } else {
    Write-Host "  -> Restarting $node via docker compose restart..." -ForegroundColor Cyan
    docker compose -p $ProjectName -f $ComposeFile restart $node
    if ($LASTEXITCODE -ne 0) {
      throw "docker compose restart failed for '$node'. Stopping rolling restart; remaining peers untouched."
    }
    Wait-ContainerHealthy -ContainerName $containerName -TimeoutSec $ReadyTimeoutSeconds
  }
  Write-Host "  -> Container $containerName is Docker healthy (readiness=ready)." -ForegroundColor Green

  # 5. Un-drain on HAProxy and wait for operational_state=up (rise 3)
  Write-Host "  -> Re-enabling $Backend/$node (admin_state=ready) and waiting for HAProxy UP (rise 3)..." -ForegroundColor Cyan
  $null = Set-ServerAdminState -Headers $headers -ServerName $node -AdminState 'ready'
  $null = Wait-HaproxyServerUp -Headers $headers -ServerName $node -TimeoutSec 60
  Write-Host "  -> HAProxy $Backend/$node is UP and serving (slowstart ramping)." -ForegroundColor Green

  # 6. Stabilization pause before moving to next node
  if ($i -lt ($Nodes.Count - 1) -and $StabilizationSeconds -gt 0) {
    Write-Host "  -> Waiting ${StabilizationSeconds}s stabilization before next node..." -ForegroundColor DarkGray
    Start-Sleep -Seconds $StabilizationSeconds
  }
}

Write-Host "=== Rolling restart completed. All requested nodes are UP and READY. ===" -ForegroundColor Green
