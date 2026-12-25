/**
 * dsh-script-runner — Host 入口。
 *
 * 注册一组同源、需登录的精确路由，页面和以后的 Agent 工具共用：
 *   GET  /dsh-script-runner/scripts
 *   POST /dsh-script-runner/run
 *   GET  /dsh-script-runner/runs
 *   GET  /dsh-script-runner/run?id=
 *   GET  /dsh-script-runner/run/compare?a=&b=
 *   POST /dsh-script-runner/kill
 *   GET  /dsh-script-runner/stream?runId=&from=
 *
 * 路由只做校验和转发；进程、状态机、历史都在 ./lib/runs.mjs。
 */

import os from 'node:os'
import path from 'node:path'
import { mkdir, open, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import {
  HttpError,
  methodNotAllowed,
  queryOf,
  readJson,
  requireJsonContentType,
  sendError,
  sendJson,
} from './lib/http.mjs'
import { RegistryStore } from './lib/registry.mjs'
import { Catalog } from './lib/catalog.mjs'
import { createScanStore, scanWorkspace } from './lib/import.mjs'
import { loadSettings } from './lib/settings.mjs'
import { buildArgv, resolveValues } from './lib/argv.mjs'
import { RunManager, isTerminal } from './lib/runs.mjs'

export const name = 'dsh-script-runner'

const DATA_DIR_NAME = 'dsh-script-runner'
const SECRET_KEY_RE = /(KEY|PASSWORD|SECRET|TOKEN)/i
const SSE_CHUNK = 64 * 1024
const SSE_POLL_MS = 120
const TOOL_TAIL_DEFAULT = 4 * 1024
const TOOL_READ_DEFAULT = 16 * 1024
const TOOL_BYTES_MAX = 64 * 1024
const TOOL_RUN_WAIT_MS = 120_000
const COMPARE_STREAM_BYTES = 1024 * 1024

function dataRoot() {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  return path.join(home, DATA_DIR_NAME)
}

async function atomicWrite(file, text) {
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  await writeFile(tmp, text, { encoding: 'utf8', mode: 0o600 })
  try {
    await rename(tmp, file)
  } catch (error) {
    await rm(tmp, { force: true })
    throw error
  }
}

/**
 * 子进程环境：清掉宿主注入的 DSH_* 与明显的密钥变量，再叠加脚本自己的 env。
 * 这不是沙箱，只是避免脚本把宿主会话凭据顺走。
 */
function cleanEnv(extra) {
  const env = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (typeof value !== 'string') continue
    if (key.startsWith('DSH_') || SECRET_KEY_RE.test(key)) continue
    env[key] = value
  }
  for (const [key, value] of Object.entries(extra ?? {})) {
    env[key] = String(value)
  }
  return env
}

function publicScript(script) {
  return {
    id: script.id,
    name: script.name,
    description: script.description ?? '',
    command: [...script.command],
    cwd: script.cwd,
    params: script.params,
    envKeys: Object.keys(script.env ?? {}),
    encoding: script.encoding,
    timeoutMs: script.timeoutMs,
    tags: script.tags,
    visibility: script.visibility,
    archived: script.archived,
    archivedAt: script.archivedAt,
    source: script.source,
    file: script.file,
    createdAt: script.createdAt,
    updatedAt: script.updatedAt,
  }
}

function sleep(ms, signal) {
  return new Promise((resolve) => {
    let settled = false
    const finish = () => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }
    const timer = setTimeout(finish, ms)
    const onAbort = () => finish()
    if (!signal) return
    if (signal.aborted) {
      finish()
      return
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/** 切出不超过 max 字节、且不以半个 UTF-8 字符结尾的一段。 */
function cutUtf8(buffer) {
  if (buffer.length === 0) return buffer
  let end = buffer.length
  let leadIndex = end - 1
  let back = 0
  while (leadIndex >= 0 && (buffer[leadIndex] & 0xc0) === 0x80 && back < 4) {
    leadIndex -= 1
    back += 1
  }
  if (leadIndex < 0) return buffer
  const lead = buffer[leadIndex]
  let need = 0
  if (lead >= 0xc2 && lead <= 0xdf) need = 1
  else if (lead >= 0xe0 && lead <= 0xef) need = 2
  else if (lead >= 0xf0 && lead <= 0xf4) need = 3
  else return buffer.subarray(0, end)
  if (end - leadIndex < need + 1) end = leadIndex
  return buffer.subarray(0, end)
}

async function readLogChunk(file, offset, maxBytes = SSE_CHUNK) {
  let handle
  try {
    handle = await open(file, 'r')
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
  try {
    const info = await handle.stat()
    if (offset >= info.size) return null
    const length = Math.min(maxBytes, info.size - offset)
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buffer, 0, length, offset)
    const slice = cutUtf8(buffer.subarray(0, bytesRead))
    if (slice.length === 0) return null
    return { text: slice.toString('utf8'), next: offset + slice.length }
  } finally {
    await handle.close()
  }
}

/** 起始偏移落在行中间时向后对齐到下一个换行之后（最多扫描 4KB），避免重放/续传从半行开始。 */
async function alignToLineStart(file, offset, maxScan = 4096) {
  if (!Number.isFinite(offset) || offset <= 0) return 0
  let handle
  try {
    handle = await open(file, 'r')
  } catch (error) {
    if (error.code === 'ENOENT') return offset
    throw error
  }
  try {
    const info = await handle.stat()
    if (offset >= info.size) return offset
    const length = Math.min(maxScan, info.size - offset)
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buffer, 0, length, offset)
    const index = buffer.subarray(0, bytesRead).indexOf(0x0a)
    return index >= 0 ? offset + index + 1 : offset
  } finally {
    await handle.close()
  }
}

function clampByteLimit(value, fallback, min = 1024) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(Math.max(Math.floor(number), min), TOOL_BYTES_MAX)
}

/** 从文件末尾取至多 maxBytes 字节；起点落在 UTF-8 中间时丢掉半个字符。 */
async function readTailBytes(file, maxBytes) {
  let handle
  try {
    handle = await open(file, 'r')
  } catch (error) {
    if (error.code === 'ENOENT') return ''
    throw error
  }
  try {
    const info = await handle.stat()
    const length = Math.min(maxBytes, info.size)
    if (length <= 0) return ''
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buffer, 0, length, info.size - length)
    let start = 0
    while (start < bytesRead && (buffer[start] & 0xc0) === 0x80) start += 1
    return buffer.subarray(start, bytesRead).toString('utf8')
  } finally {
    await handle.close()
  }
}

