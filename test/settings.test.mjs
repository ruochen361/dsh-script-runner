import test from 'node:test'
import assert from 'node:assert/strict'
import { DEFAULT_SETTINGS, normalizeSettings } from '../lib/settings.mjs'

test('settings: 空输入得到默认值', () => {
  const { settings, problems } = normalizeSettings(undefined)
  assert.equal(settings.enabled, true)
  assert.equal(settings.runs.maxConcurrent, 2)
  assert.deepEqual(problems, [])
  assert.equal(settings.runs.hardKillBytes, DEFAULT_SETTINGS.runs.hardKillBytes)
})

test('settings: 越界值收敛到范围内', () => {
  const { settings } = normalizeSettings({
    enabled: 'yes',
    runs: { maxConcurrent: 99, queueLimit: -5, keep: 1, maxTotalMB: 0, hardKillBytes: 1 },
    stream: { maxClients: 1000 },
    form: { rememberLast: 'no' },
  })
  assert.equal(settings.enabled, true)
  assert.equal(settings.runs.maxConcurrent, 8)
  assert.equal(settings.runs.queueLimit, 0)
  assert.equal(settings.runs.keep, 10)
  assert.equal(settings.runs.maxTotalMB, 64)
  assert.equal(settings.runs.hardKillBytes, 1024 * 1024)
  assert.equal(settings.stream.maxClients, 256)
  assert.equal(settings.form.rememberLast, true)
})

test('settings: 类型错误记录 problem 但不阻断', () => {
  const { settings, problems } = normalizeSettings({ runs: 'bad', stream: [], form: null })
  assert.equal(settings.runs.maxConcurrent, 2)
  assert.equal(problems.length, 3)
})
