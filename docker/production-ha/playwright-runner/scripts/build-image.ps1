param(
  [string]$Repository = "nocobase-playwright-runner",
  [string]$Tag = "0.1.0",
  [switch]$AlsoTagLatest = $true,
  [switch]$Verify = $true,
  [string]$PushRegistry = ""
)

$ErrorActionPreference = "Stop"
$ProjectRoot = Split-Path -Parent $PSScriptRoot

Push-Location $ProjectRoot
try {
  $GitSha = "local"
  $GitBranch = "main"
  try {
    $rawSha = (git rev-parse HEAD 2>$null)
    if ($LASTEXITCODE -eq 0 -and $rawSha) { $GitSha = $rawSha.Trim() }
    $rawBranch = (git rev-parse --abbrev-ref HEAD 2>$null)
    if ($LASTEXITCODE -eq 0 -and $rawBranch) { $GitBranch = $rawBranch.Trim() }
  } catch {
    # Fallback to 'local' when built outside a git checkout
  }

  $BuildTimestamp = (Get-Date).ToUniversalTime().ToString("yyyy-MM-ddTHH:mm:ssZ")
  $PrimaryImage = "${Repository}:${Tag}"
  $BuildArgs = @(
    "build",
    "--build-arg", "IMAGE_VERSION=$Tag",
    "--build-arg", "GIT_COMMIT_SHA=$GitSha",
    "--build-arg", "GIT_BRANCH=$GitBranch",
    "--build-arg", "BUILD_TIMESTAMP=$BuildTimestamp",
    "-t", $PrimaryImage
  )

  if ($AlsoTagLatest -and $Tag -ne "latest") {
    $BuildArgs += @("-t", "${Repository}:latest")
  }
  if ($GitSha -ne "local" -and $GitSha.Length -ge 7) {
    $ShortSha = $GitSha.Substring(0, 7)
    if ($Tag -ne $ShortSha) {
      $BuildArgs += @("-t", "${Repository}:${ShortSha}")
    }
  }
  $BuildArgs += "."

  Write-Host "[playwright-runner] Building pre-baked runner image $PrimaryImage (sha=$GitSha)..." -ForegroundColor Cyan
  & docker @BuildArgs
  if ($LASTEXITCODE -ne 0) {
    throw "docker build failed with exit code $LASTEXITCODE"
  }

  if ($Verify) {
    Write-Host "[playwright-runner] Running self-check inside $PrimaryImage..." -ForegroundColor Cyan
    & docker run --rm --security-opt no-new-privileges:true $PrimaryImage nb-playwright-selfcheck
    if ($LASTEXITCODE -ne 0) {
      throw "Container self-check failed with exit code $LASTEXITCODE"
    }
  }

  if ($PushRegistry.Trim().Length -gt 0) {
    $Prefix = $PushRegistry.TrimEnd('/')
    $RemoteTag = "${Prefix}/${Repository}:${Tag}"
    & docker tag $PrimaryImage $RemoteTag
    if ($LASTEXITCODE -ne 0) { throw "docker tag failed" }
    & docker push $RemoteTag
    if ($LASTEXITCODE -ne 0) { throw "docker push failed" }
    if ($AlsoTagLatest -and $Tag -ne "latest") {
      $RemoteLatest = "${Prefix}/${Repository}:latest"
      & docker tag $PrimaryImage $RemoteLatest
      & docker push $RemoteLatest
    }
    Write-Host "[playwright-runner] Pushed $RemoteTag" -ForegroundColor Green
  }

  Write-Host "[playwright-runner] Successfully built and verified $PrimaryImage" -ForegroundColor Green
} finally {
  Pop-Location
}