/**
 * 对比用的日志尾部：至多 maxBytes 字节，超出时标注 truncated。
 * 截断起点落在行中间就丢到下一行行首（不返回半行）；单行本身超限时从 UTF-8 字符边界开始。
 * 日志不存在（排队中或已被清理）按空文件处理。
 */
async function readCompareLog(file, maxBytes = COMPARE_STREAM_BYTES) {
  let handle
  try {
    handle = await open(file, 'r')
  } catch (error) {
    if (error.code === 'ENOENT') return { text: '', totalBytes: 0, truncated: false }
    throw error
  }
  try {
    const info = await handle.stat()
    const truncated = info.size > maxBytes
    if (info.size <= 0) return { text: '', totalBytes: info.size, truncated: false }
    const length = Math.min(maxBytes, info.size)
    const from = info.size - length
    // 多读一个字节，用来判断起点是不是已经在行首（前一个字节是 \n）。
    const readFrom = truncated ? from - 1 : from
    const buffer = Buffer.alloc(info.size - readFrom)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, readFrom)
    let start = truncated ? 1 : 0
    if (truncated) {
      if (buffer[0] !== 0x0a) {
        while (start < bytesRead && (buffer[start] & 0xc0) === 0x80) start += 1
        const newline = buffer.subarray(start, bytesRead).indexOf(0x0a)
        if (newline >= 0) start = start + newline + 1
      }
    }
    const text = buffer.subarray(start, bytesRead).toString('utf8')
    return { text, totalBytes: info.size, truncated }
  } finally {
    await handle.close()
  }
}

/**
 * 工具用的一页日志：offset 是字节偏移，和 SSE 同一套坐标。
 * 日志不存在（还在排队）按空文件处理；offset 超出末尾时收敛到末尾。
 */
async function readRunPage(file, offset, maxBytes) {
  let handle
  try {
    handle = await open(file, 'r')
  } catch (error) {
    if (error.code === 'ENOENT') return { text: '', nextOffset: offset, eof: true, size: 0 }
    throw error
  }
  try {
    const info = await handle.stat()
    const start = Math.min(offset, info.size)
    const length = Math.min(maxBytes, info.size - start)
    if (length <= 0) return { text: '', nextOffset: start, eof: true, size: info.size }
    const buffer = Buffer.alloc(length)
    const { bytesRead } = await handle.read(buffer, 0, length, start)
    const slice = cutUtf8(buffer.subarray(0, bytesRead))
    const nextOffset = start + slice.length
    return { text: slice.toString('utf8'), nextOffset, eof: nextOffset >= info.size, size: info.size }
  } finally {
    await handle.close()
  }
}

/** 工具返回的 tail：stdout/stderr 各取末尾，合并后再按总字节数截一次。 */
async function readRunTail(dir, maxBytes) {
  const [stdout, stderr] = await Promise.all([
    readTailBytes(path.join(dir, 'stdout.log'), maxBytes),
    readTailBytes(path.join(dir, 'stderr.log'), maxBytes),
  ])
  const parts = []
  if (stdout) parts.push(`[stdout]\n${stdout}`)
  if (stderr) parts.push(`[stderr]\n${stderr}`)
  const text = parts.join('\n\n')
  if (!text) return ''
  const buffer = Buffer.from(text)
  if (buffer.length <= maxBytes) return text
  let start = buffer.length - maxBytes
  while (start < buffer.length && (buffer[start] & 0xc0) === 0x80) start += 1
  return `…\n${buffer.subarray(start).toString('utf8')}`
}

