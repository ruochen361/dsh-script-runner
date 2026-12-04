/**
 * 工作区导入扫描：只做只读发现，入库由 catalog 负责。
 *
 * 防环与越界：realpath 去重、只收根目录后代、候选上限、单文件 >1MB 不做推断。
 */

import path from 'node:path'
import { readdir, realpath, stat } from 'node:fs/promises'
import { HttpError } from './http.mjs'
import { SCRIPT_EXTENSIONS, commandForPath, extensionOf, inferFromFile, suggestName } from './infer.mjs'

export const DEFAULT_DEPTH = 3
export const MAX_CANDIDATES = 500
export const SKIP_DIRS = new Set(['node_modules', '.git', '.hg', '.svn', 'venv', '.venv', 'env', '__pycache__'])

function isInside(root, target) {
  const relative = path.relative(root, target)
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
}

function shouldSkipDir(name) {
  return SKIP_DIRS.has(name) || name.startsWith('.')
}

/**
 * 扫描目录下的可入库脚本。
 * @param {{dir: string, depth?: number, maxCandidates?: number, limitDepth?: boolean}} options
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
  const candidates = []
  let truncated = false

  while (queue.length > 0 && !truncated) {
    const current = queue.shift()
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
      const ext = extensionOf(entry.name)
      if (!SCRIPT_EXTENSIONS.has(ext)) continue
      if (candidates.length >= limit) {
        truncated = true
        break
      }
      const inferred = await inferFromFile(full)
      candidates.push({
        path: full,
        name: suggestName(full),
        cwd: path.dirname(full),
        command: commandForPath(full),
        params: inferred.params,
        tags: [],
        size: inferred.size,
        mtimeMs: inferred.mtimeMs,
        warnings: inferred.warnings,
      })
    }
  }
  return { dir: root, depth: maxDepth, candidates, truncated }
}
