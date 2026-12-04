param(
    [Parameter(Mandatory = $true, HelpMessage = '要问候的名字')]
    [string]$Name,

    [int]$Count = 2,

    [ValidateSet('fast', 'slow')]
    [string]$Mode = 'fast',

    [switch]$Verbose
)

# 让中文按 UTF-8 输出，避免 Windows 控制台代码页把日志变成乱码。
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

$delay = if ($Mode -eq 'slow') { 600 } else { 150 }

for ($i = 1; $i -le $Count; $i++) {
    Write-Output "[$i/$Count] 你好，$Name（$Mode）"
    if ($Verbose) {
        Write-Output "    verbose：第 $i 次输出"
    }
    Start-Sleep -Milliseconds $delay
}

Write-Output '完成'
