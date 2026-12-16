[CmdletBinding()]
param(
  [switch]$ConfirmProtection,
  [switch]$ConfirmUpload,
  [switch]$SnapshotOnly
)

$ErrorActionPreference = 'Stop'

if (-not $ConfirmProtection -or -not $ConfirmUpload) {
  throw 'No variables were uploaded. Re-run with -ConfirmProtection -ConfirmUpload only after production access protection has been verified.'
}

$projectRoot = Split-Path -Parent $PSScriptRoot
$envPath = Join-Path $projectRoot '.env.local'
$snapshotPath = Join-Path $projectRoot 'data\imports\semrush\SEMRUSH_SNAPSHOT_JSON_GZIP_B64.txt'

if (-not (Test-Path -LiteralPath $envPath)) { throw '.env.local was not found.' }
if (-not (Test-Path -LiteralPath $snapshotPath)) { throw 'The validated Semrush snapshot bundle was not found.' }

$local = @{}
foreach ($line in Get-Content -LiteralPath $envPath) {
  if ($line -match '^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$') {
    $value = $Matches[2]
    if ($value.Length -ge 2 -and (($value.StartsWith('"') -and $value.EndsWith('"')) -or ($value.StartsWith("'") -and $value.EndsWith("'")))) {
      $value = $value.Substring(1, $value.Length - 2)
    }
    $local[$Matches[1]] = $value
  }
}

$allNames = @(
  'DEMO_SHARED_PASSWORD',
  'AUTH_SESSION_SECRET',
  'AUTH_SESSION_TTL_SECONDS',
  'GSC_SITE_URL',
  'GOOGLE_SERVICE_ACCOUNT_EMAIL',
  'GOOGLE_PRIVATE_KEY',
  'GSC_REPORTING_LAG_DAYS',
  'SEMRUSH_MODE',
  'SEMRUSH_DOMAIN',
  'SEMRUSH_DATABASE',
  'SEMRUSH_SNAPSHOT_JSON_GZIP_B64',
  'AI_PRIMARY_PROVIDER',
  'AI_FALLBACK_PROVIDER',
  'AI_CLIENT_DATA_AUTHORIZED',
  'GEMINI_API_KEY',
  'GEMINI_MODEL',
  'GEMINI_FALLBACK_MODELS',
  'GEMINI_KEY_COOLDOWN',
  'GROQ_API_KEY',
  'GROQ_MODEL',
  'AI_REQUEST_TIMEOUT_MS'
)
$names = if ($SnapshotOnly) { @('SEMRUSH_SNAPSHOT_JSON_GZIP_B64') } else { $allNames }

$values = @{}
foreach ($name in $names) {
  $values[$name] = if ($name -eq 'SEMRUSH_SNAPSHOT_JSON_GZIP_B64') {
    (Get-Content -LiteralPath $snapshotPath -Raw).Trim()
  } elseif ($name -eq 'AUTH_SESSION_SECRET' -and [string]::IsNullOrWhiteSpace([string]$local[$name])) {
    (& node -e "process.stdout.write(require('node:crypto').randomBytes(32).toString('base64url'))").Trim()
  } elseif ($name -eq 'AUTH_SESSION_TTL_SECONDS' -and [string]::IsNullOrWhiteSpace([string]$local[$name])) {
    '28800'
  } else {
    [string]$local[$name]
  }
  if ([string]::IsNullOrWhiteSpace($values[$name])) { throw "Required local value is missing: $name" }
}

$snapshotCheck = & node -e "const fs=require('node:fs'); const z=require('node:zlib'); const crypto=require('node:crypto'); const b=fs.readFileSync(process.argv[1],'utf8').trim(); const raw=z.gunzipSync(Buffer.from(b,'base64')); const parsed=JSON.parse(raw); if(!Array.isArray(parsed)||!parsed.length) throw new Error('Compressed snapshot bundle is empty.'); process.stdout.write(JSON.stringify({snapshots:parsed.length,rawBytes:raw.byteLength,compressedBytes:Buffer.from(b,'base64').byteLength,base64Chars:b.length,sha256:crypto.createHash('sha256').update(raw).digest('hex')}));" $snapshotPath | ConvertFrom-Json
if ([int]$snapshotCheck.snapshots -lt 2) { throw 'Compressed snapshot bundle does not contain both current and historical snapshots.' }
if ([int]$snapshotCheck.base64Chars -gt 65536) { throw "Compressed snapshot bundle exceeds the 64 KiB environment-value safety limit: $($snapshotCheck.base64Chars) characters." }

if (-not $SnapshotOnly -and $values['AI_CLIENT_DATA_AUTHORIZED'] -ne 'false') {
  throw 'Refusing upload because AI_CLIENT_DATA_AUTHORIZED is not exactly false.'
}

foreach ($name in $names) {
  # Values are piped to the CLI and are never written to console output.
  $values[$name] | & vercel env add $name production --force --no-color | Out-Null
}

if (-not $SnapshotOnly) {
  # The compressed value has been validated and uploaded before removing the obsolete truncated value.
  & vercel env remove SEMRUSH_SNAPSHOT_JSON --environment production --confirm-name SEMRUSH_SNAPSHOT_JSON --project fortinet-dashboard | Out-Null
}

Write-Output ("Uploaded {0} production variables to the linked Vercel project." -f $names.Count)
