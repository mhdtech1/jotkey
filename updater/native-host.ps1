# Jotkey native messaging host (Windows). Chrome starts this when Jotkey asks for an update check,
# e.g. every time Chrome starts. Protocol: 4-byte little-endian length + UTF-8 JSON, both directions.
# Never write anything else to stdout: it would corrupt the reply.
$ErrorActionPreference = 'Stop'
$Dir = Split-Path -Parent $PSScriptRoot

function Read-Exact([IO.Stream]$s, [int]$n) {
  $buf = New-Object byte[] $n
  $got = 0
  while ($got -lt $n) {
    $r = $s.Read($buf, $got, $n - $got)
    if ($r -le 0) { return $null }
    $got += $r
  }
  return , $buf
}
function Send-Reply($obj) {
  $bytes = [Text.Encoding]::UTF8.GetBytes(($obj | ConvertTo-Json -Compress))
  $out = [Console]::OpenStandardOutput()
  $out.Write([BitConverter]::GetBytes([int]$bytes.Length), 0, 4)
  $out.Write($bytes, 0, $bytes.Length)
  $out.Flush()
}
function Get-Version { (Get-Content (Join-Path $Dir 'manifest.json') -Raw | ConvertFrom-Json).version }

$in = [Console]::OpenStandardInput()
$lenBytes = Read-Exact $in 4
if ($null -eq $lenBytes) { exit 0 }
$body = Read-Exact $in ([BitConverter]::ToInt32($lenBytes, 0))
$msg = [Text.Encoding]::UTF8.GetString($body) | ConvertFrom-Json

$before = Get-Version
if ($msg.action -ne 'update') {
  Send-Reply @{ ok = $true; version = $before; folder = $Dir; os = 'windows' }
  exit 0
}
try {
  $log = (& (Join-Path $PSScriptRoot 'update.ps1') 2>&1 | Out-String).Trim()
  $after = Get-Version
  Send-Reply @{ ok = $true; updated = ($after -ne $before); from = $before; to = $after; log = $log }
} catch {
  Send-Reply @{ ok = $false; error = $_.Exception.Message; from = $before }
}
