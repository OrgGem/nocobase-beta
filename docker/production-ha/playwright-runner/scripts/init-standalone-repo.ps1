param(
  [Parameter(Mandatory = $true)]
  [string]$TargetDirectory,
  [string]$RemoteUrl = "",
  [string]$Branch = "main"
)

$ErrorActionPreference = "Stop"
$SourceDir = Split-Path -Parent $PSScriptRoot
$ResolvedTarget = [System.IO.Path]::GetFullPath($TargetDirectory)

if (Test-Path $ResolvedTarget) {
  throw "Target directory '$ResolvedTarget' already exists. Choose a new directory path."
}

New-Item -ItemType Directory -Force -Path $ResolvedTarget | Out-Null

$ExcludeNames = @("node_modules", "dist", "test-results", "playwright-report", "blob-report", ".git")
Get-ChildItem -LiteralPath $SourceDir -Force | Where-Object { $ExcludeNames -notcontains $_.Name } | ForEach-Object {
  Copy-Item -LiteralPath $_.FullName -Destination $ResolvedTarget -Recurse -Force
}

Push-Location $ResolvedTarget
try {
  & git init -b $Branch
  if ($LASTEXITCODE -ne 0) { throw "git init failed" }
  & git add -A
  if ($LASTEXITCODE -ne 0) { throw "git add failed" }
  & git commit -m "chore: initialize standalone nocobase-playwright-runner repository"
  if ($LASTEXITCODE -ne 0) { throw "git commit failed" }

  if ($RemoteUrl.Trim().Length -gt 0) {
    & git remote add origin $RemoteUrl.Trim()
    Write-Host "Configured remote 'origin' -> $($RemoteUrl.Trim()). Push with: git push -u origin $Branch" -ForegroundColor Cyan
  }

  Write-Host "Standalone repository initialized at: $ResolvedTarget" -ForegroundColor Green
} finally {
  Pop-Location
}
