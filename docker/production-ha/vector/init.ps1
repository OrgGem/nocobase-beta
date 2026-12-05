$ErrorActionPreference = 'Stop'
$vectorRoot = $PSScriptRoot
$envPath = Join-Path $vectorRoot '.env'
if (-not (Test-Path -LiteralPath $envPath)) {
  $content = Get-Content -LiteralPath (Join-Path $vectorRoot '.env.example') -Raw
  $content = [regex]::Replace($content, 'generate-a-different-random-token', { [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant() })
  $content = $content.Replace('generate-a-connection-encryption-key', [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant())
  [IO.File]::WriteAllText($envPath, $content)
}
$settings = @{}
Get-Content -LiteralPath $envPath | ForEach-Object {
  if ($_ -match '^([A-Z_]+)=(.*)$') { $settings[$matches[1]] = $matches[2] }
}
foreach ($requiredKey in @('VECTOR_INGEST_TOKEN', 'VECTOR_MANAGER_ENCRYPTION_KEY')) {
  if (-not $settings.ContainsKey($requiredKey) -or [string]::IsNullOrWhiteSpace($settings[$requiredKey])) {
    $settings[$requiredKey] = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()
    Add-Content -LiteralPath $envPath -Value "`n$requiredKey=$($settings[$requiredKey])"
  }
  if ($settings[$requiredKey] -notmatch '^[a-fA-F0-9]{64}$') {
    throw "Set $requiredKey to a random 64-character hexadecimal value in .env"
  }
}
if (-not $settings.ContainsKey('VECTOR_API_URL')) {
  Add-Content -LiteralPath $envPath -Value "`nVECTOR_API_URL=http://vector:8686/health"
}
if (-not $settings.ContainsKey('VECTOR_METRICS_URL')) {
  Add-Content -LiteralPath $envPath -Value "`nVECTOR_METRICS_URL=http://vector:9598/metrics"
}
if (-not $settings.ContainsKey('VECTOR_ALLOWED_ORIGINS')) {
  Add-Content -LiteralPath $envPath -Value "`nVECTOR_ALLOWED_ORIGINS=http://vector:8686,http://vector:9598"
}
$secretDirectory = Join-Path $vectorRoot '.secrets'
New-Item -ItemType Directory -Path $secretDirectory -Force | Out-Null
[IO.File]::WriteAllText((Join-Path $secretDirectory 'ingest-token'), $settings.VECTOR_INGEST_TOKEN)
Write-Output 'Local direct-Vector environment and secret file are ready. Secret values were not printed.'
