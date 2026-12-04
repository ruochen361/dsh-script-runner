/**
 * registry.json 的读取与归一化。
 *
 * 加载必须容错：一个脚本写坏了只跳过它自己，页面照常显示其余脚本；
 * 只有顶层版本不认识时才整份不加载。M1 只读；写入留给 M2 的 save。
 */

import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { normalizeParam } from './argv.mjs'

export const REGISTRY_VERSION = 1
export const SCRIPT_ID_RE = /^[a-z0-9][a-z0-9-]{1,48}$/
export const ENCODINGS = new Set(['auto', 'utf8', 'gbk', 'big5'])
export const VISIBILITIES = new Set(['normal', 'agent-only', 'archived'])

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

function clampTimeout(value, problems, id) {
  const fallback = 300000
  if (value === undefined) return fallback
  const number = Number(value)
  if (!Number.isFinite(number)) {
    problems.push({ id, message: `timeoutMs 非法，按默认值 ${fallback} 处理` })
    return fallback
  }
  const clamped = Math.min(Math.max(Math.round(number), 1000), 3600000)
  if (clamped !== number) problems.push({ id, message: `timeoutMs 已收敛到 ${clamped}` })
  return clamped
}

function normalizeEnv(raw, problems, id) {
  if (raw === undefined) return {}
  if (!isObject(raw)) {
    problems.push({ id, message: 'env 必须是对象' })
    return {}
  }
  const env = {}
  for (const [key, value] of Object.entries(raw)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      problems.push({ id, message: `env 键名非法：${key}` })
      continue
    }
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
      problems.push({ id, message: `env ${key} 的值必须是字符串` })
      continue
    }
    env[key] = String(value)
  }
  return env
}

function normalizeFile(raw, problems, id) {
  if (raw === undefined || raw === null) return null
  if (!isObject(raw) || typeof raw.path !== 'string' || !raw.path) {
    problems.push({ id, message: 'file 必须是 {path, mtimeMs, size}' })
    return null
  }
  return {
    path: raw.path,
    mtimeMs: Number.isFinite(raw.mtimeMs) ? raw.mtimeMs : null,
    size: Number.isFinite(raw.size) ? raw.size : null,
  }
}

/**
 * 归一化单个脚本。返回 {script: null} 表示该项坏到不可用。
 * @param {unknown} raw
 * @param {number} index 用于 problem 的定位
 * @param {Map<string, number>} [seenIds]
 */
export function normalizeScript(raw, index = 0, seenIds = new Map()) {
  const problems = []
  const fallbackId = `#${index}`
  if (!isObject(raw)) return { script: null, problems: [{ id: fallbackId, message: '脚本项必须是对象' }] }

  const id = typeof raw.id === 'string' ? raw.id.trim() : ''
  if (!SCRIPT_ID_RE.test(id)) {
    return { script: null, problems: [{ id: id || fallbackId, message: 'id 需匹配 ^[a-z0-9][a-z0-9-]{1,48}$' }] }
  }
  if (seenIds.has(id)) {
    return { script: null, problems: [{ id, message: `id 重复（第一次出现在第 ${seenIds.get(id) + 1} 项）` }] }
  }
  seenIds.set(id, index)

  const name = typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id
  if (name.length > 40) problems.push({ id, message: 'name 超过 40 字，已截断' })

  if (!Array.isArray(raw.command) || raw.command.length === 0 || !raw.command.every((item) => typeof item === 'string' && item.length > 0)) {
    return { script: null, problems: [{ id, message: 'command 必须是非空字符串数组' }] }
  }
  if (typeof raw.cwd !== 'string' || !raw.cwd || !path.isAbsolute(raw.cwd)) {
    return { script: null, problems: [{ id, message: 'cwd 必须是绝对路径' }] }
  }
  if (raw.params !== undefined && !Array.isArray(raw.params)) {
    return { script: null, problems: [{ id, message: 'params 必须是数组' }] }
  }

  const params = []
  const paramNames = new Set()
  for (const [paramIndex, paramRaw] of (raw.params ?? []).entries()) {
    const { param, problems: paramProblems } = normalizeParam(paramRaw)
    for (const message of paramProblems) problems.push({ id, message })
    if (!param) continue
    if (paramNames.has(param.name)) {
      problems.push({ id, message: `参数名重复：${param.name}` })
      continue
    }
    paramNames.add(param.name)
    params.push(param)
  }

  const visibility = typeof raw.visibility === 'string' && VISIBILITIES.has(raw.visibility) ? raw.visibility : 'normal'
  if (raw.visibility !== undefined && !VISIBILITIES.has(raw.visibility)) {
    problems.push({ id, message: `visibility 非法，按 normal 处理` })
  }
  const encoding = typeof raw.encoding === 'string' && ENCODINGS.has(raw.encoding) ? raw.encoding : 'auto'
  if (raw.encoding !== undefined && !ENCODINGS.has(raw.encoding)) {
    problems.push({ id, message: `encoding 非法，按 auto 处理` })
  }

  const tags = Array.isArray(raw.tags)
    ? raw.tags.filter((tag) => typeof tag === 'string' && tag.trim()).map((tag) => tag.trim()).slice(0, 8)
    : []

  const script = {
    id,
    name: name.slice(0, 40),
    command: [...raw.command],
    cwd: raw.cwd,
    params,
    env: normalizeEnv(raw.env, problems, id),
    encoding,
    timeoutMs: clampTimeout(raw.timeoutMs, problems, id),
    tags,
    visibility,
    archived: visibility === 'archived' || raw.archived === true,
    archivedAt: typeof raw.archivedAt === 'string' ? raw.archivedAt : null,
    source: ['agent', 'import', 'manual', 'page'].includes(raw.source) ? raw.source : 'manual',
    file: normalizeFile(raw.file, problems, id),
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : null,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : null,
  }
  if (typeof raw.description === 'string' && raw.description.trim()) {
    script.description = raw.description.trim().slice(0, 200)
  }
  return { script, problems }
}

