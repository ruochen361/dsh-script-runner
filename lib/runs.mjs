/**
 * 运行内核：队列、进程、日志落盘、状态机、历史索引。
 *
 * 进程由宿主 Subprocess 服务创建（argv + cwd + 清洗过的 env），本模块只负责
 * 状态、并发、流式落盘和保留策略。SSE 不订阅内存事件，而是按偏移读 .log，
 * 这样页面刷新/断线重连都能从断点继续，也不会因为某个客户端慢而背压子进程。
 */

import { EventEmitter } from 'node:events'
import { mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { HttpError } from './http.mjs'
import { createLogDecoder } from './utf8.mjs'

export const TERMINAL_STATUSES = new Set(['exited', 'failed', 'killed'])
export const SINGLE_STREAM_LIMIT = 16 * 1024 * 1024

const RUN_STATUSES = new Set(['queued', 'running', 'exited', 'failed', 'killed'])
const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// 运行内核自己的错误也继承 HttpError，路由层 sendError 才能把 404/409/429 透出去，
// 而不是统一压成 500。
export class RunError extends HttpError {
  constructor(code, message, status = 409) {
    super(status, code, message)
    this.name = 'RunError'
  }
}

export function isTerminal(status) {
  return TERMINAL_STATUSES.has(status)
}

/** r-YYYYMMDDTHHMMSS-xxxx，按本机时区，方便人读。 */
export function makeRunId(date = new Date(), random = Math.random) {
  const pad = (value) => String(value).padStart(2, '0')
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}T${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
  let suffix = ''
  for (let i = 0; i < 4; i += 1) suffix += ID_ALPHABET[Math.floor(random() * ID_ALPHABET.length)]
  return `r-${stamp}-${suffix}`
}

async function atomicWrite(file, text) {
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  await writeFile(tmp, text, { encoding: 'utf8', mode: 0o600 })
  let lastError
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      await rename(tmp, file)
      return
    } catch (error) {
      lastError = error
      await sleep(10 * (attempt + 1))
    }
  }
  await rm(tmp, { force: true })
  throw lastError
}

function numberOr(value, fallback = 0) {
  return Number.isFinite(value) ? value : fallback
}

function normalizeMeta(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.runId !== 'string') return null
  return {
    runId: raw.runId,
    scriptId: typeof raw.scriptId === 'string' ? raw.scriptId : '',
    scriptName: typeof raw.scriptName === 'string' ? raw.scriptName : '',
    argv: Array.isArray(raw.argv) ? raw.argv.filter((item) => typeof item === 'string') : [],
    cwd: typeof raw.cwd === 'string' ? raw.cwd : '',
    status: RUN_STATUSES.has(raw.status) ? raw.status : 'failed',
    reason: typeof raw.reason === 'string' ? raw.reason : null,
    exitCode: Number.isInteger(raw.exitCode) ? raw.exitCode : null,
    signal: typeof raw.signal === 'string' ? raw.signal : null,
    queuedAt: typeof raw.queuedAt === 'string' ? raw.queuedAt : new Date(0).toISOString(),
    startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : null,
    endedAt: typeof raw.endedAt === 'string' ? raw.endedAt : null,
    durationMs: Number.isFinite(raw.durationMs) ? raw.durationMs : null,
    bytes: {
      stdout: Math.max(0, numberOr(raw.bytes?.stdout)),
      stderr: Math.max(0, numberOr(raw.bytes?.stderr)),
    },
    truncated: raw.truncated === true,
    values: raw.values && typeof raw.values === 'object' && !Array.isArray(raw.values) ? raw.values : {},
    ...(typeof raw.error === 'string' ? { error: raw.error } : {}),
  }
}

