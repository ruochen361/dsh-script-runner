import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const greet = path.join(root, 'examples', 'demo-greet.ps1')

function run(exe, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { windowsHide: true })
    let stdout = ''
    let stderr = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => { stdout += chunk })
    child.stderr.on('data', (chunk) => { stderr += chunk })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

// Windows PowerShell 5.1 对没有 BOM 的文件按系统 ANSI 代码页解码，
// UTF-8 的中文会变成乱码，连引号和括号都被吃掉，最后报一个假的「意外的标记 }」。
test('demo-greet.ps1 带 UTF-8 BOM，Windows PowerShell 5.1 才能正确读中文', async () => {
  const bytes = await readFile(greet)
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], '缺少 UTF-8 BOM')
})

// 曾经的坑：脚本用了 [Parameter()] 就是高级脚本，自带公共参数 -Verbose，
// 再声明 [switch]$Verbose 会在启动时报 ParameterNameAlreadyExistsForCommand。
test('demo-greet.ps1 能真正跑起来并输出中文', { skip: process.platform !== 'win32' }, async () => {
  let result
  try {
    result = await run('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', greet, '-Name', '张', '-Count', '2', '-Mode', 'fast',
    ])
  } catch (error) {
    if (error.code === 'ENOENT') return
    throw error
  }
  assert.equal(result.code, 0, result.stderr)
  assert.match(result.stdout, /\[1\/2\] 你好，张（fast）/)
  assert.match(result.stdout, /\[2\/2\] 你好，张（fast）/)
  assert.match(result.stdout, /完成/)
})
