/**
 * 脚本库的写入层。
 *
 * 所有写操作都：先读盘、在内存里只改目标项、revision+1、tmp+rename。
 * 页面写入带 revision，不一致返 409 stale_registry；Agent 工具用最新 revision。
 */

import os from 'node:os'
import path from 'node:path'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { HttpError } from './http.mjs'
import { normalizeScript, REGISTRY_VERSION, SCRIPT_ID_RE } from './registry.mjs'
import { allocateId, commandForPath, inferFromFile, shortHash, suggestName } from './infer.mjs'

const MAX_FILE_READ = 1024 * 1024
const TEMP_TEXT_RE = /%TEMP%|AppData\\Local\\Temp|\$env:TEMP\b|\/tmp\/|\bmktemp\b/i
const SOURCES = new Set(['agent', 'import', 'manual', 'page'])
// 页面保存允许改的字段；command/env/argv/path/file/visibility 只能由 agent 工具或手改文件。
const PAGE_SAVE_FIELDS = ['name', 'description', 'tags', 'params', 'encoding', 'cwd']

function isBareCommand(command) {
  return typeof command === 'string' && command.length > 0 && !command.includes('/') && !command.includes('\\')
}

/**
 * 宿主解析不到裸命令时的兜底：按宿主 PATH/PATHEXT 找一个绝对路径。
 * DSH 的子进程 provider 会清洗 PATH（Windows 的 WindowsApps 别名常被排除），
 * 裸名 `pwsh` 因此可能解析失败；改写为绝对路径后 spawn 才能成功。
 */
async function findOnPath(command, statImpl) {
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean)
  const exts =
    process.platform === 'win32'
      ? ['', ...(process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean)]
      : ['']
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, command + ext)
      try {
        const info = await statImpl(candidate)
        if (info.isFile()) return candidate
      } catch {
        // 继续找下一个
      }
    }
  }
  return null
}

function nowIso() {
  return new Date().toISOString()
}