function publicMeta(meta) {
  return {
    runId: meta.runId,
    scriptId: meta.scriptId,
    scriptName: meta.scriptName,
    argv: [...meta.argv],
    cwd: meta.cwd,
    status: meta.status,
    reason: meta.reason,
    exitCode: meta.exitCode,
    signal: meta.signal,
    queuedAt: meta.queuedAt,
    startedAt: meta.startedAt,
    endedAt: meta.endedAt,
    durationMs: meta.durationMs,
    bytes: { ...meta.bytes },
    truncated: meta.truncated,
    values: { ...meta.values },
    ...(meta.error ? { error: meta.error } : {}),
  }
}

function waitStreamEnd(stream) {
  return new Promise((resolve) => {
    if (!stream || stream.readableEnded) {
      resolve()
      return
    }
    const done = () => {
      stream.off('end', done)
      stream.off('close', done)
      resolve()
    }
    stream.on('end', done)
    stream.on('close', done)
  })
}

function withTimeout(promise, ms) {
  return Promise.race([promise, sleep(ms)])
}

export class RunManager {
  constructor(options) {
    this.dir = options.dir
    this.indexFile = path.join(this.dir, 'index.json')
    this.settings = options.settings
    this.spawn = options.spawn
    this.now = options.now ?? (() => new Date())
    this.log = options.log ?? console
    this.onFinish = options.onFinish ?? null
    this.runs = new Map()
    this.order = []
    this.scripts = new Map()
    this.live = new Map()
    this.queue = []
    this.active = new Set()
    this._indexChain = Promise.resolve()
    this._metaChains = new Map()
    this._persistTimer = null
    this._disposed = false
    this.ready = this.init()
  }

  // ---------------------------------------------------------------- lifecycle

  async init() {
    await mkdir(this.dir, { recursive: true, mode: 0o700 })
    const entries = await this.loadMetaFromDisk()
    for (const meta of entries) {
      this.runs.set(meta.runId, meta)
      this.order.push(meta.runId)
    }
    this.recoverOrphans()
    await this.prune()
    await this.flushPersist()
    return this
  }

  async loadMetaFromDisk() {
    let entries = []
    let indexBroken = false
    try {
      const raw = JSON.parse(await readFile(this.indexFile, 'utf8'))
      if (Array.isArray(raw?.runs)) entries = raw.runs
      else indexBroken = true
    } catch (error) {
      if (error.code !== 'ENOENT') {
        indexBroken = true
        this.log.warn?.(`[dsh-script-runner] runs/index.json 读取失败：${error.message}`)
      }
    }
    if (!indexBroken && entries.length > 0) {
      const seen = new Set()
      const result = []
      for (const raw of entries) {
        const meta = normalizeMeta(raw)
        if (!meta || seen.has(meta.runId)) continue
        seen.add(meta.runId)
        result.push(meta)
      }
      // index 可能落后于目录（防抖落盘期间宿主被杀）；扫描补齐，避免历史缺条。
      result.push(...(await this.scanRunDirs(seen)))
      result.sort((a, b) => String(b.queuedAt).localeCompare(String(a.queuedAt)))
      return result
    }
    // index 缺失/损坏/为空时退回扫描目录，避免历史整页空白。
    const scanned = await this.scanRunDirs(new Set())
    return scanned
  }

  async scanRunDirs(skip) {
    const scanned = []
    let dirs = []
    try {
      dirs = await readdir(this.dir, { withFileTypes: true })
    } catch (error) {
      if (error.code !== 'ENOENT') this.log.warn?.(`[dsh-script-runner] 扫描 runs 目录失败：${error.message}`)
      return scanned
    }
    for (const item of dirs) {
      if (!item.isDirectory() || !item.name.startsWith('r-')) continue
      if (skip.has(item.name)) continue
      try {
        const meta = normalizeMeta(JSON.parse(await readFile(path.join(this.dir, item.name, 'meta.json'), 'utf8')))
        if (meta && !skip.has(meta.runId)) scanned.push(meta)
      } catch {
        // 单个目录坏掉不影响其他历史。
      }
    }
    scanned.sort((a, b) => String(b.queuedAt).localeCompare(String(a.queuedAt)))
    return scanned
  }

