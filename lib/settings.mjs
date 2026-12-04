/**
 * settings.json：只放宿主侧的运行策略，参数/脚本都不进这里。
 * 读失败、缺字段、类型不对都退回默认值，不让页面因为一个坏字段打不开。
 */

import { readFile } from 'node:fs/promises'

export const DEFAULT_SETTINGS = Object.freeze({
  enabled: true,
  runs: Object.freeze({
    maxConcurrent: 2,
    queueLimit: 8,
    hardKillBytes: 256 * 1024 * 1024,
    keep: 200,
    maxTotalMB: 1024,
  }),
  stream: Object.freeze({ maxClients: 32 }),
  form: Object.freeze({ rememberLast: true }),
})

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

function integer(raw, fallback, min, max) {
  const number = Number(raw)
  if (!Number.isFinite(number)) return fallback
  return Math.min(Math.max(Math.round(number), min), max)
}

/** 把任意输入收敛成一份完整设置。 */
export function normalizeSettings(raw) {
  const problems = []
  const source = isObject(raw) ? raw : {}
  if (raw !== undefined && !isObject(raw)) problems.push('settings 顶层必须是对象')
  const runs = isObject(source.runs) ? source.runs : {}
  const stream = isObject(source.stream) ? source.stream : {}
  const form = isObject(source.form) ? source.form : {}
  if (source.runs !== undefined && !isObject(source.runs)) problems.push('runs 必须是对象')
  if (source.stream !== undefined && !isObject(source.stream)) problems.push('stream 必须是对象')
  if (source.form !== undefined && !isObject(source.form)) problems.push('form 必须是对象')

  return {
    settings: {
      enabled: typeof source.enabled === 'boolean' ? source.enabled : DEFAULT_SETTINGS.enabled,
      runs: {
        maxConcurrent: integer(runs.maxConcurrent, DEFAULT_SETTINGS.runs.maxConcurrent, 1, 8),
        queueLimit: integer(runs.queueLimit, DEFAULT_SETTINGS.runs.queueLimit, 0, 64),
        hardKillBytes: integer(runs.hardKillBytes, DEFAULT_SETTINGS.runs.hardKillBytes, 1024 * 1024, 4 * 1024 * 1024 * 1024),
        keep: integer(runs.keep, DEFAULT_SETTINGS.runs.keep, 10, 2000),
        maxTotalMB: integer(runs.maxTotalMB, DEFAULT_SETTINGS.runs.maxTotalMB, 64, 1024 * 1024),
      },
      stream: {
        maxClients: integer(stream.maxClients, DEFAULT_SETTINGS.stream.maxClients, 1, 256),
      },
      form: {
        rememberLast: typeof form.rememberLast === 'boolean' ? form.rememberLast : DEFAULT_SETTINGS.form.rememberLast,
      },
    },
    problems,
  }
}

export async function loadSettings(file, { readFileImpl = readFile } = {}) {
  let raw
  try {
    raw = JSON.parse(await readFileImpl(file, 'utf8'))
  } catch (error) {
    if (error.code === 'ENOENT') return { ...normalizeSettings(undefined), missing: true }
    return {
      ...normalizeSettings(undefined),
      problems: [`settings.json 读取失败，按默认值运行：${error instanceof Error ? error.message : String(error)}`],
    }
  }
  return normalizeSettings(raw)
}
