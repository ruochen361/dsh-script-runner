param(
  [int]$Megabytes = 10,
  [int]$LineBytes = 120
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

if ($LineBytes -lt 32) { $LineBytes = 32 }
$target = [int64]$Megabytes * 1MB
$pad = ('x' * ($LineBytes - 16))
$written = 0
$i = 0
while ($written -lt $target) {
  $i++
  $line = '{0:D7} {1}' -f $i, $pad
  [Console]::Out.WriteLine($line)
  $written += $line.Length + 2
  if (($i % 200) -eq 0) { [Console]::Out.Flush() }
}
[Console]::Out.WriteLine("burst done: $i lines, $written bytes")