  recoverOrphans() {
    let changed = 0
    const now = this.now().toISOString()
    for (const meta of this.runs.values()) {
      if (meta.status === 'running' || meta.status === 'queued') {
        meta.status = 'failed'
        meta.reason = 'orphaned'
        meta.error = '宿主在运行期间退出，状态已标记为失败'
        meta.endedAt = now
        meta.durationMs = meta.startedAt ? Math.max(0, Date.parse(now) - Date.parse(meta.startedAt)) : null
        this.writeMeta(meta)
        changed += 1
      }
    }
    return changed
  }

  async shutdown(reason = 'shutdown') {
    this._disposed = true
    const now = this.now().toISOString()
    const queued = [...this.queue]
    this.queue = []
    for (const runId of queued) {
      const meta = this.runs.get(runId)
      if (!meta || meta.status !== 'queued') continue
      meta.status = 'killed'
      meta.reason = 'cancel'
      meta.endedAt = now
      meta.durationMs = 0
      await this.writeMeta(meta)
    }
    for (const runtime of this.live.values()) {
      if (!runtime.reason) runtime.reason = reason
      this.terminateHandle(runtime)
    }
    const deadline = Date.now() + 3000
    while (this.active.size > 0 && Date.now() < deadline) await sleep(20)
    await this.flushPersist()
  }

  // ---------------------------------------------------------------- creation

  async create({ script, argv, values }) {
    await this.ready
    const { maxConcurrent, queueLimit } = this.settings.runs
    if (this.active.size + this.queue.length >= maxConcurrent + queueLimit) {
      throw new RunError('too_many_runs', '运行队列已满，请等当前任务结束后再试', 429)
    }
    let runId = makeRunId(this.now())
    for (let attempt = 0; this.runs.has(runId) && attempt < 5; attempt += 1) {
      runId = makeRunId(this.now())
    }
    if (this.runs.has(runId)) throw new RunError('id_taken', '运行 id 冲突，请重试', 409)
    const meta = {
      runId,
      scriptId: script.id,
      scriptName: script.name,
      argv: [...argv],
      cwd: script.cwd,
      status: 'queued',
      reason: null,
      exitCode: null,
      signal: null,
      queuedAt: this.now().toISOString(),
      startedAt: null,
      endedAt: null,
      durationMs: null,
      bytes: { stdout: 0, stderr: 0 },
      truncated: false,
      values: { ...values },
    }
    await mkdir(this.runDir(runId), { recursive: true, mode: 0o700 })
    await this.writeMeta(meta)
    this.runs.set(runId, meta)
    this.order.unshift(runId)
    this.scripts.set(runId, script)
    this.schedulePersist()
    this.queue.push(runId)
    const snapshot = publicMeta(meta)
    this.pump()
    return snapshot
  }

  runDir(runId) {
    return path.join(this.dir, runId)
  }

  get(runId) {
    const meta = this.runs.get(runId)
    return meta ? publicMeta(meta) : null
  }

  list({ limit = 20, scriptId, before } = {}) {
    const capped = Math.min(Math.max(Number(limit) || 20, 1), 100)
    const beforeTime = before ? Date.parse(before) : NaN
    const result = []
    for (const runId of this.order) {
      if (result.length >= capped) break
      const meta = this.runs.get(runId)
      if (!meta) continue
      if (scriptId && meta.scriptId !== scriptId) continue
      if (Number.isFinite(beforeTime) && Date.parse(meta.queuedAt) >= beforeTime) continue
      result.push(publicMeta(meta))
    }
    return result
  }

  // ---------------------------------------------------------------- execution

  pump() {
    if (this._disposed) return
    const { maxConcurrent } = this.settings.runs
    while (this.active.size < maxConcurrent && this.queue.length > 0) {
      const runId = this.queue.shift()
      if (!this.runs.has(runId)) continue
      this.active.add(runId)
      this.start(runId).catch((error) => {
        this.log.error?.(`[dsh-script-runner] 启动 ${runId} 失败：${error instanceof Error ? error.stack : String(error)}`)
      })
    }
  }

