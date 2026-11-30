<#
  Builds the Windows agent and prepares it for the dashboard's "Rollout Update" button.

  1. Publishes a self-contained single-file ElloraMdmAgent.exe into dist/
  2. Splits it into 18 MB chunks (Cloudflare serves files up to 25 MB) plus manifest.json
     with the total size and SHA-256 into web/public/agent-update/

  After this: rebuild and deploy the web app (npm --prefix web run build, then wrangler deploy in web/),
  and confirm the hosted hash matches before pressing Rollout Update. See docs/RUNBOOK.md.
#>
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$dist = Join-Path $root 'dist'
$out  = Join-Path $root 'web\public\agent-update'
$chunkSize = 18MB

dotnet publish (Join-Path $root 'desktop-agent') -c Release -o $dist --nologo
if ($LASTEXITCODE -ne 0) { throw 'dotnet publish failed' }

$exe = Join-Path $dist 'ElloraMdmAgent.exe'
$bytes = [IO.File]::ReadAllBytes($exe)
$hash = (Get-FileHash $exe -Algorithm SHA256).Hash

if (Test-Path $out) { Remove-Item "$out\*" -Force } else { New-Item -ItemType Directory -Force $out | Out-Null }
$count = [math]::Ceiling($bytes.Length / $chunkSize)
for ($i = 0; $i -lt $count; $i++) {
  $start = $i * $chunkSize
  $len = [math]::Min($chunkSize, $bytes.Length - $start)
  $part = New-Object byte[] $len
  [Array]::Copy($bytes, $start, $part, 0, $len)
  [IO.File]::WriteAllBytes((Join-Path $out "chunk-$i.bin"), $part)
}
$manifest = [ordered]@{ chunk_count = $count; total_size = $bytes.Length; sha256 = $hash } | ConvertTo-Json
[IO.File]::WriteAllText((Join-Path $out 'manifest.json'), $manifest, (New-Object Text.UTF8Encoding($false)))

Write-Host "Agent: $exe"
Write-Host "Chunks: $count   Size: $($bytes.Length)   SHA-256: $hash"