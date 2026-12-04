/**
 * 参数推断与入库辅助。
 *
 * 铁律：认不出的一个都不生成，绝不猜 flag。推断结果带 `inferred: true`，
 * 用户确认保存后置 false。
 */

import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'

export const MAX_INFER_BYTES = 1024 * 1024
export const MAX_INFERRED_PARAMS = 50

/** 扩展名 → 命令前缀。`.cmd/.bat` 走 `cmd /c`，其余直接调解释器。 */
export const INTERPRETERS = new Map([
  ['.ps1', ['pwsh', '-NoProfile', '-NonInteractive', '-File']],
  ['.py', ['python']],
  ['.sh', ['bash']],
  ['.cmd', ['cmd', '/c']],
  ['.bat', ['cmd', '/c']],
])

export const SCRIPT_EXTENSIONS = new Set(INTERPRETERS.keys())

export function extensionOf(file) {
  return path.extname(file).toLowerCase()
}

export function commandForPath(file) {
  const interpreter = INTERPRETERS.get(extensionOf(file))
  if (!interpreter) return null
  return [...interpreter, file]
}

export function suggestName(file) {
  return path.basename(file, path.extname(file)).slice(0, 40) || 'script'
}

/** 只保留 [a-z0-9-]，折叠空白与符号；空串留给 hash 兜底。 */
export function slugify(name) {
  return String(name ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48)
}

/**
 * 生成合法 id：slug 为空用 `s-<hash8>`；单字符补尾；撞车追加 `-2`、`-3`。
 * @param {string} name
 * @param {Set<string>|string[]} taken
 * @param {(text: string) => string} [hash]
 */
export function allocateId(name, taken, hash) {
  const used = taken instanceof Set ? taken : new Set(taken ?? [])
  let base = slugify(name)
  if (!base) base = `s-${hash ? hash(String(name)) : 'script'}`
  if (base.length < 2) base = `${base}0`
  if (!used.has(base)) return base
  for (let index = 2; index < 1000; index += 1) {
    const suffix = `-${index}`
    const candidate = `${base.slice(0, 48 - suffix.length)}${suffix}`
    if (!used.has(candidate)) return candidate
  }
  throw new Error('无法生成不重复的脚本 id')
}

/** 从任意文本里取 `hash8`；测试可注入。 */
export function shortHash(text) {
  // 不依赖 node:crypto，保持纯逻辑可测。
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    h1 = Math.imul(h1 ^ code, 16777619) >>> 0
    h2 = Math.imul(h2 + code, 2246822519) >>> 0
  }
  return (h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0')).slice(0, 8)
}

/** 提取从 `openIndex` 处左括号开始的一对括号内部文本；返回 {inner, end}。 */
export function extractBalanced(text, openIndex, open = '(', close = ')') {
  if (text[openIndex] !== open) return null
  let depth = 0
  let quote = null
  for (let index = openIndex; index < text.length; index += 1) {
    const char = text[index]
    if (quote) {
      if (char === '\\' && quote !== "'") {
        index += 1
        continue
      }
      if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === "'" || char === '`') {
      quote = char
      continue
    }
    if (char === open) depth += 1
    else if (char === close) {
      depth -= 1
      if (depth === 0) return { inner: text.slice(openIndex + 1, index), end: index }
    }
  }
  return null
}

/** 按顶层分隔符切分（忽略括号与引号内部）。 */
export function splitTopLevel(text, separator = ',') {
  const parts = []
  let depth = 0
  let quote = null
  let start = 0
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (quote) {
      if (char === '\\' && quote !== "'") {
        index += 1
        continue
      }
      if (char === quote) quote = null
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char === '(' || char === '[' || char === '{') depth += 1
    else if (char === ')' || char === ']' || char === '}') depth -= 1
    else if (char === separator && depth === 0) {
      parts.push(text.slice(start, index))
      start = index + 1
    }
  }
  parts.push(text.slice(start))
  return parts
}