  async start(runId) {
    const meta = this.runs.get(runId)
    const script = this.scripts.get(runId)
    if (!meta || !script || meta.status !== 'queued') {
      this.active.delete(runId)
      this.pump()
      return
    }
    meta.status = 'running'
    meta.startedAt = this.now().toISOString()
    await this.writeMeta(meta)
    this.schedulePersist()

    let directory = true
    try {
      directory = (await stat(script.cwd)).isDirectory()
    } catch {
      directory = false
    }
    if (!directory) {
      await this.finishFailed(runId, 'bad-cwd', `工作目录不存在：${script.cwd}`)
      return
    }

    let fhs
    try {
      fhs = {
        stdout: await open(path.join(this.runDir(runId), 'stdout.log'), 'a', 0o600),
        stderr: await open(path.join(this.runDir(runId), 'stderr.log'), 'a', 0o600),
      }
    } catch (error) {
      await this.finishFailed(runId, 'spawn-error', `无法创建日志文件：${error.message}`)
      return
    }

    const runtime = {
      meta,
      script,
      fhs,
      bytes: { stdout: 0, stderr: 0 },
      // 观测到的总字节（含因 16MB/流截断而未落盘的部分），hardKillBytes 按它判。
      seen: 0,
      truncated: false,
      reason: meta.reason ?? null,
      handle: null,
      decoders: null,
      chains: { stdout: Promise.resolve(), stderr: Promise.resolve() },
      timer: null,
      closed: false,
      streamEnds: null,
    }
    this.live.set(runId, runtime)

    let handle
    try {
      handle = this.spawn({
        argv: [...meta.argv],
        cwd: script.cwd,
        stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
        graceMs: 2000,
        env: script.env ?? {},
      })
    } catch (error) {
      await this.closeRuntime(runtime)
      this.live.delete(runId)
      await this.finishFailed(runId, 'spawn-error', error instanceof Error ? error.message : String(error))
      return
    }
    runtime.handle = handle
    try {
      runtime.decoders = {
        stdout: createLogDecoder(script.encoding, (buffer) => this.feed(runtime, 'stdout', buffer)),
        stderr: createLogDecoder(script.encoding, (buffer) => this.feed(runtime, 'stderr', buffer)),
      }
    } catch (error) {
      await this.closeRuntime(runtime)
      this.live.delete(runId)
      try {
        handle.terminate()
      } catch {
        // 已经退出就算了。
      }
      await this.finishFailed(runId, 'spawn-error', `日志解码器初始化失败：${error.message}`)
      return
    }

    handle.stdout?.on('data', (chunk) => runtime.decoders.stdout.write(chunk))
    handle.stderr?.on('data', (chunk) => runtime.decoders.stderr.write(chunk))
    runtime.streamEnds = {
      stdout: waitStreamEnd(handle.stdout),
      stderr: waitStreamEnd(handle.stderr),
    }
    if (runtime.reason) this.terminateHandle(runtime)
    runtime.timer = setTimeout(() => {
      if (isTerminal(meta.status)) return
      runtime.reason = 'timeout'
      this.terminateHandle(runtime)
    }, script.timeoutMs)
    runtime.timer.unref?.()

    let outcome = null
    let failure = null
    try {
      outcome = await handle.done
    } catch (error) {
      failure = error
    }
    await withTimeout(Promise.all([runtime.streamEnds.stdout, runtime.streamEnds.stderr]), 5000)
    await this.complete(runtime, outcome, failure)
  }

