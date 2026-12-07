param(
  [string]$Tag = 'two'
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

Write-Output "alt script $Tag"
Write-Output "revision after swap"