export function apply(ctx) {
  const settingsPath = path.join(dataRoot(), 'settings.json')
  const registry = new RegistryStore({ file: path.join(dataRoot(), 'registry.json') })
  const catalog = new Catalog({
    file: registry.file,
    store: registry,
    resolveExecutable: async (command) => {
      const subprocess = ctx.get?.('subprocess') ?? ctx.subprocess
      if (!subprocess || typeof subprocess.resolveExecutable !== 'function') return
      await subprocess.resolveExecutable(command)
    },
  })
  const lastValuesPath = path.join(dataRoot(), 'last-values.json')
  const log = {
    info: (...args) => (ctx.logger?.info ?? console.info)(...args),
    warn: (...args) => (ctx.logger?.warn ?? console.warn)(...args),
    error: (...args) => (ctx.logger?.error ?? console.error)(...args),
  }

  let settings = null
  let manager = null
  let readyPromise = null
  // 工具挂载由设置驱动的开关；tools 注入块里换成真正的同步函数。
  let syncTools = () => {}
  // 扫描结果快照随插件实例存活；重载后旧 scanId 自然失效，页面重扫即可。
  const scanStore = createScanStore()

  const readLastValues = async () => {
    try {
      const raw = JSON.parse(await readFile(lastValuesPath, 'utf8'))
      return raw && typeof raw === 'object' && raw.scripts && typeof raw.scripts === 'object' ? raw : { version: 1, scripts: {} }
    } catch {
      return { version: 1, scripts: {} }
    }
  }

  const rememberValues = async (meta, success) => {
    if (!success || !settings?.form.rememberLast) return
    const store = await readLastValues()
    store.scripts[meta.scriptId] = { values: meta.values, updatedAt: new Date().toISOString() }
    await mkdir(path.dirname(lastValuesPath), { recursive: true, mode: 0o700 })
    await atomicWrite(lastValuesPath, JSON.stringify(store, null, 2))
  }

  const bootstrap = () => {
    if (readyPromise) return readyPromise
    readyPromise = (async () => {
      await mkdir(dataRoot(), { recursive: true, mode: 0o700 })
      const loaded = await loadSettings(settingsPath)
      settings = loaded.settings
      syncTools()
      for (const problem of loaded.problems) log.warn(`[dsh-script-runner] ${problem}`)
      manager = new RunManager({
        dir: path.join(dataRoot(), 'runs'),
        settings,
        spawn: (spec) => {
          const subprocess = ctx.get?.('subprocess') ?? ctx.subprocess
          if (!subprocess || typeof subprocess.spawn !== 'function') {
            throw new Error('宿主未提供 subprocess 服务，无法运行脚本')
          }
          return subprocess.spawn(spec)
        },
        log,
        onFinish: (meta, success) => {
          rememberValues(meta, success).catch((error) => {
            log.warn(`[dsh-script-runner] 记录上次参数失败：${error.message}`)
          })
        },
      })
      await manager.ready
      return { settings, manager }
    })()
    return readyPromise
  }

  // 插件卸载/重载时先中断正在跑的脚本，避免留下孤儿进程和半截日志。
  ctx.effect?.(() => () => {
    manager?.shutdown('reload').catch((error) => log.warn(`[dsh-script-runner] shutdown 失败：${error.message}`))
  })

  // 只读入口：停用（settings.enabled=false）时 GET 仍要能看清单与历史，
  // 否则页面连「为什么是只读」都显示不出来。
  const requireLoaded = async () => {
    await bootstrap()
    if (!manager) throw new HttpError(503, 'disabled', '脚本运行器尚未就绪')
    return { settings, manager }
  }

  const requireReady = async () => {
    const loaded = await requireLoaded()
    if (!loaded.settings.enabled) throw new HttpError(503, 'disabled', '脚本运行器已在设置中停用')
    return loaded
  }

  // 页面点「重新检查」时只刷新只读开关与回填开关；并发/保留策略仍按启动时生效，
  // 避免运行中悄悄改队列语义。坏文件不动内存里的值。
  const refreshPageSettings = async () => {
    const loaded = await loadSettings(settingsPath)
    if (loaded.problems?.length || !settings) return
    settings.enabled = loaded.settings.enabled
    settings.form = loaded.settings.form
    syncTools()
  }

  const scriptsHandler = async (req, res) => {
    try {
      if (req.method !== 'GET') return methodNotAllowed(res, ['GET'])
      await requireLoaded()
      await refreshPageSettings()
      const query = queryOf(req)
      const audience = query.get('audience') === 'agent' ? 'agent' : 'page'
      const archived = query.get('archived') === '1' || query.get('archived') === 'true'
      const data = await registry.load()
      const lastStore = await readLastValues()
      const scripts = data.scripts.filter((script) => {
        if (archived) return script.archived || script.visibility === 'archived'
        if (script.archived || script.visibility === 'archived') return false
        return audience === 'agent' || script.visibility === 'normal'
      })
      sendJson(res, 200, {
        version: data.version,
        revision: data.revision,
        scripts: scripts.map((script) => ({
          ...publicScript(script),
          lastValues: lastStore.scripts?.[script.id]?.values ?? null,
        })),
        errors: data.problems,
        problems: data.problems,
        settings: {
          enabled: settings.enabled,
          maxConcurrent: settings.runs.maxConcurrent,
          queueLimit: settings.runs.queueLimit,
          form: { rememberLast: settings.form.rememberLast },
        },
      })
    } catch (error) {
      sendError(res, error)
    }
  }

  const runDetailHandler = async (req, res) => {
    try {
      if (req.method !== 'GET') return methodNotAllowed(res, ['GET'])
      const { manager: runs } = await requireLoaded()
      const id = queryOf(req).get('id')
      if (!id) throw new HttpError(400, 'invalid_params', '缺少 id')
      const meta = runs.get(id)
      if (!meta) throw new HttpError(404, 'unknown_run', `未知运行记录：${id}`)
      sendJson(res, 200, { run: meta })
    } catch (error) {
      sendError(res, error)
    }
  }

  const compareHandler = async (req, res) => {
    try {
      if (req.method !== 'GET') return methodNotAllowed(res, ['GET'])
      const { manager: runs } = await requireLoaded()
      const query = queryOf(req)
      const aId = query.get('a')
      const bId = query.get('b')
      if (!aId || !bId) throw new HttpError(400, 'invalid_params', '需要 a 与 b 两条 runId')
      const a = runs.get(aId)
      if (!a) throw new HttpError(404, 'unknown_run', `未知运行记录：${aId}`)
      const b = runs.get(bId)
      if (!b) throw new HttpError(404, 'unknown_run', `未知运行记录：${bId}`)
      if (a.scriptId !== b.scriptId) {
        throw new HttpError(400, 'script_mismatch', `只能对比同一个脚本的运行（a: ${a.scriptId}，b: ${b.scriptId}）`)
      }
      const [aOut, aErr, bOut, bErr] = await Promise.all([
        readCompareLog(path.join(runs.runDir(a.runId), 'stdout.log')),
        readCompareLog(path.join(runs.runDir(a.runId), 'stderr.log')),
        readCompareLog(path.join(runs.runDir(b.runId), 'stdout.log')),
        readCompareLog(path.join(runs.runDir(b.runId), 'stderr.log')),
      ])
      sendJson(res, 200, {
        a: { run: a, logs: { stdout: aOut, stderr: aErr } },
        b: { run: b, logs: { stdout: bOut, stderr: bErr } },
        limitBytes: COMPARE_STREAM_BYTES,
      })
    } catch (error) {
      sendError(res, error)
    }
  }

  const runHandler = async (req, res) => {
    if (req.method === 'GET') return runDetailHandler(req, res)
    try {
      if (req.method !== 'POST') return methodNotAllowed(res, ['GET', 'POST'])
      requireJsonContentType(req)
      const { manager: runs } = await requireReady()
      const body = await readJson(req)
      const extra = Object.keys(body).filter((key) => key !== 'scriptId' && key !== 'values')
      if (extra.length > 0) {
        throw new HttpError(400, 'invalid_params', `请求体只接受 scriptId 与 values，不接受：${extra.join(', ')}`)
      }
      if (typeof body.scriptId !== 'string' || !body.scriptId) {
        throw new HttpError(400, 'invalid_script', 'scriptId 不能为空')
      }
      if (body.values !== undefined && (!body.values || typeof body.values !== 'object' || Array.isArray(body.values))) {
        throw new HttpError(400, 'invalid_params', 'values 必须是 JSON 对象')
      }
      const data = await registry.load()
      const script = data.scripts.find((item) => item.id === body.scriptId)
      if (!script) throw new HttpError(404, 'unknown_script', `未知脚本：${body.scriptId}`)
      if (script.archived || script.visibility === 'archived') {
        throw new HttpError(409, 'bad_request', '该脚本已归档，不能运行')
      }
      const lastStore = await readLastValues()
      const lastValues = lastStore.scripts?.[script.id]?.values ?? null
      const { values, errors } = resolveValues(script, body.values ?? {}, { lastValues })
      if (errors.length > 0) {
        throw new HttpError(400, 'invalid_params', '参数校验失败', errors)
      }
      const argv = buildArgv(script, values)
      const effective = { ...script, env: cleanEnv(script.env) }
      const meta = await runs.create({ script: effective, argv, values })
      sendJson(res, 202, { runId: meta.runId, status: meta.status })
    } catch (error) {
      sendError(res, error)
    }
  }

  const runsHandler = async (req, res) => {
    try {
      if (req.method !== 'GET') return methodNotAllowed(res, ['GET'])
      const { manager: runs } = await requireLoaded()
      const query = queryOf(req)
      const list = runs.list({
        limit: query.get('limit'),
        scriptId: query.get('scriptId') || undefined,
        before: query.get('before') || undefined,
      })
      sendJson(res, 200, { runs: list })
    } catch (error) {
      sendError(res, error)
    }
  }

  const killHandler = async (req, res) => {
    try {
      if (req.method !== 'POST') return methodNotAllowed(res, ['POST'])
      requireJsonContentType(req)
      const { manager: runs } = await requireReady()
      const body = await readJson(req)
      if (typeof body.runId !== 'string' || !body.runId) {
        throw new HttpError(400, 'invalid_params', 'runId 不能为空')
      }
      const meta = await runs.kill(body.runId)
      sendJson(res, 200, { run: meta })
    } catch (error) {
      sendError(res, error)
    }
  }

  const saveScriptHandler = async (req, res) => {
    try {
      if (req.method !== 'POST') return methodNotAllowed(res, ['POST'])
      requireJsonContentType(req)
      await requireReady()
      const body = await readJson(req)
      if (!Number.isInteger(body.revision) || body.revision < 0) {
        throw new HttpError(400, 'invalid_params', 'revision 必须是非负整数')
      }
      const result = await catalog.save({ revision: body.revision, script: body.script, source: 'page' })
      sendJson(res, 200, {
        revision: result.revision,
        script: publicScript(result.script),
        warnings: result.warnings,
      })
    } catch (error) {
      sendError(res, error)
    }
  }

  const setArchived = (archived) => async (req, res) => {
    try {
      if (req.method !== 'POST') return methodNotAllowed(res, ['POST'])
      requireJsonContentType(req)
      await requireReady()
      const body = await readJson(req)
      if (typeof body.id !== 'string' || !body.id) throw new HttpError(400, 'invalid_params', 'id 不能为空')
      if (!Number.isInteger(body.revision) || body.revision < 0) {
        throw new HttpError(400, 'invalid_params', 'revision 必须是非负整数')
      }
      const result = archived
        ? await catalog.archive({ revision: body.revision, id: body.id })
        : await catalog.restore({ revision: body.revision, id: body.id })
      sendJson(res, 200, { revision: result.revision, script: publicScript(result.script) })
    } catch (error) {
      sendError(res, error)
    }
  }

  const scanHandler = async (req, res) => {
    try {
      if (req.method !== 'POST') return methodNotAllowed(res, ['POST'])
      requireJsonContentType(req)
      await requireReady()
      const body = await readJson(req)
      const result = await scanWorkspace({ dir: body.dir, depth: body.depth })
      const scanId = scanStore.put(result.candidates.map((candidate) => candidate.path))
      sendJson(res, 200, { ...result, scanId })
    } catch (error) {
      sendError(res, error)
    }
  }

  const importAddHandler = async (req, res) => {
    try {
      if (req.method !== 'POST') return methodNotAllowed(res, ['POST'])
      requireJsonContentType(req)
      await requireReady()
      const body = await readJson(req)
      if (!Number.isInteger(body.revision) || body.revision < 0) {
        throw new HttpError(400, 'invalid_params', 'revision 必须是非负整数')
      }
      const items = Array.isArray(body.items) ? body.items : []
      const scanned = scanStore.get(body.scanId)
      if (!scanned) {
        throw new HttpError(400, 'unknown_scan', '扫描结果已失效，请重新扫描目录后再入库')
      }
      if (items.some((item) => !item || typeof item.path !== 'string' || !scanned.has(item.path))) {
        throw new HttpError(400, 'path_not_scanned', '有脚本不在本次扫描结果里，请重新扫描')
      }
      const result = await catalog.addMany({ revision: body.revision, items })
      sendJson(res, 200, {
        revision: result.revision,
        added: result.added.map((entry) => ({ script: publicScript(entry.script), warnings: entry.warnings })),
        skipped: result.skipped,
      })
    } catch (error) {
      sendError(res, error)
    }
  }

  const streamClients = new Set()

  const streamHandler = async (req, res) => {
    const { manager: runs, settings: current } = await requireLoaded().catch((error) => {
      sendError(res, error)
      return { manager: null, settings: null }
    })
    if (!runs) return
    try {
      if (req.method !== 'GET') return methodNotAllowed(res, ['GET'])
      const query = queryOf(req)
      const runId = query.get('runId')
      if (!runId) throw new HttpError(400, 'invalid_params', '缺少 runId')
      const meta = runs.get(runId)
      if (!meta) throw new HttpError(404, 'unknown_run', `未知运行记录：${runId}`)
      if (streamClients.size >= current.stream.maxClients) {
        throw new HttpError(429, 'too_many_runs', '同时观看运行的连接过多，请稍后再试')
      }
      const fromOf = (name) => {
        const value = Number(query.get(name) ?? query.get('from') ?? 0)
        return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0
      }
      let offsets = { stdout: fromOf('fromStdout'), stderr: fromOf('fromStderr') }

      const abort = new AbortController()
      const onClose = () => abort.abort()
      req.on('close', onClose)
      res.on('close', onClose)
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-store, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      })
      res.flushHeaders?.()
      streamClients.add(res)
      const send = (event, data) => {
        if (abort.signal.aborted || res.writableEnded) return
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
      }
      const ping = setInterval(() => {
        if (abort.signal.aborted || res.writableEnded) return
        res.write(': ping\n\n')
      }, 15000)
      ping.unref?.()
      send('status', meta)
      const sizes = { stdout: 0, stderr: 0 }
      for (const stream of ['stdout', 'stderr']) {
        try {
          sizes[stream] = (await stat(path.join(dataRoot(), 'runs', runId, `${stream}.log`))).size
        } catch {
          sizes[stream] = 0
        }
        if (offsets[stream] > sizes[stream]) {
          offsets[stream] = sizes[stream]
          send('status', { ...meta, note: 'from 超出日志末尾，已从末尾继续' })
        }
      }
      for (const stream of ['stdout', 'stderr']) {
        offsets[stream] = await alignToLineStart(path.join(dataRoot(), 'runs', runId, `${stream}.log`), offsets[stream])
      }
      let lastStatus = meta.status
      try {
        while (!abort.signal.aborted) {
          for (const stream of ['stdout', 'stderr']) {
            const chunk = await readLogChunk(path.join(dataRoot(), 'runs', runId, `${stream}.log`), offsets[stream])
            if (!chunk) continue
            offsets[stream] = chunk.next
            send('text', { stream, offset: chunk.next, text: chunk.text })
          }
          const latest = runs.get(runId)
          if (!latest) {
            send('end', { runId, status: 'failed', reason: 'not-found' })
            break
          }
          if (latest.status !== lastStatus) {
            lastStatus = latest.status
            send('status', latest)
          }
          if (isTerminal(latest.status)) {
            let pending = 0
            for (const stream of ['stdout', 'stderr']) {
              try {
                const info = await stat(path.join(dataRoot(), 'runs', runId, `${stream}.log`))
                if (offsets[stream] < info.size) pending += 1
              } catch {
                // 没有日志文件就当已读完。
              }
            }
            if (pending === 0) {
              send('end', latest)
              break
            }
          }
          await sleep(SSE_POLL_MS, abort.signal)
        }
      } finally {
        clearInterval(ping)
        streamClients.delete(res)
        req.off?.('close', onClose)
        res.off?.('close', onClose)
        if (!res.writableEnded) {
          try {
            res.end()
          } catch {
            // 客户端已经断了。
          }
        }
      }
    } catch (error) {
      if (!res.headersSent) sendError(res, error)
      else if (!res.writableEnded) res.end()
    }
  }

  const ensureEnabled = async () => {
    await bootstrap()
    if (!settings.enabled) throw new Error('脚本运行器已在设置中停用，无法入库')
    return settings
  }
  const textBlocks = (value) => [{ type: 'text', text: JSON.stringify(value, null, 2) }]
  const scriptOutputSchema = {
    type: 'object',
    properties: {
      id: { type: 'string' },
      revision: { type: 'integer' },
      script: { type: 'object' },
      warnings: { type: 'array', items: { type: 'string' } },
    },
    required: ['id', 'revision', 'script', 'warnings'],
    additionalProperties: true,
  }
  const listOutputSchema = {
    type: 'object',
    properties: {
      scripts: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            description: { type: 'string' },
            params: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  name: { type: 'string' },
                  type: { type: 'string' },
                  required: { type: 'boolean' },
                  default: {},
                },
                required: ['name', 'type', 'required'],
                additionalProperties: true,
              },
            },
            lastRun: {
              type: 'object',
              properties: {
                status: { type: 'string' },
                endedAt: { oneOf: [{ type: 'string' }, { type: 'null' }] },
              },
              required: ['status', 'endedAt'],
              additionalProperties: true,
            },
          },
          required: ['id', 'name', 'description', 'params'],
          additionalProperties: true,
        },
      },
      problems: {
        type: 'array',
        items: {
          type: 'object',
          properties: { id: { oneOf: [{ type: 'string' }, { type: 'null' }] }, message: { type: 'string' } },
          additionalProperties: true,
        },
      },
    },
    required: ['scripts'],
    additionalProperties: true,
  }
  const describeOutputSchema = {
    type: 'object',
    properties: { script: { type: 'object' } },
    required: ['script'],
    additionalProperties: true,
  }
  const runOutputSchema = {
    type: 'object',
    properties: {
      runId: { type: 'string' },
      status: { type: 'string' },
      exitCode: { type: 'integer' },
      reason: { type: 'string' },
      error: { type: 'string' },
      tail: { type: 'string' },
    },
    required: ['runId', 'status'],
    additionalProperties: true,
  }
  const readOutputSchema = {
    type: 'object',
    properties: {
      text: { type: 'string' },
      nextOffset: { type: 'integer' },
      eof: { type: 'boolean' },
      truncated: { type: 'boolean' },
      status: { type: 'string' },
      exitCode: { type: 'integer' },
      reason: { type: 'string' },
      error: { type: 'string' },
    },
    required: ['text', 'nextOffset', 'eof', 'truncated', 'status'],
    additionalProperties: true,
  }
  const paramSummary = (param) => ({
    name: param.name,
    type: param.type,
    required: param.required === true,
    ...(param.default !== undefined ? { default: param.default } : {}),
  })
  const scriptSummary = (script, latest) => ({
    id: script.id,
    name: script.name,
    description: script.description ?? '',
    params: script.params.map(paramSummary),
    ...(latest ? { lastRun: { status: latest.status, endedAt: latest.endedAt } } : {}),
  })
  const findLiveScript = async (scriptId) => {
    const data = await registry.load()
    const script = data.scripts.find((item) => item.id === scriptId)
    if (!script || script.archived || script.visibility === 'archived') {
      throw new HttpError(404, 'unknown_script', `未知脚本：${scriptId}`)
    }
    return script
  }

  ctx.inject(['tools'], (toolCtx) => {
    // 0.3.0 起 tools.register 只收定义本身，没有 when 条件；这里自己按设置挂载：
    // 只读工具常驻，写库/跑脚本的工具随 settings.enabled 装卸。
    const mounted = new Map()
    const entries = []

    const isAvailable = (entry) => entry.readOnly === true || settings?.enabled !== false

    const mount = (entry) => {
      try {
        mounted.set(entry.definition.name, toolCtx.tools.register(entry.definition))
      } catch (error) {
        log.error(`[dsh-script-runner] 注册工具 ${entry.definition.name} 失败：${error.message}`)
      }
    }

    const unmount = (entry) => {
      const dispose = mounted.get(entry.definition.name)
      if (!dispose) return
      mounted.delete(entry.definition.name)
      try {
        dispose()
      } catch {
        // 工具已经卸载。
      }
    }

    const sync = () => {
      for (const entry of entries) {
        if (!isAvailable(entry)) {
          unmount(entry)
          continue
        }
        if (!mounted.has(entry.definition.name)) mount(entry)
      }
    }

    // 设置是懒加载的：先挂上同步钩子，bootstrap 或页面刷新设置后自动对齐。
    syncTools = sync

    const register = (definition, options = {}) => {
      entries.push({ definition, readOnly: options.readOnly === true })
    }

    register(
      {
        name: 'script_list',
        description:
          '列出本机脚本库中可运行的脚本，只返回 id、名称、说明、参数摘要和最近一次运行状态，不返回完整 manifest；要看 command/cwd/编码等细节用 script_describe。归档脚本不会出现。',
        parameters: {
          type: 'object',
          properties: {
            tag: { type: 'string', description: '只返回带这个标签的脚本' },
            visibility: {
              type: 'string',
              enum: ['normal', 'agent-only'],
              description: '按可见性过滤；agent-only 只挡页面，不挡工具',
            },
          },
          additionalProperties: false,
        },
        output: { schema: listOutputSchema, render: (args, value) => textBlocks(value) },
        timeoutMs: 30000,
        async execute(args) {
          const input = args ?? {}
          if (input.tag !== undefined && typeof input.tag !== 'string') {
            throw new HttpError(400, 'invalid_params', 'tag 必须是字符串')
          }
          if (input.visibility !== undefined && input.visibility !== 'normal' && input.visibility !== 'agent-only') {
            throw new HttpError(400, 'invalid_params', 'visibility 只能是 normal 或 agent-only')
          }
          const { manager: runs } = await requireLoaded()
          const data = await registry.load()
          const scripts = data.scripts
            .filter((script) => !script.archived && script.visibility !== 'archived')
            .filter((script) => input.visibility === undefined || script.visibility === input.visibility)
            .filter((script) => input.tag === undefined || script.tags.includes(input.tag))
            .map((script) => scriptSummary(script, runs.list({ limit: 1, scriptId: script.id })[0]))
          return { scripts, ...(data.problems.length > 0 ? { problems: data.problems } : {}) }
        },
      },
      { readOnly: true },
    )

    register(
      {
        name: 'script_describe',
        description:
          '返回一个脚本的完整可执行信息：command、cwd、参数、编码、超时、标签、来源和 env 键名，用来回答「这个脚本到底怎么跑的」。env 的值不会返回。',
        parameters: {
          type: 'object',
          properties: { scriptId: { type: 'string', description: '脚本 id' } },
          required: ['scriptId'],
          additionalProperties: false,
        },
        output: { schema: describeOutputSchema, render: (args, value) => textBlocks(value) },
        timeoutMs: 30000,
        async execute(args) {
          const input = args ?? {}
          if (typeof input.scriptId !== 'string' || !input.scriptId) {
            throw new HttpError(400, 'invalid_script', 'scriptId 不能为空')
          }
          await requireLoaded()
          const script = await findLiveScript(input.scriptId)
          return { script: publicScript(script) }
        },
      },
      { readOnly: true },
    )

    register(
      {
        name: 'script_run',
        description:
          '运行一个已入库脚本。默认立即返回 runId；wait:true 时最多等 120 秒，超时会返回当前状态和已有输出，运行本身继续。输出不回全量：结束时只回 tail（默认 4KB，最大 64KB），完整输出用 script_read 按字节偏移分页读。',
        parameters: {
          type: 'object',
          properties: {
            scriptId: { type: 'string', description: '脚本 id' },
            values: { type: 'object', description: '参数值对象；省略时用默认值和上次成功值' },
            wait: { type: 'boolean', description: 'true 等待结束（最多 120 秒）；默认 false 立即返回' },
            maxBytes: { type: 'integer', description: 'tail 的字节上限，默认 4096，夹在 1024..65536' },
          },
          required: ['scriptId'],
          additionalProperties: false,
        },
        output: { schema: runOutputSchema, render: (args, value) => textBlocks(value) },
        timeoutMs: 135000,
        async execute(args, exec) {
          const input = args ?? {}
          if (typeof input.scriptId !== 'string' || !input.scriptId) {
            throw new HttpError(400, 'invalid_script', 'scriptId 不能为空')
          }
          if (input.values !== undefined && (!input.values || typeof input.values !== 'object' || Array.isArray(input.values))) {
            throw new HttpError(400, 'invalid_params', 'values 必须是 JSON 对象')
          }
          const wait = input.wait === true
          const maxBytes = clampByteLimit(input.maxBytes, TOOL_TAIL_DEFAULT)
          const { manager: runs } = await requireReady()
          const script = await findLiveScript(input.scriptId)
          const lastStore = await readLastValues()
          const lastValues = lastStore.scripts?.[script.id]?.values ?? null
          const { values, errors } = resolveValues(script, input.values ?? {}, { lastValues })
          if (errors.length > 0) {
            const detail = errors.map((item) => `${item.name}: ${item.message}`).join('；')
            throw new HttpError(400, 'invalid_params', `参数校验失败：${detail}`, errors)
          }
          const argv = buildArgv(script, values)
          const effective = { ...script, env: cleanEnv(script.env) }
          const meta = await runs.create({ script: effective, argv, values })
          const result = { runId: meta.runId, status: meta.status }
          if (!wait) return result
          const deadline = Date.now() + TOOL_RUN_WAIT_MS
          let current = meta
          while (!isTerminal(current.status) && Date.now() < deadline) {
            await sleep(100, exec?.signal)
            if (exec?.signal?.aborted) break
            current = runs.get(meta.runId) ?? current
          }
          result.status = current.status
          if (Number.isInteger(current.exitCode)) result.exitCode = current.exitCode
          if (current.reason) result.reason = current.reason
          if (current.error) result.error = current.error
          const tail = await readRunTail(runs.runDir(meta.runId), maxBytes)
          if (tail) result.tail = tail
          return result
        },
      },
    )

    register(
      {
        name: 'script_read',
        description:
          '按字节偏移读取一次运行的 stdout 或 stderr 日志；返回文本、下一偏移、当前文件是否读完和运行状态。eof 只表示读到当前文件末尾，不代表 run 已结束。',
        parameters: {
          type: 'object',
          properties: {
            runId: { type: 'string', description: '运行 id' },
            stream: { type: 'string', enum: ['stdout', 'stderr'], description: '默认 stdout' },
            offset: { type: 'integer', description: '字节偏移，默认 0；用上次返回的 nextOffset 继续' },
            maxBytes: { type: 'integer', description: '一次最多读取的字节数，默认 16384，最大 65536' },
          },
          required: ['runId'],
          additionalProperties: false,
        },
        output: { schema: readOutputSchema, render: (args, value) => textBlocks(value) },
        timeoutMs: 30000,
        async execute(args) {
          const input = args ?? {}
          if (typeof input.runId !== 'string' || !input.runId) {
            throw new HttpError(400, 'invalid_params', 'runId 不能为空')
          }
          const stream = input.stream ?? 'stdout'
          if (stream !== 'stdout' && stream !== 'stderr') {
            throw new HttpError(400, 'invalid_params', 'stream 只能是 stdout 或 stderr')
          }
          const offset = input.offset === undefined ? 0 : Number(input.offset)
          if (!Number.isInteger(offset) || offset < 0) {
            throw new HttpError(400, 'invalid_params', 'offset 必须是非负整数')
          }
          const maxBytes = clampByteLimit(input.maxBytes, TOOL_READ_DEFAULT, 4)
          const { manager: runs } = await requireLoaded()
          const meta = runs.get(input.runId)
          if (!meta) throw new HttpError(404, 'unknown_run', `未知运行记录：${input.runId}`)
          const page = await readRunPage(path.join(runs.runDir(input.runId), `${stream}.log`), offset, maxBytes)
          const result = {
            text: page.text,
            nextOffset: page.nextOffset,
            eof: page.eof,
            truncated: meta.truncated === true,
            status: meta.status,
          }
          if (Number.isInteger(meta.exitCode)) result.exitCode = meta.exitCode
          if (meta.reason) result.reason = meta.reason
          if (meta.error) result.error = meta.error
          return result
        },
      },
      { readOnly: true },
    )

    register({
      name: 'script_add',
      description:
        '把一个脚本文件登记进本机的「脚本」库，之后用户可以在脚本页运行它。会按 .ps1/.py/.sh/.cmd 扩展名补解释器，并从脚本内容推断参数；入库前做体检，warnings 只是提醒，不影响入库。同名脚本会自动生成不冲突的 id；显式指定已存在的 id 会失败。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '展示名，最多 40 字' },
          path: { type: 'string', description: '脚本文件路径；相对路径按 cwd 解析。与 argv 二选一。' },
          argv: { type: 'array', items: { type: 'string' }, description: '完整命令前缀，例如 ["node","build.mjs"]；与 path 二选一。' },
          cwd: { type: 'string', description: '运行时工作目录，绝对路径；给 path 时默认脚本所在目录。' },
          id: { type: 'string', description: '显式 id；不填时按 name 生成。' },
          description: { type: 'string', description: '给用户看的一句话说明' },
          params: { type: 'array', items: { type: 'object' }, description: '参数声明；不填则按脚本内容推断。' },
          encoding: { type: 'string', enum: ['auto', 'utf8', 'gbk', 'big5'], description: '输出编码，默认 auto' },
          tags: { type: 'array', items: { type: 'string' }, description: '标签，最多 8 个' },
        },
        required: ['name'],
        additionalProperties: false,
      },
      output: { schema: scriptOutputSchema, render: (args, value) => textBlocks(value) },
      timeoutMs: 30000,
      async execute(args) {
        await ensureEnabled()
        const result = await catalog.addFromAgent(args ?? {})
        return {
          id: result.script.id,
          revision: result.revision,
          script: publicScript(result.script),
          warnings: result.warnings,
        }
      },
    })

    register({
      name: 'script_update',
      description: '修改脚本库里已入库脚本的名称、说明、参数、路径或运行设置。只传要改的字段；id 不能改。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '要修改的脚本 id' },
          name: { type: 'string', description: '展示名，最多 40 字' },
          description: { type: 'string', description: '一句话说明' },
          params: { type: 'array', items: { type: 'object' }, description: '完整参数声明；传空数组即清空参数' },
          cwd: { type: 'string', description: '运行时工作目录，绝对路径' },
          argv: { type: 'array', items: { type: 'string' }, description: '新的完整命令前缀' },
          path: { type: 'string', description: '新的脚本文件路径（会重新推断解释器与参数）' },
          encoding: { type: 'string', enum: ['auto', 'utf8', 'gbk', 'big5'] },
          tags: { type: 'array', items: { type: 'string' } },
          visibility: { type: 'string', enum: ['normal', 'agent-only'], description: 'agent-only 表示不在页面显示' },
          timeoutMs: { type: 'integer', description: '超时毫秒，夹在 1000..3600000' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      output: { schema: scriptOutputSchema, render: (args, value) => textBlocks(value) },
      timeoutMs: 30000,
      async execute(args) {
        await ensureEnabled()
        const input = args ?? {}
        const patch = {}
        for (const key of ['name', 'description', 'params', 'cwd', 'argv', 'path', 'encoding', 'tags', 'visibility', 'timeoutMs']) {
          if (input[key] !== undefined) patch[key] = input[key]
        }
        if (Object.keys(patch).length === 0) throw new Error('至少给一个要修改的字段')
        const result = await catalog.update({ id: input.id, patch })
        return {
          id: result.script.id,
          revision: result.revision,
          script: publicScript(result.script),
          warnings: result.warnings,
        }
      },
    })

    sync()

    return () => {
      syncTools = () => {}
      for (const entry of entries) unmount(entry)
      entries.length = 0
    }
  })

  ctx.inject(['webServer'], (webCtx) => {
    const server = webCtx.webServer
    const routes = [
      ['/dsh-script-runner/scripts', scriptsHandler],
      ['/dsh-script-runner/scripts/save', saveScriptHandler],
      ['/dsh-script-runner/scripts/delete', setArchived(true)],
      ['/dsh-script-runner/scripts/restore', setArchived(false)],
      ['/dsh-script-runner/import/scan', scanHandler],
      ['/dsh-script-runner/import/add', importAddHandler],
      ['/dsh-script-runner/run', runHandler],
      ['/dsh-script-runner/run/compare', compareHandler],
      ['/dsh-script-runner/runs', runsHandler],
      ['/dsh-script-runner/kill', killHandler],
      ['/dsh-script-runner/stream', streamHandler],
    ]
    const disposers = []
    for (const [routePath, handler] of routes) {
      try {
        disposers.push(
          server.register({
            kind: 'exact',
            path: routePath,
            auth: 'required',
            handler: (req, res, peer) => {
              return Promise.resolve(handler(req, res, peer)).catch((error) => sendError(res, error))
            },
          }),
        )
      } catch (error) {
        log.error(`[dsh-script-runner] 注册路由 ${routePath} 失败：${error.message}`)
      }
    }
    return () => {
      for (const dispose of disposers) {
        try {
          if (typeof dispose === 'function') dispose()
        } catch {
          // 路由已经卸载。
        }
      }
      for (const client of [...streamClients]) {
        try {
          client.end()
        } catch {
          // 客户端已经断开。
        }
      }
      streamClients.clear()
    }
  })

  return {
    // 给测试留一个稳定的内部入口；页面/Agent 不走这里。
    __test: { bootstrap, cleanEnv, cutUtf8, readCompareLog },
  }
}