  feed(runtime, stream, buffer) {
    if (!buffer || buffer.length === 0 || runtime.closed) return
    runtime.chains[stream] = runtime.chains[stream]
      .then(async () => {
        if (runtime.closed) return
        runtime.seen += buffer.length
        if (runtime.reason) {
          // 已经因超限/超时/手动中断置了终态，后续块一律丢弃，不再落盘。
          runtime.truncated = true
          return
        }
        if (runtime.seen > this.settings.runs.hardKillBytes) {
          runtime.reason = 'output-limit'
          runtime.truncated = true
          this.terminateHandle(runtime)
          return
        }
        const limit = SINGLE_STREAM_LIMIT
        if (runtime.bytes[stream] >= limit) {
          runtime.truncated = true
          return
        }
        const remain = limit - runtime.bytes[stream]
        const slice = buffer.length > remain ? buffer.subarray(0, remain) : buffer
        await runtime.fhs[stream].write(slice)
        runtime.bytes[stream] += slice.length
        if (slice.length < buffer.length) runtime.truncated = true
      })
      .catch((error) => {
        runtime.writeError = error
        this.log.error?.(`[dsh-script-runner] 写日志失败 ${runtime.meta.runId}/${stream}: ${error.message}`)
      })
  }

  terminateHandle(runtime) {
    try {
      runtime.handle?.terminate()
    } catch {
      // 进程可能刚好自己退出了。
    }
  }

  async complete(runtime, outcome, failure) {
    const { meta } = runtime
    if (runtime.timer) clearTimeout(runtime.timer)
    try {
      runtime.decoders?.stdout.end()
      runtime.decoders?.stderr.end()
    } catch (error) {
      runtime.writeError = error
    }
    await Promise.all([runtime.chains.stdout, runtime.chains.stderr])
    await this.closeRuntime(runtime)
    meta.endedAt = this.now().toISOString()
    meta.startedAt = meta.startedAt ?? meta.endedAt
    meta.durationMs = Math.max(0, Date.parse(meta.endedAt) - Date.parse(meta.startedAt))
    meta.bytes = { ...runtime.bytes }
    meta.truncated = runtime.truncated
    meta.exitCode = Number.isInteger(outcome?.exitCode) ? outcome.exitCode : null
    meta.signal = typeof outcome?.signal === 'string' ? outcome.signal : null
    if (runtime.reason) {
      meta.status = 'killed'
      meta.reason = runtime.reason
    } else if (failure || runtime.writeError) {
      meta.status = 'failed'
      meta.reason = 'spawn-error'
      meta.error = failure instanceof Error ? failure.message : failure ? String(failure) : String(runtime.writeError?.message ?? '日志写入失败')
    } else {
      meta.status = 'exited'
      meta.reason = null
    }
    this.live.delete(meta.runId)
    this.scripts.delete(meta.runId)
    this.active.delete(meta.runId)
    await this.writeMeta(meta)
    this.schedulePersist()
    this.notifyFinish(meta)
    await this.prune()
    this.pump()
  }

  async finishFailed(runId, reason, message) {
    const meta = this.runs.get(runId)
    if (!meta) return
    const now = this.now().toISOString()
    meta.status = 'failed'
    meta.reason = reason
    meta.error = message
    meta.endedAt = now
    meta.durationMs = meta.startedAt ? Math.max(0, Date.parse(now) - Date.parse(meta.startedAt)) : 0
    this.scripts.delete(runId)
    this.active.delete(runId)
    await this.writeMeta(meta)
    this.schedulePersist()
    this.notifyFinish(meta)
    await this.prune()
    this.pump()
  }

  async closeRuntime(runtime) {
    runtime.closed = true
    await Promise.allSettled(Object.values(runtime.fhs ?? {}).map((fh) => fh.close()))
  }

  notifyFinish(meta) {
    if (!this.onFinish) return
    try {
      this.onFinish(publicMeta(meta), meta.status === 'exited' && meta.exitCode === 0)
    } catch (error) {
      this.log.warn?.(`[dsh-script-runner] onFinish 回调失败：${error.message}`)
    }
  }

  // ---------------------------------------------------------------- control

