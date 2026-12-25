import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { spawn } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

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

function makeReq({ method = 'GET', url = '/', headers = {}, body = null } = {}) {
  const emitter = new EventEmitter()
  let scheduled = false
  const req = {
    method,
    url,
    headers,
    on: (event, listener) => {
      emitter.on(event, listener)
      // 请求体只等 handler 挂上 end 监听后再发，避免测试里事件早于读取。
      if (event === 'end' && body !== null && !scheduled) {
        scheduled = true
        setTimeout(() => {
          emitter.emit('data', Buffer.from(body))
          emitter.emit('end')
        }, 0)
      }
      return req
    },
    off: emitter.off.bind(emitter),
  }
  return req
}

class FakeRes extends EventEmitter {
  constructor() {
    super()
    this.statusCode = 0
    this.headers = {}
    this.chunks = []
    this.headersSent = false
    this.writableEnded = false
  }

  setHeader(name, value) {
    this.headers[String(name).toLowerCase()] = value
  }

  writeHead(status, headers = {}) {
    this.statusCode = status
    for (const [name, value] of Object.entries(headers)) this.setHeader(name, value)
    this.headersSent = true
  }

  flushHeaders() {}

  write(chunk) {
    if (this.writableEnded) return false
    this.chunks.push(Buffer.from(chunk))
    return true
  }

  end(chunk) {
    if (chunk !== undefined) this.write(chunk)
    if (this.writableEnded) return
    this.writableEnded = true
    this.emit('finish')
    this.emit('close')
  }

  get text() {
    return Buffer.concat(this.chunks).toString('utf8')
  }

  get json() {
    return JSON.parse(this.text)
  }
}

async function setup(settings = null) {
  const home = await mkdtemp(path.join(tmpdir(), 'sr-home-'))
  process.env.DSH_HOME = home
  const dataDir = path.join(home, 'dsh-script-runner')
  const { mkdir } = await import('node:fs/promises')
  await mkdir(dataDir, { recursive: true })
  if (settings) {
    await writeFile(path.join(dataDir, 'settings.json'), JSON.stringify(settings, null, 2), 'utf8')
  }
  await writeFile(
    path.join(dataDir, 'registry.json'),
    JSON.stringify(
      {
        version: 1,
        revision: 1,
        scripts: [
          {
            id: 'hello',
            name: 'Hello',
            command: [process.execPath, '-e', "console.log('hello'); setTimeout(() => console.error('bye'), 30)"],
            cwd: process.cwd(),
          },
          {
            id: 'hidden-agent',
            name: 'Agent only',
            command: [process.execPath, '-e', 'console.log(1)'],
            cwd: process.cwd(),
            visibility: 'agent-only',
          },
          {
            id: 'multi',
            name: 'Multi',
            command: [process.execPath, '-e', "console.log('line-one\\nline-two\\nline-three')"],
            cwd: process.cwd(),
          },
          {
            id: 'long-run',
            name: 'Long',
            command: [process.execPath, '-e', 'setInterval(() => {}, 1000)'],
            cwd: process.cwd(),
          },
        ],
      },
      null,
      2,
    ),
    'utf8',
  )

  const routes = new Map()
  const tools = new Map()
  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    get(name) {
      return name === 'subprocess' ? { spawn: spawnReal } : undefined
    },
    effect() {},
    inject(_deps, callback) {
      callback({
        tools: {
          register(definition, ...extra) {
            if (extra.length > 0) throw new Error('tools.register 只接受一个参数')
            tools.set(definition.name, definition)
            return () => tools.delete(definition.name)
          },
        },
        webServer: {
          register(route) {
            if (routes.has(route.path)) throw new Error(`dup ${route.path}`)
            routes.set(route.path, route)
            return () => routes.delete(route.path)
          },
        },
      })
    },
  }
  const { apply } = await import('../index.js')
  apply(ctx)
  return { routes, tools, dataDir, home }
}

async function call(routes, pathname, options = {}) {
  const route = routes.get(pathname)
  assert.ok(route, `缺少路由 ${pathname}`)
  const res = new FakeRes()
  const req = makeReq(options)
  await route.handler(req, res)
  return res
}