function parseQuotedList(text) {
  const values = []
  const regex = /(['"])(.*?)\1/g
  let match
  while ((match = regex.exec(text)) !== null) values.push(match[2])
  return values
}

/** 解析 PowerShell 的 param(...) 块。 */
export function inferPowerShellParams(text) {
  const cleaned = text.replace(/<#[\s\S]*?#>/g, '').replace(/(^|[^`])#[^\n]*/g, '$1')
  const match = /\bparam\s*\(/i.exec(cleaned)
  if (!match) return []
  const openIndex = cleaned.indexOf('(', match.index)
  const block = extractBalanced(cleaned, openIndex)
  if (!block) return []
  const params = []
  for (const item of splitTopLevel(block.inner, ',')) {
    const trimmed = item.trim()
    if (!trimmed) continue
    const withoutAttributes = trimmed.replace(/\[[^\]]*\]/g, '')
    const nameMatch = /\$([A-Za-z_][A-Za-z0-9_]*)/.exec(withoutAttributes)
    if (!nameMatch) continue
    const name = nameMatch[1]
    const typeMatch = /\[\s*(string|int|long|double|decimal|float|switch|bool|boolean)\s*\]/i.exec(trimmed)
    if (!typeMatch) continue
    const typeName = typeMatch[1].toLowerCase()
    let type = 'string'
    if (typeName === 'switch') type = 'switch'
    else if (['int', 'long', 'double', 'decimal', 'float'].includes(typeName)) type = 'number'
    else if (typeName === 'bool' || typeName === 'boolean') continue
    const param = { name, type, flag: `-${name}`, inferred: true }
    const validate = /\[\s*ValidateSet\s*\(([^)]*)\)\s*\]/i.exec(trimmed)
    if (validate) {
      const values = parseQuotedList(validate[1])
      if (values.length > 0) {
        param.type = 'enum'
        param.values = values
      }
    }
    if (/Mandatory\s*=\s*\$?true/i.test(trimmed)) param.required = true
    const defaultMatch = /=\s*(.+)$/s.exec(withoutAttributes)
    if (defaultMatch) {
      const literal = parseLiteral(defaultMatch[1].trim())
      if (literal !== undefined) param.default = literal
    }
    params.push(param)
    if (params.length >= MAX_INFERRED_PARAMS) break
  }
  return params
}

function parseLiteral(text) {
  const value = text.trim().replace(/[,;]$/, '')
  if (!value) return undefined
  if (value === '$true' || value === 'True' || value === 'true') return true
  if (value === '$false' || value === 'False' || value === 'false') return false
  if (value === '$null' || value === 'None' || value === 'null') return undefined
  const quoted = /^(['"])([\s\S]*?)\1$/.exec(value)
  if (quoted) return quoted[2]
  if (/^-?\d+(\.\d+)?$/.test(value)) return Number(value)
  return undefined
}

function kwargsOf(text) {
  const kwargs = {}
  for (const chunk of splitTopLevel(text)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*([\s\S]*)$/.exec(chunk)
    if (!match) continue
    kwargs[match[1]] = match[2].trim()
  }
  return kwargs
}

function pythonArgsOf(text) {
  const args = []
  const seen = new Set()
  for (const chunk of splitTopLevel(text)) {
    const trimmed = chunk.trim()
    if (!trimmed) continue
    const quoted = /^(['"])([\s\S]*?)\1$/.exec(trimmed)
    if (quoted) args.push(quoted[2])
    else if (/^-{1,2}[A-Za-z0-9_-]+$/.test(trimmed)) args.push(trimmed)
    void seen
  }
  return args
}

function pythonParam(name, flags = [], kwargs = {}, positional = false) {
  const param = { name, type: 'string', inferred: true }
  const flag = flags.find((item) => item.startsWith('--')) ?? flags[0]
  if (flag && !positional) param.flag = flag
  const action = kwargs.action
  if (action && /store_true/.test(action)) param.type = 'switch'
  const type = kwargs.type
  if (type && /\b(int|float)\b/.test(type)) param.type = param.type === 'switch' ? 'switch' : 'number'
  if (kwargs.choices) {
    const values = parseQuotedList(kwargs.choices)
    if (values.length > 0) {
      param.type = 'enum'
      param.values = values
    }
  }
  if (/True/.test(kwargs.required ?? '')) param.required = true
  if (kwargs.default !== undefined) {
    const literal = parseLiteral(kwargs.default)
    if (literal !== undefined) param.default = literal
  }
  if (kwargs.help) {
    const help = parseLiteral(kwargs.help)
    if (typeof help === 'string' && help.trim()) param.description = help.trim().slice(0, 200)
  }
  return param
}

/** 解析 Python argparse 的 add_argument。 */
export function inferArgparseParams(text) {
  const params = []
  let position = 0
  const regex = /\badd_argument\s*\(/g
  let match
  while ((match = regex.exec(text)) !== null && params.length < MAX_INFERRED_PARAMS) {
    const openIndex = text.indexOf('(', match.index)
    const block = extractBalanced(text, openIndex)
    if (!block) continue
    const args = pythonArgsOf(splitTopLevel(block.inner).filter((chunk) => !chunk.includes('=')).join(','))
    const options = kwargsOf(block.inner)
    const positional = args.length > 0 && !args[0].startsWith('-')
    if (positional) {
      const name = args[0].replace(/[^A-Za-z0-9_]/g, '_')
      if (!name) continue
      const param = pythonParam(name, args, options, true)
      param.position = position
      position += 1
      params.push(param)
      continue
    }
    const long = args.find((item) => item.startsWith('--'))
    if (!long) continue
    const name = long.replace(/^-+/, '').replace(/-/g, '_')
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue
    params.push(pythonParam(name, args, options, false))
  }
  return params
}

/** 解析 click.option / click.argument 装饰器。 */
export function inferClickParams(text) {
  const params = []
  let position = 0
  const optionRegex = /@click\.option\s*\(/g
  let match
  while ((match = optionRegex.exec(text)) !== null && params.length < MAX_INFERRED_PARAMS) {
    const block = extractBalanced(text, text.indexOf('(', match.index))
    if (!block) continue
    const options = kwargsOf(block.inner)
    const args = pythonArgsOf(splitTopLevel(block.inner).filter((chunk) => !chunk.includes('=')).join(','))
    const long = args.find((item) => item.startsWith('--'))
    if (!long) continue
    const name = long.replace(/^-+/, '').replace(/-/g, '_')
    const param = pythonParam(name, [long], { ...options, action: options.is_flag ? 'store_true' : options.action }, false)
    param.flag = long
    params.push(param)
  }
  const argumentRegex = /@click\.argument\s*\(/g
  while ((match = argumentRegex.exec(text)) !== null && params.length < MAX_INFERRED_PARAMS) {
    const block = extractBalanced(text, text.indexOf('(', match.index))
    if (!block) continue
    const args = pythonArgsOf(splitTopLevel(block.inner).filter((chunk) => !chunk.includes('=')).join(','))
    if (args.length === 0) continue
    const name = args[0].replace(/[^A-Za-z0-9_]/g, '_')
    if (!name) continue
    const param = pythonParam(name, [], kwargsOf(block.inner), true)
    param.position = position
    position += 1
    params.push(param)
  }
  return params
}

/** 只认 getopts "ab:c"：字母一个参数，带冒号的记 required。 */
export function inferGetoptsParams(text) {
  const match = /\bgetopts\s+["']([A-Za-z:]+)["']/.exec(text)
  if (!match) return []
  const params = []
  for (const char of match[1]) {
    if (char === ':') {
      if (params.length > 0) params[params.length - 1].required = true
      continue
    }
    params.push({ name: char, type: 'string', flag: `-${char}`, inferred: true })
    if (params.length >= MAX_INFERRED_PARAMS) break
  }
  return params
}

/**
 * 按 extension 选推断器。
 * @returns {{params: object[], inferred: boolean, reason?: string}}
 */
export function inferParamsFromText(text, extension) {
  const ext = String(extension ?? '').toLowerCase()
  let params = []
  if (ext === '.ps1') params = inferPowerShellParams(text)
  else if (ext === '.py') params = inferArgparseParams(text).length > 0 ? inferArgparseParams(text) : inferClickParams(text)
  else if (ext === '.sh') params = inferGetoptsParams(text)
  else return { params: [], inferred: false, reason: `不支持推断 ${ext || '未知'} 脚本的参数` }
  const unique = []
  const names = new Set()
  for (const param of params) {
    if (names.has(param.name)) continue
    names.add(param.name)
    unique.push(param)
  }
  return { params: unique.slice(0, MAX_INFERRED_PARAMS), inferred: unique.length > 0 }
}

/**
 * 读文件并推断；文件过大或不是支持的扩展名时只留 path。
 * @returns {Promise<{params: object[], warnings: string[], size: number|null, mtimeMs: number|null}>}
 */
export async function inferFromFile(file, { readFileImpl = readFile, statImpl = stat, maxBytes = MAX_INFER_BYTES } = {}) {
  const warnings = []
  let info = null
  try {
    info = await statImpl(file)
  } catch {
    return { params: [], warnings: [`文件不存在：${file}`], size: null, mtimeMs: null }
  }
  if (!info.isFile()) return { params: [], warnings: [`不是文件：${file}`], size: info.size, mtimeMs: info.mtimeMs }
  const ext = extensionOf(file)
  if (!SCRIPT_EXTENSIONS.has(ext)) {
    return { params: [], warnings: [`不支持的脚本扩展名：${ext || '无'}`], size: info.size, mtimeMs: info.mtimeMs }
  }
  if (info.size > maxBytes) {
    return {
      params: [],
      warnings: [`文件 ${info.size} 字节，超过 ${maxBytes}，未做参数推断`],
      size: info.size,
      mtimeMs: info.mtimeMs,
    }
  }
  let text = ''
  try {
    text = await readFileImpl(file, 'utf8')
  } catch (error) {
    return { params: [], warnings: [`读取文件失败：${error.message}`], size: info.size, mtimeMs: info.mtimeMs }
  }
  const result = inferParamsFromText(text, ext)
  if (!result.inferred && result.reason) warnings.push(result.reason)
  return { params: result.params, warnings, size: info.size, mtimeMs: info.mtimeMs, text }
}
