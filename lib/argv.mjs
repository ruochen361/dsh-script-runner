/**
 * 参数校验与 argv 构造。
 *
 * 这是 argv 的唯一实现：页面、Agent 工具、测试都走这里。只用 argv 数组，
 * 尽量不经过 shell；不拼引号、不做转义——需要管道的脚本自己找 cmd /c。
 */

export const PARAM_TYPES = new Set(['string', 'text', 'number', 'switch', 'enum', 'date', 'path'])
export const PARAM_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/

const pad2 = (value) => String(value).padStart(2, '0')

export function localDate(date = new Date()) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

export function localDateTime(date = new Date()) {
  return `${localDate(date)}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`
}

export function isValidDate(value) {
  if (typeof value !== 'string') return false
  const match = DATE_RE.exec(value)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return false
  const probe = new Date(year, month - 1, day)
  return probe.getFullYear() === year && probe.getMonth() === month - 1 && probe.getDate() === day
}

export function isValidDateTime(value) {
  if (typeof value !== 'string') return false
  const match = DATETIME_RE.exec(value)
  if (!match) return false
  if (!isValidDate(`${match[1]}-${match[2]}-${match[3]}`)) return false
  const hour = Number(match[4])
  const minute = Number(match[5])
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59
}

function isBlank(value) {
  return value === undefined || value === null || (typeof value === 'string' && value.trim() === '')
}

/**
 * 校验单个参数声明（registry 加载时用）。
 * @returns {{param: object|null, problems: string[]}}
 */
export function normalizeParam(raw) {
  const problems = []
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { param: null, problems: ['参数声明必须是对象'] }
  }
  const name = typeof raw.name === 'string' ? raw.name : ''
  if (!PARAM_NAME_RE.test(name)) {
    return { param: null, problems: [`参数名非法：${JSON.stringify(raw.name)}`] }
  }
  const type = typeof raw.type === 'string' ? raw.type : 'string'
  if (!PARAM_TYPES.has(type)) {
    return { param: null, problems: [`参数 ${name} 的类型非法：${type}`] }
  }
  const param = { name, type }
  if (typeof raw.label === 'string' && raw.label.trim()) param.label = raw.label.trim().slice(0, 40)
  if (typeof raw.description === 'string' && raw.description.trim()) {
    param.description = raw.description.trim().slice(0, 200)
  }
  if (raw.required === true) param.required = true
  if (typeof raw.inferred === 'boolean') param.inferred = raw.inferred
  if (typeof raw.placeholder === 'string' && raw.placeholder.trim()) param.placeholder = raw.placeholder.trim().slice(0, 120)
  if (raw.default !== undefined) param.default = raw.default
  if (typeof raw.flag === 'string' && raw.flag.trim()) param.flag = raw.flag.trim()
  if (Number.isInteger(raw.position)) param.position = raw.position
  if (raw.type === 'enum') {
    const values = Array.isArray(raw.values) ? raw.values.filter((item) => typeof item === 'string') : []
    if (values.length === 0) return { param: null, problems: [`枚举参数 ${name} 缺少 values`] }
    param.values = values
    if (param.default !== undefined && !values.includes(param.default)) {
      problems.push(`枚举参数 ${name} 的默认值不在 values 中，已忽略默认值`)
      delete param.default
    }
  }
  if (type === 'number' && param.default !== undefined && param.default !== 'last') {
    const number = Number(param.default)
    if (!Number.isFinite(number)) {
      problems.push(`数字参数 ${name} 的默认值非法，已忽略`)
      delete param.default
    } else {
      param.default = number
    }
  }
  if (Number.isInteger(raw.maxLength) && raw.maxLength > 0) param.maxLength = raw.maxLength
  if (typeof raw.min === 'number' && Number.isFinite(raw.min)) param.min = raw.min
  if (typeof raw.max === 'number' && Number.isFinite(raw.max)) param.max = raw.max
  if (raw.integer === true) param.integer = true
  return { param, problems }
}

function defaultValue(param, now, lastValues) {
  const raw = param.default
  if (raw === undefined) return undefined
  if (raw === 'last') return lastValues && Object.hasOwn(lastValues, param.name) ? lastValues[param.name] : undefined
  if (param.type === 'date') {
    if (raw === 'today') return localDate(now)
    if (raw === 'now') return localDateTime(now)
  }
  return raw
}

