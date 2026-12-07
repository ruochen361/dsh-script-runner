param(
  [string]$Label = 'A',
  [int]$Seconds = 90,
  [int]$IntervalMs = 300
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

$deadline = (Get-Date).AddSeconds($Seconds)
$i = 0
while ((Get-Date) -lt $deadline) {
  $i++
  $ts = (Get-Date).ToString('HH:mm:ss')
  Write-Output "[$ts] $Label line $i"
  Start-Sleep -Milliseconds $IntervalMs
}
Write-Output "$Label done after $i lines"
