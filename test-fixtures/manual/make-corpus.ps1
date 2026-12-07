param(
  [int]$Count = 40,
  [string]$Dir = 'corpus',
  [switch]$Clean
)

$ErrorActionPreference = 'Stop'
$root = if ($PSScriptRoot) { $PSScriptRoot } else { (Get-Location).Path }
$target = if ([IO.Path]::IsPathRooted($Dir)) { $Dir } else { Join-Path $root $Dir }

if ($Clean -and (Test-Path $target)) {
  Get-ChildItem $target -Filter 's*.ps1' | Remove-Item -Force
}
New-Item -ItemType Directory -Force -Path $target | Out-Null

$template = @'
param(
  [string]$Name = '__NAME__',
  [int]$Count = __COUNT__,
  [switch]$Verbose
)

Write-Output "corpus __NAME__ name=$Name count=$Count verbose=$Verbose"
'@

for ($i = 1; $i -le $Count; $i++) {
  $name = 's{0:D2}' -f $i
  $content = $template.Replace('__NAME__', $name).Replace('__COUNT__', [string]$i)
  Set-Content -Path (Join-Path $target "$name.ps1") -Value $content -Encoding utf8
}
Write-Output "generated $Count scripts in $target"
