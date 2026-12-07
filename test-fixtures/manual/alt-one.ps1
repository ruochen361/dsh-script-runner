param(
  [string]$Tag = 'one'
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

Write-Output "alt script $Tag"
Write-Output "cwd: $(Get-Location)"
