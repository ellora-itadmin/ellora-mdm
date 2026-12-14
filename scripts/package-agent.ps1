<#
  Builds the Windows agent and prepares it for the dashboard's "Roll out update" button.

  1. Publishes a self-contained single-file ElloraMdmAgent.exe into dist/
  2. Splits it into 18 MB chunks (Cloudflare serves files up to 25 MB) plus manifest.json with the
     version, total size and SHA-256 into web/public/agent-update/
  3. Signs manifest.json with the update-signing key (kept outside the repository) into manifest.sig.
     Agents from 2026.12.14.1 refuse updates without a valid signature.

  After this: rebuild and deploy the web app (npm --prefix web run build, then wrangler deploy in web/),
  then roll out from the dashboard (pilot devices first). See docs/RUNBOOK.md.
#>
param([string]$SigningKey = $env:ELLORA_UPDATE_SIGNING_KEY)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$dist = Join-Path $root 'dist'
$out  = Join-Path $root 'web\public\agent-update'
$chunkSize = 18MB

# The version comes from the source, so the manifest can never disagree with the build.
$core = Get-Content (Join-Path $root 'desktop-agent\AgentCore.cs') -Raw
if ($core -notmatch 'AgentVersion\s*=\s*"([0-9.]+)"') { throw 'AgentVersion not found in AgentCore.cs' }
$version = $Matches[1]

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
$manifest = [ordered]@{ version = $version; chunk_count = $count; total_size = $bytes.Length; sha256 = $hash } | ConvertTo-Json -Compress
$manifestPath = Join-Path $out 'manifest.json'
[IO.File]::WriteAllText($manifestPath, $manifest, (New-Object Text.UTF8Encoding($false)))

$signArgs = @((Join-Path $PSScriptRoot 'sign-manifest.mjs'), $manifestPath)
if ($SigningKey) { $signArgs += $SigningKey }
node @signArgs
if ($LASTEXITCODE -ne 0) { throw 'Signing the manifest failed: is the update-signing key available?' }

Write-Host "Agent $version : $exe"
Write-Host "Chunks: $count   Size: $($bytes.Length)   SHA-256: $hash"
