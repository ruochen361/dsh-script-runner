/**
 * 工作区导入扫描：只做只读发现，入库由 catalog 负责。
 *
 * 防环与越界：realpath 去重、只收根目录后代、候选上限、单文件 >1MB 不做推断。
 */

import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { readdir, realpath, stat } from 'node:fs/promises'
import { HttpError } from './http.mjs'
import { SCRIPT_EXTENSIONS, commandForPath, extensionOf, inferFromFile, suggestName } from './infer.mjs'

export const DEFAULT_DEPTH = 3
export const MAX_CANDIDATES = 500
export const INFER_CONCURRENCY = 8
export const SKIP_DIRS = new Set(['node_modules', '.git', '.hg', '.svn', 'venv', '.venv', 'env', '__pycache__'])

async function mapLimit(items, limit, worker) {
  const results = new Array(items.length)
  let cursor = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor
      cursor += 1
      if (index >= items.length) return
      results[index] = await worker(items[index], index)
    }
  })
  await Promise.all(workers)
  return results
}

/**
 * 一次扫描结果的短期快照：/import/add 只能登记本次扫描出现过的路径，
 * 防止页面（或被 XSS 的同源请求）绕过扫描直接登记任意脚本。
 * @param {{ttlMs?: number, maxEntries?: number, now?: () => number}} [options]
 */
export function createScanStore({ ttlMs = 10 * 60 * 1000, maxEntries = 5, now = Date.now } = {}) {
  const entries = new Map()

  return {
    put(paths) {
      const scanId = randomUUID()
      entries.set(scanId, { paths: new Set(paths), expiresAt: now() + ttlMs })
      while (entries.size > maxEntries) {
        entries.delete(entries.keys().next().value)
      }
      return scanId
    },
    get(scanId) {
      if (typeof scanId !== 'string' || !scanId) return null
      const entry = entries.get(scanId)
      if (!entry) return null
      if (entry.expiresAt <= now()) {
        entries.delete(scanId)
        return null
      }
      return entry.paths
    },
    get size() {
      return entries.size
    },
  }
}

function isInside(root, target) {
  const relative = path.relative(root, target)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

function shouldSkipDir(name) {
  return SKIP_DIRS.has(name) || name.startsWith('.')
}

/**
 * 扫描目录下的可入库脚本。
 * @param {{dir: string, depth?: number, maxCandidates?: number}} options
 */
export async function scanWorkspace({ dir, depth = DEFAULT_DEPTH, maxCandidates = MAX_CANDIDATES } = {}) {
  if (typeof dir !== 'string' || !dir.trim()) throw new HttpError(400, 'invalid_params', '缺少要扫描的目录')
  const rawDir = path.resolve(dir)
  let info
  try {
    info = await stat(rawDir)
  } catch {
    throw new HttpError(400, 'bad_cwd', `目录不存在：${rawDir}`)
  }
  if (!info.isDirectory()) throw new HttpError(400, 'bad_cwd', `不是目录：${rawDir}`)
  const root = await realpath(rawDir)
  const maxDepth = Math.min(Math.max(Number.isInteger(depth) ? depth : DEFAULT_DEPTH, 0), 8)
  const limit = Math.min(Math.max(Number.isInteger(maxCandidates) ? maxCandidates : MAX_CANDIDATES, 1), MAX_CANDIDATES)
  const visited = new Set([root])
  const queue = [{ dir: root, level: 0 }]
  const files = []
  let truncated = false

  // 用游标遍历队列，避免 queue.shift() 的 O(n²)。
  for (let cursor = 0; cursor < queue.length && !truncated; cursor += 1) {
    const current = queue[cursor]
    let entries
    try {
      entries = await readdir(current.dir, { withFileTypes: true })
    } catch {
      continue
    }
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      const full = path.join(current.dir, entry.name)
      if (entry.isDirectory()) {
        if (current.level >= maxDepth) continue
        if (shouldSkipDir(entry.name)) continue
        let real
        try {
          real = await realpath(full)
        } catch {
          continue
        }
        if (!isInside(root, real) || visited.has(real)) continue
        visited.add(real)
        queue.push({ dir: real, level: current.level + 1 })
        continue
      }
      if (!entry.isFile()) continue
      if (!SCRIPT_EXTENSIONS.has(extensionOf(entry.name))) continue
      if (files.length >= limit) {
        truncated = true
        break
      }
      files.push(full)
    }
  }

  // 读文件/推断参数是最慢的一段，限并发跑；结果按原顺序回填。
  const inferred = await mapLimit(files, INFER_CONCURRENCY, (file) => inferFromFile(file))
  const candidates = files.map((full, index) => ({
    path: full,
    name: suggestName(full),
    cwd: path.dirname(full),
    command: commandForPath(full),
    params: inferred[index].params,
    tags: [],
    size: inferred[index].size,
    mtimeMs: inferred[index].mtimeMs,
    warnings: inferred[index].warnings,
  }))
  return { dir: root, depth: maxDepth, candidates, truncated }
}
