param(
  [string]$Label = 'E',
  [int]$LineBytes = 1000,
  [int]$PauseEvery = 200
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

if ($LineBytes -lt 32) { $LineBytes = 32 }
$pad = ('z' * ($LineBytes - 16))
$i = 0
while ($true) {
  $i++
  [Console]::Out.WriteLine(('{0:D7} {1} {2}' -f $i, $Label, $pad))
  if (($i % $PauseEvery) -eq 0) {
    [Console]::Out.Flush()
    Start-Sleep -Milliseconds 5
  }
}