/**
 * 归一化整份 registry。
 * @returns {{version:number, revision:number, scripts:object[], problems:{id:string|null,message:string}[], fatal?:boolean}}
 */
export function normalizeRegistry(raw) {
  if (!isObject(raw)) {
    return {
      version: REGISTRY_VERSION,
      revision: 0,
      scripts: [],
      problems: [{ id: null, message: 'registry 顶层必须是对象' }],
      fatal: true,
    }
  }
  const version = raw.version === undefined ? REGISTRY_VERSION : raw.version
  if (version !== REGISTRY_VERSION) {
    return {
      version,
      revision: 0,
      scripts: [],
      problems: [{ id: null, message: `不支持的 registry 版本：${String(version)}（本插件只认 ${REGISTRY_VERSION}）` }],
      fatal: true,
    }
  }
  const revision = Number.isInteger(raw.revision) && raw.revision >= 0 ? raw.revision : 0
  const list = Array.isArray(raw.scripts) ? raw.scripts : []
  const problems = []
  if (!Array.isArray(raw.scripts)) problems.push({ id: null, message: 'scripts 不是数组，按空清单处理' })
  const scripts = []
  const seenIds = new Map()
  for (const [index, item] of list.entries()) {
    const { script, problems: itemProblems } = normalizeScript(item, index, seenIds)
    for (const problem of itemProblems) problems.push(problem)
    if (script) scripts.push(script)
  }
  return { version, revision, scripts, problems, fatal: false }
}

/** 读取 registry；按 mtime 缓存解析结果，热更新不需要重启宿主。 */
export class RegistryStore {
  constructor({ file, readFileImpl = readFile, statImpl = stat }) {
    this.file = file
    this.readFileImpl = readFileImpl
    this.statImpl = statImpl
    this.cached = null
    this.cachedMtime = null
  }

  /** 让下一次 load 重新读盘；写操作之后必须调用。 */
  invalidate() {
    this.cached = null
    this.cachedMtime = null
  }

  async load({ force = false } = {}) {
    let info = null
    try {
      info = await this.statImpl(this.file)
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    if (!force && this.cached && info && this.cachedMtime === info.mtimeMs) return this.cached
    if (!info) {
      this.cached = {
        version: REGISTRY_VERSION,
        revision: 0,
        scripts: [],
        problems: [{ id: null, message: `registry.json 不存在：${this.file}` }],
        fatal: false,
        mtimeMs: null,
      }
      this.cachedMtime = null
      return this.cached
    }
    let parsed
    try {
      parsed = JSON.parse(await this.readFileImpl(this.file, 'utf8'))
    } catch (error) {
      this.cached = {
        version: REGISTRY_VERSION,
        revision: 0,
        scripts: [],
        problems: [{ id: null, message: `registry.json 解析失败：${error instanceof Error ? error.message : String(error)}` }],
        fatal: true,
        mtimeMs: info.mtimeMs,
      }
      this.cachedMtime = info.mtimeMs
      return this.cached
    }
    this.cached = { ...normalizeRegistry(parsed), mtimeMs: info.mtimeMs }
    this.cachedMtime = info.mtimeMs
    return this.cached
  }
}