function coerce(param, raw, now) {
  const { name, type } = param
  const fail = (message) => ({ error: { name, message } })

  if (type === 'switch') {
    if (typeof raw === 'boolean') return { value: raw }
    if (raw === 1 || raw === '1' || raw === 'true') return { value: true }
    if (raw === 0 || raw === '0' || raw === 'false') return { value: false }
    return fail(`${name} 需要布尔值`)
  }

  if (isBlank(raw)) return { blank: true }

  switch (type) {
    case 'number': {
      const number = typeof raw === 'number' ? raw : Number(String(raw).trim())
      if (!Number.isFinite(number)) return fail(`${name} 需要数字`)
      if (param.integer && !Number.isInteger(number)) return fail(`${name} 需要整数`)
      if (param.min !== undefined && number < param.min) return fail(`${name} 不能小于 ${param.min}`)
      if (param.max !== undefined && number > param.max) return fail(`${name} 不能大于 ${param.max}`)
      return { value: number }
    }
    case 'enum': {
      if (typeof raw !== 'string' || !param.values.includes(raw)) {
        return fail(`${name} 只能是 ${param.values.join(' / ')} 之一`)
      }
      return { value: raw }
    }
    case 'date': {
      if (typeof raw !== 'string') return fail(`${name} 需要日期字符串`)
      const text = raw === 'today' ? localDate(now) : raw === 'now' ? localDateTime(now) : raw
      if (!isValidDate(text) && !isValidDateTime(text)) {
        return fail(`${name} 需要 YYYY-MM-DD 或 YYYY-MM-DDTHH:mm`)
      }
      return { value: text }
    }
    case 'path': {
      if (typeof raw !== 'string') return fail(`${name} 需要路径字符串`)
      if (raw.includes('\u0000')) return fail(`${name} 含非法字符`)
      return { value: raw }
    }
    case 'text': {
      if (typeof raw !== 'string') return fail(`${name} 需要字符串`)
      const limit = param.maxLength ?? 65536
      if (raw.length > limit) return fail(`${name} 超过最大长度 ${limit}`)
      return { value: raw }
    }
    default: {
      if (typeof raw !== 'string') return fail(`${name} 需要字符串`)
      const limit = param.maxLength ?? 4096
      if (raw.length > limit) return fail(`${name} 超过最大长度 ${limit}`)
      return { value: raw }
    }
  }
}

/**
 * 把请求里的 values 解析成最终参数值；缺省值、必填、类型都在这里收口。
 *
 * @param {object} script 已归一化的脚本
 * @param {object} input 请求里的 values（未知键忽略）
 * @param {{now?: Date, lastValues?: object}} [options]
 * @returns {{values: object, errors: {name: string, message: string}[]}}
 */
export function resolveValues(script, input, options = {}) {
  const now = options.now ?? new Date()
  const lastValues = options.lastValues ?? null
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {}
  const values = {}
  const errors = []

  for (const param of script.params ?? []) {
    const provided = Object.hasOwn(source, param.name) ? source[param.name] : undefined
    const raw = provided === undefined ? defaultValue(param, now, lastValues) : provided
    if (param.type === 'switch') {
      const result = coerce(param, raw === undefined ? false : raw, now)
      if (result.error) errors.push(result.error)
      else values[param.name] = result.value
      continue
    }
    if (isBlank(raw)) {
      if (param.required) errors.push({ name: param.name, message: `缺少必填参数 ${param.name}` })
      continue
    }
    const result = coerce(param, raw, now)
    if (result.error) errors.push(result.error)
    else values[param.name] = result.value
  }
  return { values, errors }
}

function toArg(value, type) {
  if (typeof value === 'boolean') return value ? 'true' : 'false'
  if (type === 'number') return String(value)
  return String(value)
}

/**
 * 按声明顺序构造 argv：可选项空值跳过，switch 用 flag，其余用 flag+值或位置参数。
 * @param {object} script 已归一化的脚本
 * @param {object} values resolveValues 的结果
 * @returns {string[]}
 */
export function buildArgv(script, values) {
  const argv = [...script.command]
  const positional = []
  for (const param of script.params ?? []) {
    const value = values[param.name]
    if (value === undefined || value === null || value === '') continue
    if (param.type === 'switch') {
      if (value === true) argv.push(param.flag || `--${param.name}`)
      continue
    }
    if (param.flag) {
      argv.push(param.flag, toArg(value, param.type))
    } else {
      positional.push({
        value: toArg(value, param.type),
        order: Number.isInteger(param.position) ? param.position : 999,
      })
    }
  }
  positional.sort((a, b) => a.order - b.order)
  for (const item of positional) argv.push(item.value)
  return argv
}