  async kill(runId) {
    await this.ready
    const meta = this.runs.get(runId)
    if (!meta) throw new RunError('unknown_run', '未知运行记录', 404)
    if (meta.status === 'queued') {
      const index = this.queue.indexOf(runId)
      if (index >= 0) this.queue.splice(index, 1)
      meta.status = 'killed'
      meta.reason = 'cancel'
      meta.endedAt = this.now().toISOString()
      meta.durationMs = 0
      this.scripts.delete(runId)
      await this.writeMeta(meta)
      this.schedulePersist()
      this.notifyFinish(meta)
      await this.prune()
      return publicMeta(meta)
    }
    if (meta.status !== 'running') throw new RunError('run_not_running', '该运行已经结束', 409)
    const runtime = this.live.get(runId)
    if (runtime) {
      runtime.reason = 'manual'
      if (runtime.handle) this.terminateHandle(runtime)
    } else {
      meta.reason = 'manual'
    }
    return publicMeta(meta)
  }

  // ---------------------------------------------------------------- storage

  async writeMeta(meta) {
    const file = path.join(this.runDir(meta.runId), 'meta.json')
    const previous = this._metaChains.get(meta.runId) ?? Promise.resolve()
    const next = previous
      .catch(() => {})
      .then(() => atomicWrite(file, JSON.stringify(publicMeta(meta), null, 2)))
      .catch((error) => {
        this.log.error?.(`[dsh-script-runner] 写 meta.json 失败 ${meta.runId}: ${error.message}`)
      })
    this._metaChains.set(meta.runId, next)
    await next
  }

  persistIndex() {
    this._indexChain = this._indexChain
      .catch(() => {})
      .then(async () => {
        const runs = this.order.map((id) => this.runs.get(id)).filter(Boolean).map(publicMeta)
        await atomicWrite(this.indexFile, JSON.stringify({ version: 1, revision: Date.now(), runs }, null, 2))
      })
      .catch((error) => {
        this.log.error?.(`[dsh-script-runner] 写 runs/index.json 失败：${error.message}`)
      })
    return this._indexChain
  }

  // 100ms 防抖：连续迁移（queued→running→终止→prune）只写一次索引。
  schedulePersist() {
    if (this._persistTimer) return
    this._persistTimer = setTimeout(() => {
      this._persistTimer = null
      this.persistIndex()
    }, 100)
    this._persistTimer.unref?.()
  }

  async flushPersist() {
    if (this._persistTimer) {
      clearTimeout(this._persistTimer)
      this._persistTimer = null
    }
    await this.persistIndex()
  }

  async prune() {
    const { keep, maxTotalMB } = this.settings.runs
    const victims = []
    const victimSet = new Set()
    while (this.order.length - victims.length > keep) {
      const victim = this.oldestTerminal(victims)
      if (!victim) break
      victims.push(victim)
      victimSet.add(victim)
    }
    let total = 0
    for (const [runId, meta] of this.runs) {
      if (victimSet.has(runId)) continue
      total += meta.bytes.stdout + meta.bytes.stderr
    }
    const maxBytes = maxTotalMB * 1024 * 1024
    while (total > maxBytes && this.order.length - victims.length > 1) {
      const victim = this.oldestTerminal(victims)
      if (!victim) break
      victims.push(victim)
      const meta = this.runs.get(victim)
      total -= meta?.bytes.stdout ?? 0
      total -= meta?.bytes.stderr ?? 0
    }
    if (victims.length === 0) return
    for (const runId of victims) {
      await rm(this.runDir(runId), { recursive: true, force: true })
      this.runs.delete(runId)
      this.scripts.delete(runId)
      this.order = this.order.filter((id) => id !== runId)
    }
    this.schedulePersist()
  }

  oldestTerminal(excluded) {
    for (let index = this.order.length - 1; index >= 0; index -= 1) {
      const runId = this.order[index]
      const meta = this.runs.get(runId)
      if (!meta || excluded.includes(runId)) continue
      if (isTerminal(meta.status)) return runId
    }
    return null
  }
}