async function waitForTerminal(routes, runId, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs
  let last = null
  for (;;) {
    const detail = await call(routes, '/dsh-script-runner/run', { url: `/dsh-script-runner/run?id=${runId}` })
    last = detail.json?.run
    if (last && ['exited', 'failed', 'killed'].includes(last.status)) return last
    if (Date.now() > deadline) throw new Error(`run ${runId} 未在 ${timeoutMs}ms 内结束：${last?.status}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}

async function startRun(routes, scriptId) {
  const started = await call(routes, '/dsh-script-runner/run', {
    method: 'POST',
    url: '/dsh-script-runner/run',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ scriptId }),
  })
  assert.equal(started.statusCode, 202)
  await waitForTerminal(routes, started.json.runId)
  return started.json.runId
}

test('路由: 清单、audience 过滤与问题透出', async () => {
  const { routes } = await setup()
  const page = await call(routes, '/dsh-script-runner/scripts', { url: '/dsh-script-runner/scripts?audience=page' })
  assert.equal(page.statusCode, 200)
  assert.deepEqual(page.json.scripts.map((item) => item.id), ['hello', 'multi', 'long-run'])
  assert.equal(page.json.scripts[0].lastValues, null)
  const agent = await call(routes, '/dsh-script-runner/scripts', { url: '/dsh-script-runner/scripts?audience=agent' })
  assert.deepEqual(agent.json.scripts.map((item) => item.id), ['hello', 'hidden-agent', 'multi', 'long-run'])
  assert.ok(Array.isArray(agent.json.problems))
  assert.equal(page.json.settings.enabled, true)
  assert.equal(page.json.settings.form.rememberLast, true)
})

test('路由: settings.enabled=false 时只读，GET 仍可用', async () => {
  const { routes } = await setup({ enabled: false })

  const page = await call(routes, '/dsh-script-runner/scripts', { url: '/dsh-script-runner/scripts?audience=page' })
  assert.equal(page.statusCode, 200)
  assert.deepEqual(page.json.scripts.map((item) => item.id), ['hello', 'multi', 'long-run'])
  assert.equal(page.json.settings.enabled, false)

  const missing = await call(routes, '/dsh-script-runner/run', { url: '/dsh-script-runner/run?id=r-20000101T000000-zzzz' })
  assert.equal(missing.statusCode, 404)
  assert.equal(missing.json.error, 'unknown_run')

  const runs = await call(routes, '/dsh-script-runner/runs', { url: '/dsh-script-runner/runs?limit=5' })
  assert.equal(runs.statusCode, 200)

  const started = await call(routes, '/dsh-script-runner/run', {
    method: 'POST',
    url: '/dsh-script-runner/run',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ scriptId: 'hello' }),
  })
  assert.equal(started.statusCode, 503)
  assert.equal(started.json.error, 'disabled')

  const saved = await call(routes, '/dsh-script-runner/scripts/save', {
    method: 'POST',
    url: '/dsh-script-runner/scripts/save',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ revision: 1, script: { id: 'hello' } }),
  })
  assert.equal(saved.statusCode, 503)
  assert.equal(saved.json.error, 'disabled')

  const killed = await call(routes, '/dsh-script-runner/kill', {
    method: 'POST',
    url: '/dsh-script-runner/kill',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ runId: 'r-20000101T000000-zzzz' }),
  })
  assert.equal(killed.statusCode, 503)
  assert.equal(killed.json.error, 'disabled')

  await writeFile(path.join(process.env.DSH_HOME, 'dsh-script-runner', 'settings.json'), JSON.stringify({ enabled: true }), 'utf8')
  const reenabled = await call(routes, '/dsh-script-runner/scripts', { url: '/dsh-script-runner/scripts?audience=page' })
  assert.equal(reenabled.statusCode, 200)
  assert.equal(reenabled.json.settings.enabled, true)

  const killAgain = await call(routes, '/dsh-script-runner/kill', {
    method: 'POST',
    url: '/dsh-script-runner/kill',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ runId: 'r-20000101T000000-zzzz' }),
  })
  assert.equal(killAgain.statusCode, 404)
  assert.equal(killAgain.json.error, 'unknown_run')
})

test('路由: 方法、Content-Type、未知脚本、多余字段的错误码', async () => {
  const { routes } = await setup()
  const wrongMethod = await call(routes, '/dsh-script-runner/scripts', { method: 'POST' })
  assert.equal(wrongMethod.statusCode, 405)
  assert.equal(wrongMethod.headers.allow, 'GET')

  const wrongType = await call(routes, '/dsh-script-runner/run', {
    method: 'POST',
    url: '/dsh-script-runner/run',
    headers: { 'content-type': 'text/plain' },
    body: '{}',
  })
  assert.equal(wrongType.statusCode, 415)
  assert.equal(wrongType.json.error, 'unsupported_media_type')

  const unknown = await call(routes, '/dsh-script-runner/run', {
    method: 'POST',
    url: '/dsh-script-runner/run',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ scriptId: 'nope' }),
  })
  assert.equal(unknown.statusCode, 404)
  assert.equal(unknown.json.error, 'unknown_script')

  const extra = await call(routes, '/dsh-script-runner/run', {
    method: 'POST',
    url: '/dsh-script-runner/run',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ scriptId: 'hello', command: ['rm', '-rf'] }),
  })
  assert.equal(extra.statusCode, 400)
  assert.equal(extra.json.error, 'invalid_params')

  const badValues = await call(routes, '/dsh-script-runner/run', {
    method: 'POST',
    url: '/dsh-script-runner/run',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ scriptId: 'hello', values: [] }),
  })
  assert.equal(badValues.statusCode, 400)
})

test('路由: 运行、详情、SSE 与结束帧', async () => {
  const { routes } = await setup()
  const started = await call(routes, '/dsh-script-runner/run', {
    method: 'POST',
    url: '/dsh-script-runner/run',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ scriptId: 'hello' }),
  })
  assert.equal(started.statusCode, 202)
  const { runId } = started.json
  assert.match(runId, /^r-\d{8}T\d{6}-[a-z0-9]{4}$/)

  const streamed = await call(routes, '/dsh-script-runner/stream', {
    url: `/dsh-script-runner/stream?runId=${runId}&from=0`,
  })
  assert.equal(streamed.statusCode, 200)
  assert.match(streamed.headers['content-type'], /^text\/event-stream/)
  assert.equal(streamed.headers['content-encoding'], undefined)
  assert.match(streamed.text, /event: status/)
  assert.match(streamed.text, /event: text/)
  assert.match(streamed.text, /hello/)
  assert.match(streamed.text, /event: end/)

  const detail = await call(routes, '/dsh-script-runner/run', { url: `/dsh-script-runner/run?id=${runId}` })
  assert.equal(detail.statusCode, 200)
  assert.equal(detail.json.run.status, 'exited')
  assert.equal(detail.json.run.exitCode, 0)

  const list = await call(routes, '/dsh-script-runner/runs', { url: '/dsh-script-runner/runs?limit=5&scriptId=hello' })
  assert.equal(list.statusCode, 200)
  assert.equal(list.json.runs[0].runId, runId)
})

test('路由: 运行中 kill 后 SSE 收到 end', async () => {
  const { routes } = await setup()
  const started = await call(routes, '/dsh-script-runner/run', {
    method: 'POST',
    url: '/dsh-script-runner/run',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ scriptId: 'long-run' }),
  })
  const { runId } = started.json
  const killed = await call(routes, '/dsh-script-runner/kill', {
    method: 'POST',
    url: '/dsh-script-runner/kill',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ runId }),
  })
  assert.equal(killed.statusCode, 200)
  assert.equal(killed.json.run.reason, 'manual')

  const streamed = await call(routes, '/dsh-script-runner/stream', { url: `/dsh-script-runner/stream?runId=${runId}` })
  assert.match(streamed.text, /"status":"killed"/)
  assert.match(streamed.text, /event: end/)
})

test('路由: 导入只接受本次扫描出现过的路径', async () => {
  const { routes } = await setup()
  const dir = await mkdtemp(path.join(tmpdir(), 'sr-import-route-'))
  await writeFile(path.join(dir, 'greet.py'), 'print(1)')
  const headers = { 'content-type': 'application/json' }
  const add = (body) =>
    call(routes, '/dsh-script-runner/import/add', {
      method: 'POST',
      url: '/dsh-script-runner/import/add',
      headers,
      body: JSON.stringify(body),
    })

  const scanned = await call(routes, '/dsh-script-runner/import/scan', {
    method: 'POST',
    url: '/dsh-script-runner/import/scan',
    headers,
    body: JSON.stringify({ dir, depth: 1 }),
  })
  assert.equal(scanned.statusCode, 200)
  const { scanId, candidates } = scanned.json
  assert.equal(typeof scanId, 'string')
  assert.equal(candidates.length, 1)

  const noScan = await add({ revision: 1, items: [{ path: candidates[0].path }] })
  assert.equal(noScan.statusCode, 400)
  assert.equal(noScan.json.error, 'unknown_scan')

  const stale = await add({ revision: 1, scanId: 'not-a-scan', items: [{ path: candidates[0].path }] })
  assert.equal(stale.statusCode, 400)
  assert.equal(stale.json.error, 'unknown_scan')

  const outside = await add({ revision: 1, scanId, items: [{ path: path.join(dir, 'evil.py') }] })
  assert.equal(outside.statusCode, 400)
  assert.equal(outside.json.error, 'path_not_scanned')

  const ok = await add({ revision: 1, scanId, items: [{ path: candidates[0].path, cwd: candidates[0].cwd }] })
  assert.equal(ok.statusCode, 200)
  assert.equal(ok.json.added.length, 1)

  await rm(dir, { recursive: true, force: true })
})

test('路由: fromStdout 落在行中间时从下一行开始', async () => {
  const { routes, dataDir } = await setup()
  const started = await call(routes, '/dsh-script-runner/run', {
    method: 'POST',
    url: '/dsh-script-runner/run',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ scriptId: 'multi' }),
  })
  assert.equal(started.statusCode, 202)
  const { runId } = started.json

  let status = 'queued'
  for (let attempt = 0; attempt < 100 && status !== 'exited'; attempt += 1) {
    const detail = await call(routes, '/dsh-script-runner/run', { url: `/dsh-script-runner/run?id=${runId}` })
    status = detail.json.run.status
    if (status !== 'exited') await new Promise((resolve) => setTimeout(resolve, 20))
  }
  assert.equal(status, 'exited')

  const log = await readFile(path.join(dataDir, 'runs', runId, 'stdout.log'), 'utf8')
  const offset = log.indexOf('ine-two')
  assert.ok(offset > 0, `日志内容：${JSON.stringify(log)}`)

  const streamed = await call(routes, '/dsh-script-runner/stream', {
    url: `/dsh-script-runner/stream?runId=${runId}&fromStdout=${offset}`,
  })
  assert.equal(streamed.statusCode, 200)
  const texts = streamed.text
    .split('\n\n')
    .filter((frame) => frame.startsWith('event: text'))
    .map((frame) => JSON.parse(frame.split('\n')[1].slice(6)).text)
  assert.ok(texts.length > 0)
  assert.ok(texts[0].startsWith('line-three'), `实际开头：${JSON.stringify(texts[0].slice(0, 16))}`)
  assert.equal(texts[0].includes('\uFFFD'), false)
})

test('路由: 页面刷新设置后按开关摘挂工具', async () => {
  const { routes, tools, dataDir, home } = await setup()
  await call(routes, '/dsh-script-runner/scripts', { url: '/dsh-script-runner/scripts' })
  assert.equal(tools.size, 6)

  await writeFile(path.join(dataDir, 'settings.json'), JSON.stringify({ enabled: false }), 'utf8')
  await call(routes, '/dsh-script-runner/scripts', { url: '/dsh-script-runner/scripts' })
  assert.ok(tools.has('script_list'))
  assert.ok(tools.has('script_read'))
  assert.equal(tools.has('script_run'), false)
  assert.equal(tools.has('script_add'), false)

  await rm(home, { recursive: true, force: true })
})

test('R1.2 对比: 返回两条 run 的 meta 与完整日志，校验参数且不写运行数据', async () => {
  const { routes, dataDir, home } = await setup()
  const first = await startRun(routes, 'multi')
  const second = await startRun(routes, 'multi')
  // 终态在 writeMeta 之前就已写入内存；稍等落盘后再取快照，确保之后确实没有被改动。
  await new Promise((resolve) => setTimeout(resolve, 60))
  const metaFile = path.join(dataDir, 'runs', first, 'meta.json')
  const before = await readFile(metaFile, 'utf8')

  const compared = await call(routes, '/dsh-script-runner/run/compare', {
    url: `/dsh-script-runner/run/compare?a=${first}&b=${second}`,
  })
  assert.equal(compared.statusCode, 200)
  assert.equal(compared.json.limitBytes, 1024 * 1024)
  assert.equal(compared.json.a.run.runId, first)
  assert.equal(compared.json.b.run.runId, second)
  assert.equal(compared.json.a.logs.stdout.truncated, false)
  assert.equal(compared.json.a.logs.stdout.totalBytes, compared.json.a.run.bytes.stdout)
  assert.match(compared.json.a.logs.stdout.text, /line-one\nline-two\nline-three/)
  assert.equal(compared.json.a.logs.stderr.text, '')
  assert.equal(compared.json.a.logs.stderr.totalBytes, 0)
  assert.equal(compared.json.b.logs.stderr.truncated, false)

  assert.equal(await readFile(metaFile, 'utf8'), before)
  const again = await call(routes, '/dsh-script-runner/run', { url: `/dsh-script-runner/run?id=${first}` })
  assert.equal(again.statusCode, 200)
  assert.equal(again.json.run.status, 'exited')

  const same = await call(routes, '/dsh-script-runner/run/compare', {
    url: `/dsh-script-runner/run/compare?a=${first}&b=${first}`,
  })
  assert.equal(same.statusCode, 200)
  assert.equal(same.json.a.logs.stdout.text, same.json.b.logs.stdout.text)

  const missing = await call(routes, '/dsh-script-runner/run/compare', { url: '/dsh-script-runner/run/compare?b=x' })
  assert.equal(missing.statusCode, 400)
  assert.equal(missing.json.error, 'invalid_params')

  const unknown = await call(routes, '/dsh-script-runner/run/compare', {
    url: `/dsh-script-runner/run/compare?a=${first}&b=r-nope`,
  })
  assert.equal(unknown.statusCode, 404)
  assert.equal(unknown.json.error, 'unknown_run')
  assert.match(unknown.json.message, /r-nope/)

  const wrongMethod = await call(routes, '/dsh-script-runner/run/compare', {
    method: 'POST',
    url: `/dsh-script-runner/run/compare?a=${first}&b=${second}`,
  })
  assert.equal(wrongMethod.statusCode, 405)
  assert.equal(wrongMethod.headers.allow, 'GET')

  // 日志文件被清走（或还在排队）按空日志处理，不报错。
  await rm(path.join(dataDir, 'runs', second, 'stderr.log'), { force: true })
  const noLog = await call(routes, '/dsh-script-runner/run/compare', {
    url: `/dsh-script-runner/run/compare?a=${first}&b=${second}`,
  })
  assert.equal(noLog.statusCode, 200)
  assert.deepEqual(noLog.json.b.logs.stderr, { text: '', totalBytes: 0, truncated: false })

  const other = await startRun(routes, 'hello')
  const cross = await call(routes, '/dsh-script-runner/run/compare', {
    url: `/dsh-script-runner/run/compare?a=${first}&b=${other}`,
  })
  assert.equal(cross.statusCode, 400)
  assert.equal(cross.json.error, 'script_mismatch')
  assert.match(cross.json.message, /multi/)
  assert.match(cross.json.message, /hello/)

  // enabled=false 只读时，对比仍可读。
  await writeFile(path.join(dataDir, 'settings.json'), JSON.stringify({ enabled: false }), 'utf8')
  await call(routes, '/dsh-script-runner/scripts', { url: '/dsh-script-runner/scripts' })
  const readOnly = await call(routes, '/dsh-script-runner/run/compare', {
    url: `/dsh-script-runner/run/compare?a=${first}&b=${second}`,
  })
  assert.equal(readOnly.statusCode, 200)

  await rm(home, { recursive: true, force: true })
})

test('R1.2 对比: 单流超过 1 MiB 只返回行首对齐的尾部并标注 truncated', async () => {
  const { routes, dataDir, home } = await setup()
  const first = await startRun(routes, 'multi')
  const second = await startRun(routes, 'multi')
  const bigLines = Array.from({ length: 12000 }, (_, index) => `big-${index} ${'x'.repeat(120)}`)
  await writeFile(path.join(dataDir, 'runs', first, 'stdout.log'), `${bigLines.join('\n')}\n`, 'utf8')

  const compared = await call(routes, '/dsh-script-runner/run/compare', {
    url: `/dsh-script-runner/run/compare?a=${first}&b=${second}`,
  })
  assert.equal(compared.statusCode, 200)
  const tail = compared.json.a.logs.stdout
  assert.equal(tail.truncated, true)
  assert.ok(tail.totalBytes > 1024 * 1024)
  assert.ok(Buffer.byteLength(tail.text, 'utf8') <= 1024 * 1024)
  assert.ok(tail.text.length < tail.totalBytes)
  assert.equal(tail.text.includes('\uFFFD'), false)
  const lines = tail.text.split('\n')
  assert.ok(bigLines.includes(lines[0]), `首行应是完整的一行，实际：${JSON.stringify(lines[0].slice(0, 40))}`)
  assert.equal(lines[lines.length - 2], bigLines[bigLines.length - 1])
  assert.equal(compared.json.b.logs.stdout.truncated, false)

  await rm(home, { recursive: true, force: true })
})
