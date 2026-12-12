import test from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'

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

async function setup({ settings = null } = {}) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'sr-tools-'))
  process.env.DSH_HOME = home
  if (settings) {
    const dir = path.join(home, 'dsh-script-runner')
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, 'settings.json'), JSON.stringify(settings))
  }
  const scriptFile = path.join(home, 'daily.ps1')
  await writeFile(
    scriptFile,
    'param([Parameter(Mandatory=$true)][string]$Name, [int]$Count = 1, [switch]$Verbose)\nWrite-Output $Name\n',
  )
  const tools = new Map()
  const routes = new Map()
  const subprocess = { spawn: spawnReal }
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    get(name) {
      return name === 'subprocess' ? subprocess : undefined
    },
    effect() {},
    inject(deps, callback) {
      const services = {
        webServer: {
          register(route) {
            routes.set(route.path, route)
            return () => routes.delete(route.path)
          },
        },
        tools: {
          register(definition, ...extra) {
            // 0.3.0 的注册签名只有一个参数；多传说明还在用已移除的 when 选项。
            if (extra.length > 0) throw new Error('tools.register 只接受一个参数')
            tools.set(definition.name, definition)
            return () => tools.delete(definition.name)
          },
        },
      }
      const picked = {}
      for (const dep of deps) picked[dep] = services[dep]
      callback(picked)
    },
  }
  const { apply } = await import('../index.js')
  apply(ctx)
  return { home, scriptFile, tools, routes }
}

async function addNodeScript(tools, home, code, extra = {}) {
  return tools.get('script_add').execute(
    {
      name: 'Echo',
      argv: [process.execPath, '-e', code],
      cwd: home,
      params: [],
      ...extra,
    },
    {},
  )
}

test('工具: script_add 入库并推断参数', async () => {
  const { home, scriptFile, tools } = await setup()
  const add = tools.get('script_add')
  assert.ok(add)
  const result = await add.execute({ name: 'Daily', path: scriptFile, description: '每天跑一次' }, {})
  assert.equal(result.id, 'daily')
  assert.equal(result.revision, 1)
  assert.equal(result.script.params.length, 3)
  assert.equal(result.script.source, 'agent')
  assert.ok(result.warnings.length >= 0)

  const disk = JSON.parse(await readFile(path.join(home, 'dsh-script-runner', 'registry.json'), 'utf8'))
  assert.equal(disk.revision, 1)
  assert.equal(disk.scripts[0].id, 'daily')
  await rm(home, { recursive: true, force: true })
})

test('工具: script_update 改名与清空参数', async () => {
  const { home, scriptFile, tools } = await setup()
  await tools.get('script_add').execute({ name: 'Daily', path: scriptFile }, {})
  const updated = await tools.get('script_update').execute({ id: 'daily', name: '新的名字', params: [] }, {})
  assert.equal(updated.script.name, '新的名字')
  assert.deepEqual(updated.script.params, [])
  assert.equal(updated.revision, 2)
  await rm(home, { recursive: true, force: true })
})

test('工具: 显式 id 撞车与未知 id 报错', async () => {
  const { home, scriptFile, tools } = await setup()
  await tools.get('script_add').execute({ name: 'Daily', path: scriptFile, id: 'fixed' }, {})
  await assert.rejects(() => tools.get('script_add').execute({ name: 'Again', path: scriptFile, id: 'fixed' }, {}), /id 已存在/)
  await assert.rejects(() => tools.get('script_update').execute({ id: 'missing', name: 'x' }, {}), /未知脚本/)
  await rm(home, { recursive: true, force: true })
})

test('工具: script_list 只给摘要，script_describe 给完整 manifest', async () => {
  const { home, tools } = await setup()
  const code = "console.log('hello')"
  const echo = await addNodeScript(tools, home, code, { name: 'Echo', description: '说 hello', tags: ['demo'] })
  const agentOnly = await addNodeScript(tools, home, code, { name: 'Agent only', visibility: 'agent-only' })

  const list = tools.get('script_list')
  assert.ok(list)
  const all = await list.execute({}, {})
  assert.equal(all.scripts.length, 2)
  const summary = all.scripts.find((script) => script.id === echo.id)
  assert.equal(summary.description, '说 hello')
  assert.deepEqual(summary.params, [])
  assert.equal(summary.command, undefined)
  assert.equal(summary.lastRun, undefined)

  const filtered = await list.execute({ visibility: 'agent-only' }, {})
  assert.equal(filtered.scripts.length, 1)
  assert.equal(filtered.scripts[0].name, 'Agent only')
  assert.equal((await list.execute({ tag: 'demo' }, {})).scripts.length, 1)
  assert.equal((await list.execute({ tag: 'missing' }, {})).scripts.length, 0)

  const described = await tools.get('script_describe').execute({ scriptId: echo.id }, {})
  assert.deepEqual(described.script.command, [process.execPath, '-e', code])
  assert.ok(Array.isArray(described.script.envKeys))
  assert.equal(described.script.env, undefined)

  // 空 description 的脚本也必须能过宿主输出校验：undefined 不是 lossless JSON
  const bare = await tools.get('script_describe').execute({ scriptId: agentOnly.id }, {})
  assert.equal(bare.script.description, '')
  for (const [key, value] of Object.entries(bare.script)) {
    assert.notEqual(value, undefined, `${key} 不能是 undefined`)
  }
  await assert.rejects(() => tools.get('script_describe').execute({ scriptId: 'missing' }, {}), /未知脚本/)
  await rm(home, { recursive: true, force: true })
})

