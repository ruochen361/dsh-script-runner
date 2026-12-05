import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { RunManager, isTerminal } from '../lib/runs.mjs'
import { normalizeSettings } from '../lib/settings.mjs'

function spawnReal(spec) {
  const child = spawn(spec.argv[0], spec.argv.slice(1), {
    cwd: spec.cwd,
    env: { ...process.env, ...spec.env },
    windowsHide: true,
  })
  return {
    stdout: child.stdout,
    stderr: child.stderr,
    done: new Promise((resolve, reject) => {
      child.on('error', reject)
      child.on('close', (exitCode, signal) => resolve({ exitCode, signal }))
    }),
    terminate: () => {
      try {
        child.kill()
      } catch {
        // 已经退出。
      }
    },
  }
}

async function makeManager(overrides = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'sr-runs-'))
  const { settings } = normalizeSettings(overrides)
  const manager = new RunManager({
    dir: path.join(root, 'runs'),
    settings,
    spawn: spawnReal,
    log: { info() {}, warn() {}, error() {} },
  })
  await manager.ready
  return { manager, root }
}

function scriptFor(code, extra = {}) {
  return {
    id: 'test-script',
    name: '测试脚本',
    command: [process.execPath, '-e', code],
    cwd: process.cwd(),
    params: [],
    env: {},
    encoding: 'auto',
    timeoutMs: 15000,
    ...extra,
  }
}