function pathKey(file) {
  const resolved = path.resolve(file)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

function isInside(root, target) {
  const relative = path.relative(root, target)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

export function readRegistryRaw(file, { readFileImpl = readFile } = {}) {
  return (async () => {
    let text
    try {
      text = await readFileImpl(file, 'utf8')
    } catch (error) {
      if (error.code === 'ENOENT') return { raw: { version: REGISTRY_VERSION, revision: 0, scripts: [] }, exists: false }
      throw error
    }
    let raw
    try {
      raw = JSON.parse(text)
    } catch {
      throw new HttpError(409, 'bad_registry', 'registry.json 不是合法 JSON；先修好它再保存')
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new HttpError(409, 'bad_registry', 'registry.json 顶层必须是对象；先修好它再保存')
    }
    if (raw.version !== undefined && raw.version !== REGISTRY_VERSION) {
      throw new HttpError(409, 'bad_registry', `不支持的 registry 版本：${String(raw.version)}`)
    }
    if (!Array.isArray(raw.scripts)) raw.scripts = []
    if (!Number.isInteger(raw.revision) || raw.revision < 0) raw.revision = 0
    return { raw, exists: true }
  })()
}

export async function writeRegistryRaw(file, raw) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`
  const text = `${JSON.stringify(raw, null, 2)}\n`
  await writeFile(tmp, text, { encoding: 'utf8', mode: 0o600 })
  try {
    await rename(tmp, file)
  } catch (error) {
    await rm(tmp, { force: true })
    throw error
  }
}

/** 入库体检：文件、cwd、可执行命令、临时路径。只报告，不拦。 */
export async function healthCheck(script, options = {}) {
  const { statImpl = stat, readFileImpl = readFile, resolveExecutable, home = os.homedir() } = options
  const warnings = []
  let file = script.file ? { ...script.file } : null

  if (file?.path) {
    try {
      const info = await statImpl(file.path)
      if (!info.isFile()) warnings.push(`脚本路径不是文件：${file.path}`)
      else file = { path: file.path, mtimeMs: info.mtimeMs, size: info.size }
    } catch {
      warnings.push(`脚本文件不存在：${file.path}`)
      file = { ...file, mtimeMs: null, size: null }
    }
    if (file.mtimeMs !== null && file.size !== null && file.size <= MAX_FILE_READ) {
      try {
        const text = await readFileImpl(file.path, 'utf8')
        if (TEMP_TEXT_RE.test(text)) {
          warnings.push('脚本正文看起来用了临时目录（%TEMP% / /tmp / mktemp），换台机器或重启后可能失效')
        }
      } catch {
        // 读不到正文就跳过，正文检查只是提醒。
      }
    }
  }

  try {
    const info = await statImpl(script.cwd)
    if (!info.isDirectory()) warnings.push(`cwd 不是目录：${script.cwd}`)
  } catch {
    warnings.push(`cwd 不存在：${script.cwd}`)
  }

  if (resolveExecutable && Array.isArray(script.command) && script.command[0]) {
    try {
      await resolveExecutable(script.command[0])
    } catch {
      warnings.push(`找不到可执行命令：${script.command[0]}`)
    }
  }

  const tempRoots = [os.tmpdir(), path.join(home, '.dsh', 'sessions')]
  for (const root of tempRoots) {
    if (isInside(root, script.cwd) && script.cwd !== root) {
      warnings.push(`cwd 位于临时目录：${script.cwd}`)
      break
    }
  }
  return { warnings: [...new Set(warnings)], file }
}

function idsOf(raw) {
  return new Set(raw.scripts.map((script) => script?.id).filter((id) => typeof id === 'string'))
}

function normalizeOrThrow(rawScript, index, context) {
  const { script, problems } = normalizeScript(rawScript, index, new Map())
  if (!script) {
    throw new HttpError(400, 'invalid_params', `${context}：${problems.map((item) => item.message).join('；')}`, problems)
  }
  return { script, problems }
}

export class Catalog {
  constructor({ file, store, resolveExecutable, now = nowIso, statImpl = stat, readFileImpl = readFile, home } = {}) {
    this.file = file
    this.store = store
    this.resolveExecutable = resolveExecutable
    this.now = now
    this.statImpl = statImpl
    this.readFileImpl = readFileImpl
    this.home = home
    this.chain = Promise.resolve()
  }

  /** 串行化写入；失败不污染后续调用。 */
  mutate(revision, mutate) {
    const run = async () => {
      const { raw } = await readRegistryRaw(this.file, { readFileImpl: this.readFileImpl })
      if (revision !== null && revision !== undefined) {
        if (!Number.isInteger(revision) || revision < 0) {
          throw new HttpError(400, 'invalid_params', 'revision 必须是非负整数')
        }
        if (raw.revision !== revision) {
          throw new HttpError(409, 'stale_registry', `清单已被修改（磁盘 revision ${raw.revision}，请求 ${revision}），请刷新后重试`, {
            revision: raw.revision,
          })
        }
      }
      const outcome = await mutate(raw)
      if (outcome?.changed === false) return { ...outcome, revision: raw.revision }
      raw.version = REGISTRY_VERSION
      raw.revision = raw.revision + 1
      await writeRegistryRaw(this.file, raw)
      this.store?.invalidate()
      return { ...outcome, revision: raw.revision }
    }
    const promise = this.chain.then(run, run)
    this.chain = promise.then(
      () => undefined,
      () => undefined,
    )
    return promise
  }

  async health(script) {
    return healthCheck(script, {
      statImpl: this.statImpl,
      readFileImpl: this.readFileImpl,
      resolveExecutable: this.resolveExecutable,
      home: this.home,
    })
  }

  /**
   * 页面保存：只允许更新已存在脚本的元数据与参数。
   * command/env/argv/path/file/visibility 一律沿用既有值——要换脚本走 script_add，
   * 要归档/恢复走专用路由。
   * @param {{revision:number, script:object}} input
   */
  async save({ revision, script }) {
    if (!script || typeof script !== 'object' || Array.isArray(script)) {
      throw new HttpError(400, 'invalid_params', 'script 必须是对象')
    }
    const outcome = await this.mutate(revision, async (raw) => {
      const requestedId = typeof script.id === 'string' ? script.id.trim() : ''
      if (!requestedId) throw new HttpError(400, 'invalid_params', '保存脚本必须带 id')
      if (!SCRIPT_ID_RE.test(requestedId)) throw new HttpError(400, 'invalid_params', `id 需匹配 ^[a-z0-9][a-z0-9-]{1,48}$：${requestedId}`)
      const index = raw.scripts.findIndex((item) => item?.id === requestedId)
      if (index < 0) throw new HttpError(404, 'unknown_script', `未知脚本：${requestedId}`)
      const existing = raw.scripts[index]
      const patch = {}
      for (const field of PAGE_SAVE_FIELDS) {
        if (script[field] !== undefined) patch[field] = script[field]
      }
      const merged = {
        ...existing,
        ...patch,
        id: requestedId,
        updatedAt: this.now(),
        createdAt: existing.createdAt ?? this.now(),
        source: SOURCES.has(existing.source) ? existing.source : 'manual',
      }
      if (merged.visibility === 'archived') {
        merged.archived = true
        merged.archivedAt = merged.archivedAt ?? this.now()
      } else {
        merged.archived = false
        merged.archivedAt = null
      }
      const { script: normalized, problems } = normalizeOrThrow(merged, index, '脚本字段非法')
      raw.scripts[index] = normalized
      return { changed: true, script: normalized, warnings: problems.map((problem) => problem.message) }
    })
    const health = await this.health(outcome.script)
    return {
      revision: outcome.revision,
      script: { ...outcome.script, file: health.file ?? outcome.script.file },
      warnings: [...new Set([...outcome.warnings, ...health.warnings])],
    }
  }

  /** 只改一条：给 Agent 的 script_update 用，不需要 revision。 */
  async update({ id, patch, source = 'agent' }) {
    if (typeof id !== 'string' || !id) throw new HttpError(400, 'invalid_params', '缺少 id')
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new HttpError(400, 'invalid_params', 'patch 必须是对象')
    }
    const outcome = await this.mutate(null, async (raw) => {
      const index = raw.scripts.findIndex((item) => item?.id === id)
      if (index < 0) throw new HttpError(404, 'unknown_script', `未知脚本：${id}`)
      const existing = raw.scripts[index]
      let preparedPatch = { ...patch }
      if (patch.path || patch.argv) {
        const rebuilt = await this.prepareSpec({
          name: patch.name ?? existing.name,
          path: patch.path ?? (patch.argv ? undefined : existing.file?.path),
          argv: patch.argv,
          cwd: patch.cwd ?? existing.cwd,
          params: patch.params,
          encoding: patch.encoding ?? existing.encoding,
          tags: patch.tags ?? existing.tags,
          description: patch.description ?? existing.description,
          timeoutMs: patch.timeoutMs ?? existing.timeoutMs,
        })
        preparedPatch = { ...rebuilt.raw, ...patch }
        if (!patch.path) {
          preparedPatch.file = existing.file ?? null
          if (patch.params === undefined) preparedPatch.params = existing.params
        }
        delete preparedPatch.id
        delete preparedPatch.createdAt
        delete preparedPatch.updatedAt
      }
      const merged = {
        ...existing,
        ...preparedPatch,
        id,
        source: SOURCES.has(existing.source) ? existing.source : SOURCES.has(source) ? source : existing.source,
        updatedAt: this.now(),
        createdAt: existing.createdAt ?? this.now(),
      }
      // prepareSpec 产出的 raw 会把 visibility 归一到 normal、把 archived 置 false；
      // 这里以 patch / existing 为准，避免「改 path 把 agent-only 或已归档脚本恢复成普通脚本」。
      merged.visibility = patch.visibility ?? existing.visibility
      if (merged.visibility === 'archived') merged.archivedAt = existing.archivedAt ?? merged.archivedAt ?? null
      if (merged.visibility === 'archived') {
        merged.archived = true
        merged.archivedAt = merged.archivedAt ?? this.now()
      } else {
        merged.archived = false
        merged.archivedAt = null
      }
      const { script: normalized, problems } = normalizeOrThrow(merged, index, '脚本字段非法')
      raw.scripts[index] = normalized
      return { changed: true, script: normalized, warnings: problems.map((problem) => problem.message) }
    })
    const health = await this.health(outcome.script)
    return {
      revision: outcome.revision,
      script: { ...outcome.script, file: health.file ?? outcome.script.file },
      warnings: [...new Set([...outcome.warnings, ...health.warnings])],
    }
  }

  async archive({ revision, id }) {
    return this.#setArchived({ revision, id, archived: true })
  }

  async restore({ revision, id }) {
    return this.#setArchived({ revision, id, archived: false })
  }

  async #setArchived({ revision, id, archived }) {
    if (typeof id !== 'string' || !id) throw new HttpError(400, 'invalid_params', '缺少 id')
    const outcome = await this.mutate(revision, async (raw) => {
      const index = raw.scripts.findIndex((item) => item?.id === id)
      if (index < 0) throw new HttpError(404, 'unknown_script', `未知脚本：${id}`)
      const existing = raw.scripts[index]
      const already = (existing.visibility === 'archived') === archived
      if (already) return { changed: false, script: existing }
      const merged = {
        ...existing,
        visibility: archived ? 'archived' : 'normal',
        archived,
        archivedAt: archived ? this.now() : null,
        updatedAt: this.now(),
      }
      const { script: normalized } = normalizeOrThrow(merged, index, '归档状态非法')
      raw.scripts[index] = normalized
      return { changed: true, script: normalized }
    })
    return { revision: outcome.revision, script: outcome.script }
  }

  /**
   * 把一条脚本规格补全成 manifest（不落盘）：解释器、cwd、参数推断、file 元数据。
   * @returns {Promise<{raw: object, warnings: string[]}>}
   */
  async prepareSpec(spec) {
    if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
      throw new HttpError(400, 'invalid_params', '脚本规格必须是对象')
    }
    const warnings = []
    const name = typeof spec.name === 'string' && spec.name.trim() ? spec.name.trim().slice(0, 40) : ''
    if (!name) throw new HttpError(400, 'invalid_params', 'name 不能为空')

    let command = null
    let file = null
    let inferredParams = []
    let cwd = typeof spec.cwd === 'string' && spec.cwd.trim() ? spec.cwd.trim() : ''
    if (cwd && !path.isAbsolute(cwd)) throw new HttpError(400, 'invalid_params', `cwd 必须是绝对路径：${cwd}`)

    if (spec.path !== undefined && spec.path !== null && spec.path !== '') {
      if (typeof spec.path !== 'string') throw new HttpError(400, 'invalid_params', 'path 必须是字符串')
      const base = cwd || process.cwd()
      const filePath = path.isAbsolute(spec.path) ? spec.path : path.resolve(base, spec.path)
      if (!path.isAbsolute(spec.path)) warnings.push(`path 已解析为绝对路径：${filePath}`)
      command = commandForPath(filePath)
      if (!command) {
        throw new HttpError(400, 'invalid_params', `不支持的脚本扩展名：${path.extname(filePath) || '无'}；请直接给 argv`)
      }
      const inferred = await inferFromFile(filePath, { readFileImpl: this.readFileImpl, statImpl: this.statImpl })
      warnings.push(...inferred.warnings)
      inferredParams = inferred.params
      if (inferred.size !== null) file = { path: filePath, mtimeMs: inferred.mtimeMs, size: inferred.size }
      if (!cwd) cwd = path.dirname(filePath)
    } else if (Array.isArray(spec.argv) && spec.argv.length > 0) {
      if (!spec.argv.every((item) => typeof item === 'string' && item.length > 0)) {
        throw new HttpError(400, 'invalid_params', 'argv 必须是非空字符串数组')
      }
      command = [...spec.argv]
      if (!cwd) {
        cwd = process.cwd()
        warnings.push(`未指定 cwd，使用宿主进程目录：${cwd}`)
      }
    } else {
      throw new HttpError(400, 'invalid_params', 'path 与 argv 至少给一个')
    }

    if (Array.isArray(command) && isBareCommand(command[0]) && typeof this.resolveExecutable === 'function') {
      let resolvedByHost = true
      try {
        await this.resolveExecutable(command[0])
      } catch {
        resolvedByHost = false
      }
      if (!resolvedByHost) {
        const absolute = await findOnPath(command[0], this.statImpl)
        if (absolute) {
          warnings.push(`宿主的子进程环境解析不到「${command[0]}」，已改写为绝对路径：${absolute}`)
          command = [absolute, ...command.slice(1)]
        }
      }
    }

    const params = Array.isArray(spec.params) ? spec.params : inferredParams
    const raw = {
      name,
      description: typeof spec.description === 'string' ? spec.description.trim() : undefined,
      command,
      cwd,
      params,
      encoding: spec.encoding ?? 'auto',
      timeoutMs: spec.timeoutMs,
      tags: Array.isArray(spec.tags) ? spec.tags : [],
      visibility: spec.visibility ?? 'normal',
      source: SOURCES.has(spec.source) ? spec.source : 'agent',
      file,
      createdAt: this.now(),
      updatedAt: this.now(),
    }
    return { raw, warnings }
  }

  /** Agent 的 script_add：自动生成或校验 id，一条一条写。 */
  async addFromAgent(spec) {
    const prepared = await this.prepareSpec(spec)
    if (spec.id !== undefined) {
      if (typeof spec.id !== 'string' || !SCRIPT_ID_RE.test(spec.id)) {
        throw new HttpError(400, 'invalid_params', `id 需匹配 ^[a-z0-9][a-z0-9-]{1,48}$：${String(spec.id)}`)
      }
    }
    const outcome = await this.mutate(null, async (raw) => {
      let id
      if (spec.id !== undefined) {
        id = spec.id
        if (raw.scripts.some((item) => item?.id === id)) {
          throw new HttpError(409, 'id_taken', `脚本 id 已存在：${id}`)
        }
      } else {
        id = allocateId(prepared.raw.name, idsOf(raw), shortHash)
      }
      const candidate = { ...prepared.raw, id }
      const { script: normalized, problems } = normalizeOrThrow(candidate, raw.scripts.length, '入库失败')
      raw.scripts.push(normalized)
      return {
        changed: true,
        script: normalized,
        warnings: [...new Set([...prepared.warnings, ...problems.map((problem) => problem.message)])],
      }
    })
    const health = await this.health(outcome.script)
    return {
      revision: outcome.revision,
      script: { ...outcome.script, file: health.file ?? outcome.script.file },
      warnings: [...new Set([...outcome.warnings, ...health.warnings])],
    }
  }

  /** 工作区导入：批量入库，已入库的同一路径跳过。 */
  async addMany({ revision, items }) {
    if (!Array.isArray(items) || items.length === 0) throw new HttpError(400, 'invalid_params', 'items 不能为空')
    if (items.length > 100) throw new HttpError(400, 'invalid_params', '一次最多入库 100 个脚本')
    const prepared = []
    const skipped = []
    for (const item of items) {
      if (!item || typeof item !== 'object') continue
      try {
        const result = await this.prepareSpec({
          name: item.name || suggestName(String(item.path ?? 'script')),
          path: item.path,
          cwd: item.cwd,
          tags: item.tags,
          description: item.description,
          params: item.params,
          encoding: item.encoding,
          source: 'import',
        })
        prepared.push(result)
      } catch (error) {
        skipped.push({ path: item.path ?? null, reason: error instanceof Error ? error.message : String(error) })
      }
    }
    const outcome = await this.mutate(revision, async (raw) => {
      const existing = new Set(raw.scripts.map((script) => (script?.file?.path ? pathKey(script.file.path) : null)).filter(Boolean))
      const ids = idsOf(raw)
      const added = []
      for (const entry of prepared) {
        const key = entry.raw.file ? pathKey(entry.raw.file.path) : null
        if (key && existing.has(key)) {
          skipped.push({ path: entry.raw.file.path, reason: '该文件已在脚本库中' })
          continue
        }
        const id = allocateId(entry.raw.name, ids, shortHash)
        ids.add(id)
        const candidate = { ...entry.raw, id }
        try {
          const { script: normalized } = normalizeOrThrow(candidate, raw.scripts.length, '入库失败')
          raw.scripts.push(normalized)
          if (key) existing.add(key)
          added.push({ script: normalized, warnings: entry.warnings })
        } catch (error) {
          skipped.push({ path: entry.raw.file?.path ?? null, reason: error instanceof Error ? error.message : String(error) })
        }
      }
      return { changed: added.length > 0, added, skipped }
    })
    return { revision: outcome.revision, added: outcome.added, skipped: outcome.skipped ?? skipped }
  }
}