test('工具: script_run 等待结束，script_read 按字节分页且不切坏 UTF-8', async () => {
  const { home, tools } = await setup()
  const code =
    "process.stdout.write('开始'); process.stderr.write('错误'); setTimeout(() => process.stdout.write('结束'), 30)"
  const added = await addNodeScript(tools, home, code)
  const run = tools.get('script_run')
  const result = await run.execute({ scriptId: added.id, wait: true, maxBytes: 1024 }, {})
  assert.equal(result.status, 'exited')
  assert.equal(result.exitCode, 0)
  assert.match(result.tail, /\[stdout\]/)
  assert.match(result.tail, /开始/)
  assert.match(result.tail, /结束/)
  assert.match(result.tail, /\[stderr\]/)
  assert.match(result.tail, /错误/)

  const read = tools.get('script_read')
  let offset = 0
  let collected = ''
  let pages = 0
  for (;;) {
    const page = await read.execute({ runId: result.runId, offset, maxBytes: 4 }, {})
    collected += page.text
    offset = page.nextOffset
    assert.equal(page.status, 'exited')
    assert.equal(page.exitCode, 0)
    pages += 1
    if (page.eof) break
    assert.ok(pages < 100, '分页没有收敛')
  }
  assert.match(collected, /开始结束/)
  assert.equal(collected.includes('\uFFFD'), false)

  const err = await read.execute({ runId: result.runId, stream: 'stderr', maxBytes: 1024 }, {})
  assert.match(err.text, /错误/)
  await assert.rejects(() => read.execute({ runId: 'r-missing' }, {}), /未知运行记录/)
  await rm(home, { recursive: true, force: true })
})

test('工具: script_run 默认立即返回，tail 有上限，参数错误不启动进程', async () => {
  const { home, tools } = await setup()
  const added = await addNodeScript(tools, home, "console.log('x'.repeat(5000))")
  const run = tools.get('script_run')
  const queued = await run.execute({ scriptId: added.id }, {})
  assert.equal(queued.status, 'queued')
  assert.equal(typeof queued.runId, 'string')

  const finished = await run.execute({ scriptId: added.id, wait: true, maxBytes: 1024 }, {})
  assert.equal(finished.status, 'exited')
  assert.ok(Buffer.byteLength(finished.tail, 'utf8') <= 1030)
  assert.match(finished.tail, /x{100}/)

  const withParam = await addNodeScript(tools, home, "console.log('ok')", {
    name: 'Needs word',
    params: [{ name: 'word', type: 'string', required: true }],
  })
  await assert.rejects(() => run.execute({ scriptId: withParam.id, values: {} }, {}), /参数校验失败/)
  await assert.rejects(() => run.execute({ scriptId: 'missing' }, {}), /未知脚本/)
  await rm(home, { recursive: true, force: true })
})

test('工具: 设置停用后只读工具保留，写操作工具被摘掉', async () => {
  const { home, tools } = await setup({ settings: { enabled: false } })
  // 设置是懒加载的：apply 时还没读到，首次调用触发 bootstrap 后按 enabled 对齐。
  const run = tools.get('script_run')
  assert.deepEqual((await tools.get('script_list').execute({}, {})).scripts, [])
  assert.ok(tools.has('script_list'))
  assert.ok(tools.has('script_describe'))
  assert.ok(tools.has('script_read'))
  assert.equal(tools.has('script_run'), false)
  assert.equal(tools.has('script_add'), false)
  assert.equal(tools.has('script_update'), false)
  // 就算手里握着停用前的定义，执行也会被设置拦住。
  await assert.rejects(() => run.execute({ scriptId: 'missing' }, {}), /已在设置中停用/)
  await rm(home, { recursive: true, force: true })
})

test('工具: 启用时六个工具全部挂载', async () => {
  const { home, tools } = await setup()
  assert.deepEqual([...tools.keys()].sort(), [
    'script_add',
    'script_describe',
    'script_list',
    'script_read',
    'script_run',
    'script_update',
  ])
  // 触发 bootstrap 后再对齐一次，启用状态下不应被误摘。
  assert.deepEqual((await tools.get('script_list').execute({}, {})).scripts, [])
  assert.equal(tools.size, 6)
  await rm(home, { recursive: true, force: true })
})