async function waitTerminal(manager, runId, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const meta = manager.get(runId)
    if (meta && isTerminal(meta.status)) return meta
    if (Date.now() > deadline) throw new Error(`等待 ${runId} 结束超时，当前 ${meta?.status}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

test('runs: prune 按总量淘汰时不重复计入已选 victims', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sr-runs-prune-'))
  const { settings } = normalizeSettings({})
  // 创建阶段放宽限制，避免 complete 里的自动 prune 先把旧 run 清掉。
  settings.runs.keep = 100
  settings.runs.maxTotalMB = 1024
  const manager = new RunManager({
    dir: path.join(root, 'runs'),
    settings,
    spawn: spawnReal,
    log: { info() {}, warn() {}, error() {} },
  })
  await manager.ready

  const ids = []
  for (let index = 0; index < 4; index += 1) {
    const script = scriptFor(`console.log(${index})`)
    const created = await manager.create({ script, argv: script.command, values: {} })
    await waitTerminal(manager, created.runId)
    ids.push(created.runId)
  }
  for (const id of ids) {
    const meta = manager.get(id)
    assert.ok(meta, `run 被提前清理：${id}`)
    meta.bytes = { stdout: 400 * 1024, stderr: 0 }
  }
  settings.runs.keep = 2
  settings.runs.maxTotalMB = 1

  await manager.prune()
  assert.deepEqual([...manager.order].sort(), ids.slice(2).sort())
})

test('runs: 正常退出、argv 透传、日志落盘', async () => {
  const { manager } = await makeManager()
  const script = scriptFor('console.log(JSON.stringify(process.argv.slice(1))); console.error("E")')
  const argv = [...script.command, 'a b', '中文']
  const created = await manager.create({ script, argv, values: { x: 1 } })
  assert.equal(created.status, 'queued')
  const meta = await waitTerminal(manager, created.runId)
  assert.equal(meta.status, 'exited')
  assert.equal(meta.exitCode, 0)
  assert.deepEqual(JSON.parse((await readFile(path.join(manager.dir, created.runId, 'stdout.log'), 'utf8')).trim()), ['a b', '中文'])
  assert.equal((await readFile(path.join(manager.dir, created.runId, 'stderr.log'), 'utf8')).trim(), 'E')
  assert.equal(manager.list({ limit: 5 }).length, 1)
})

test('runs: auto 编码把 GBK 字节转成 UTF-8 日志', async () => {
  const { manager } = await makeManager()
  const script = scriptFor('process.stdout.write(Buffer.from([0xd6,0xd0,0xce,0xc4]))')
  const { runId } = await manager.create({ script, argv: script.command, values: {} })
  const meta = await waitTerminal(manager, runId)
  assert.equal(meta.status, 'exited')
  assert.equal(await readFile(path.join(manager.dir, runId, 'stdout.log'), 'utf8'), '中文')
})

test('runs: 手动 kill 记 killed/manual', async () => {
  const { manager } = await makeManager()
  const script = scriptFor('console.log("start"); setInterval(() => {}, 1000)')
  const { runId } = await manager.create({ script, argv: script.command, values: {} })
  const deadline = Date.now() + 5000
  while (manager.get(runId).status !== 'running' && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10))
  await manager.kill(runId)
  const meta = await waitTerminal(manager, runId)
  assert.equal(meta.status, 'killed')
  assert.equal(meta.reason, 'manual')
})

test('runs: 超时记 killed/timeout', async () => {
  const { manager } = await makeManager()
  const script = scriptFor('setTimeout(() => {}, 5000)', { timeoutMs: 200 })
  const { runId } = await manager.create({ script, argv: script.command, values: {} })
  const meta = await waitTerminal(manager, runId)
  assert.equal(meta.status, 'killed')
  assert.equal(meta.reason, 'timeout')
})

test('runs: 队列满返回 429，排队项可取消', async () => {
  const { manager } = await makeManager({ runs: { maxConcurrent: 1, queueLimit: 1 } })
  const long = scriptFor('setInterval(() => {}, 1000)')
  const first = await manager.create({ script: long, argv: long.command, values: {} })
  const second = await manager.create({ script: long, argv: long.command, values: {} })
  assert.equal(second.status, 'queued')
  await assert.rejects(
    () => manager.create({ script: long, argv: long.command, values: {} }),
    (error) => error.code === 'too_many_runs' && error.status === 429,
  )
  const cancelled = await manager.kill(second.runId)
  assert.equal(cancelled.status, 'killed')
  assert.equal(cancelled.reason, 'cancel')
  await manager.kill(first.runId)
  await waitTerminal(manager, first.runId)
})

test('runs: cwd 不存在记 failed/bad-cwd', async () => {
  const { manager } = await makeManager()
  const script = scriptFor('console.log(1)', { cwd: path.join(manager.dir, 'nope') })
  const { runId } = await manager.create({ script, argv: script.command, values: {} })
  const meta = await waitTerminal(manager, runId)
  assert.equal(meta.status, 'failed')
  assert.equal(meta.reason, 'bad-cwd')
})

test('runs: 重启后残留 running 变 failed/orphaned', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sr-orphan-'))
  const runsDir = path.join(root, 'runs')
  const runId = 'r-20260101T000000-abcd'
  const { mkdir, writeFile } = await import('node:fs/promises')
  await mkdir(path.join(runsDir, runId), { recursive: true })
  await writeFile(
    path.join(runsDir, runId, 'meta.json'),
    JSON.stringify({
      runId,
      scriptId: 'x',
      scriptName: 'x',
      argv: ['node'],
      cwd: process.cwd(),
      status: 'running',
      queuedAt: '2026-01-01T00:00:00.000Z',
      startedAt: '2026-01-01T00:00:01.000Z',
      bytes: { stdout: 0, stderr: 0 },
    }),
    'utf8',
  )
  const { settings } = normalizeSettings({})
  const manager = new RunManager({
    dir: runsDir,
    settings,
    spawn: spawnReal,
    log: { info() {}, warn() {}, error() {} },
  })
  await manager.ready
  const recovered = manager.get(runId)
  assert.equal(recovered.status, 'failed')
  assert.equal(recovered.reason, 'orphaned')
})

test('runs: 观测输出超过 hardKillBytes 记 killed/output-limit 并停止落盘', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'sr-limit-'))
  const { settings } = normalizeSettings({})
  // 绕开 normalizeSettings 的 1MB 下限，测试用 16KB 阈值。
  settings.runs.hardKillBytes = 16 * 1024
  const manager = new RunManager({
    dir: path.join(root, 'runs'),
    settings,
    spawn: spawnReal,
    log: { info() {}, warn() {}, error() {} },
  })
  await manager.ready

  const script = scriptFor(
    "const b = 'x'.repeat(64 * 1024); for (let i = 0; i < 8; i += 1) process.stdout.write(b)",
  )
  const { runId } = await manager.create({ script, argv: script.command, values: {} })
  const meta = await waitTerminal(manager, runId)
  assert.equal(meta.status, 'killed')
  assert.equal(meta.reason, 'output-limit')
  assert.equal(meta.truncated, true)
  const log = await readFile(path.join(manager.dir, runId, 'stdout.log'))
  assert.ok(log.length < 64 * 1024, `日志 ${log.length} 字节，应在阈值附近停止写入`)
})

test('runs: 阈值以下的输出正常退出，不被误杀', async () => {
  const { manager } = await makeManager()
  const script = scriptFor("process.stdout.write('y'.repeat(512 * 1024))")
  const { runId } = await manager.create({ script, argv: script.command, values: {} })
  const meta = await waitTerminal(manager, runId)
  assert.equal(meta.status, 'exited')
  assert.equal(meta.exitCode, 0)
  assert.equal(meta.truncated, false)
  assert.equal(meta.bytes.stdout, 512 * 1024)
})

test('runs: index 落盘防抖，连续迁移不逐次重写', async () => {
  const { manager } = await makeManager()
  const original = manager.persistIndex.bind(manager)
  let writes = 0
  manager.persistIndex = () => {
    writes += 1
    return original()
  }
  const script = scriptFor('console.log(1)')
  const { runId } = await manager.create({ script, argv: script.command, values: {} })
  await waitTerminal(manager, runId)
  await manager.flushPersist()
  assert.ok(writes <= 3, `一次 run 只该合并写几次索引，实际 ${writes} 次`)
})

test('runs: 启动时扫描目录补齐 index 漏掉的 run', async () => {
  const { mkdir, writeFile } = await import('node:fs/promises')
  const root = await mkdtemp(path.join(tmpdir(), 'sr-heal-'))
  const runsDir = path.join(root, 'runs')
  const { settings } = normalizeSettings({})
  const make = () =>
    new RunManager({ dir: runsDir, settings, spawn: spawnReal, log: { info() {}, warn() {}, error() {} } })

  const first = make()
  await first.ready
  const script = scriptFor('console.log(1)')
  const { runId } = await first.create({ script, argv: script.command, values: {} })
  await waitTerminal(first, runId)
  await first.flushPersist()

  // 模拟索引落后：目录里有 meta，但 index.json 还没写进去。
  const strayId = 'r-20260101T000000-dead'
  await mkdir(path.join(runsDir, strayId), { recursive: true })
  await writeFile(
    path.join(runsDir, strayId, 'meta.json'),
    JSON.stringify({
      runId: strayId,
      scriptId: 'x',
      scriptName: 'x',
      argv: [process.execPath, '-e', ''],
      cwd: process.cwd(),
      status: 'exited',
      exitCode: 0,
      queuedAt: '2026-01-01T00:00:00.000Z',
      startedAt: '2026-01-01T00:00:01.000Z',
      endedAt: '2026-01-01T00:00:02.000Z',
      durationMs: 1000,
      bytes: { stdout: 0, stderr: 0 },
      truncated: false,
    }),
    'utf8',
  )

  const second = make()
  await second.ready
  assert.ok(second.get(runId), 'index 里的 run 应保留')
  assert.ok(second.get(strayId), '目录里多出来的 run 应被补回')
})

test('runs: 索引写盘不阻塞队列启动', async () => {
  const { manager } = await makeManager({ runs: { maxConcurrent: 1, queueLimit: 4 } })
  manager.persistIndex = () => new Promise(() => {})
  const slow = scriptFor('setTimeout(() => {}, 150)')
  const first = await manager.create({ script: slow, argv: slow.command, values: {} })
  const quick = scriptFor('console.log(2)')
  const second = await manager.create({ script: quick, argv: quick.command, values: {} })
  await waitTerminal(manager, first.runId)
  const meta = await waitTerminal(manager, second.runId)
  assert.equal(meta.status, 'exited')
  assert.equal(meta.exitCode, 0)
})
