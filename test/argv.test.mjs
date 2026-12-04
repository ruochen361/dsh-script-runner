import test from 'node:test'
import assert from 'node:assert/strict'
import { buildArgv, resolveValues } from '../lib/argv.mjs'

const script = {
  command: ['node', 'tool.mjs'],
  params: [
    { name: 'mode', type: 'enum', values: ['fast', 'slow'], position: 0 },
    { name: 'name', type: 'string', flag: '--name' },
    { name: 'verbose', type: 'switch', flag: '-v' },
    { name: 'out', type: 'path', position: 1 },
    { name: 'count', type: 'number', flag: '--count' },
  ],
}

test('argv: flags、位置参数、switch 顺序稳定', () => {
  const { values, errors } = resolveValues(script, {
    mode: 'slow',
    name: 'a b & ; 中文 "q"',
    verbose: true,
    out: 'C:\\tmp\\a b.txt',
    count: '3',
    unknown: 'ignored',
  })
  assert.deepEqual(errors, [])
  assert.deepEqual(buildArgv(script, values), [
    'node',
    'tool.mjs',
    '--name',
    'a b & ; 中文 "q"',
    '-v',
    '--count',
    '3',
    'slow',
    'C:\\tmp\\a b.txt',
  ])
})

test('argv: 空值跳过、switch false 不出现、布尔转字符串', () => {
  const simple = {
    command: ['x'],
    params: [
      { name: 'flag', type: 'switch' },
      { name: 'label', type: 'string', flag: '--label' },
      { name: 'text', type: 'text', position: 2 },
    ],
  }
  const { values } = resolveValues(simple, { flag: false, label: '', text: 'line1\nline2' })
  assert.deepEqual(buildArgv(simple, values), ['x', 'line1\nline2'])
})

test('argv: 数字与枚举校验', () => {
  const { errors } = resolveValues(script, { mode: 'nope', count: 'abc' })
  assert.equal(errors.length, 2)
  assert.match(errors.map((item) => item.message).join('\n'), /只能是/)
  assert.match(errors.map((item) => item.message).join('\n'), /需要数字/)
})

test('argv: 必填缺失报错', () => {
  const required = { command: ['x'], params: [{ name: 'target', type: 'string', required: true }] }
  const { values, errors } = resolveValues(required, {})
  assert.deepEqual(values, {})
  assert.equal(errors[0].name, 'target')
  assert.match(errors[0].message, /缺少必填参数/)
})

test('argv: date 的 today/now 用注入时钟', () => {
  const now = new Date(2026, 0, 2, 3, 4, 5)
  const dates = {
    command: ['x'],
    params: [
      { name: 'day', type: 'date', default: 'today', flag: '--day' },
      { name: 'at', type: 'date', default: 'now', flag: '--at' },
    ],
  }
  const { values } = resolveValues(dates, {}, { now })
  assert.deepEqual(buildArgv(dates, values), ['x', '--day', '2026-01-02', '--at', '2026-01-02T03:04'])
})

test('argv: default=last 取上次值，缺省则跳过', () => {
  const last = {
    command: ['x'],
    params: [{ name: 'dir', type: 'path', default: 'last', flag: '--dir' }],
  }
  assert.deepEqual(buildArgv(last, resolveValues(last, {}, { lastValues: { dir: 'D:\\work' } }).values), ['x', '--dir', 'D:\\work'])
  assert.deepEqual(buildArgv(last, resolveValues(last, {}, { lastValues: null }).values), ['x'])
})

test('argv: 真实子进程收到的 argv 逐元素一致（不经 shell）', async () => {
  const { spawn } = await import('node:child_process')
  const { mkdtemp, writeFile, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { values } = resolveValues(script, { mode: 'fast', name: 'a b & c ; d "e" 中文', out: 'C:\\x y' })
  const argv = buildArgv(script, values)
  const dir = await mkdtemp(join(tmpdir(), 'dsh-script-runner-argv-'))
  const file = join(dir, 'echo.mjs')
  await writeFile(file, 'console.log(JSON.stringify(process.argv.slice(2)))\n')
  const output = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [file, ...argv.slice(2)], { windowsHide: true })
    let text = ''
    child.stdout.on('data', (chunk) => (text += chunk))
    child.on('error', reject)
    child.on('close', () => resolve(text.trim()))
  }).finally(() => rm(dir, { recursive: true, force: true }))
  assert.deepEqual(JSON.parse(output), ['--name', 'a b & c ; d "e" 中文', 'fast', 'C:\\x y'])
})

test('argv: number 的 integer/min/max 与 string 的 maxLength 在 Host 侧收口', () => {
  const bounded = {
    command: ['x'],
    params: [
      { name: 'count', type: 'number', integer: true, min: 1, max: 5, flag: '--count' },
      { name: 'name', type: 'string', maxLength: 3, flag: '--name' },
    ],
  }
  assert.deepEqual(resolveValues(bounded, { count: '2', name: 'abc' }).errors, [])
  assert.match(resolveValues(bounded, { count: '2.5', name: 'abc' }).errors[0].message, /整数/)
  assert.match(resolveValues(bounded, { count: '9', name: 'abc' }).errors[0].message, /不能大于 5/)
  assert.match(resolveValues(bounded, { count: '0', name: 'abc' }).errors[0].message, /不能小于 1/)
  assert.match(resolveValues(bounded, { count: '2', name: 'abcd' }).errors[0].message, /最大长度 3/)
})

