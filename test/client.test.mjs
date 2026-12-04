import test from 'node:test'
import assert from 'node:assert/strict'

let mod = null

globalThis.window = {
  __ModuleLoader__: {
    load({ factory }) {
      const React = {
        createElement() {},
        useState() {},
        useEffect() {},
        useCallback() {},
        useMemo() {},
        useRef() {},
        Fragment: 'fragment',
      }
      mod = factory((name) => (name === 'react' ? React : {}))
    },
  },
}

await import('../client.js')

const SCRIPT = {
  id: 'demo',
  params: [
    { name: 'name', type: 'string', required: true, maxLength: 8 },
    { name: 'count', type: 'number', integer: true, min: 1, max: 5, default: 2 },
    { name: 'mode', type: 'enum', values: ['fast', 'slow'], default: 'fast' },
    { name: 'when', type: 'date', default: 'today' },
    { name: 'note', type: 'text', maxLength: 3 },
    { name: 'verbose', type: 'switch' },
    { name: 'target', type: 'path' },
  ],
  lastValues: { name: '上次', count: 4, verbose: true },
}

test('表单: 预填默认值与上次值，记住上次值可关', () => {
  assert.deepEqual(mod.__test.initialValues(SCRIPT), { count: 4, mode: 'fast', name: '上次', verbose: true })
  assert.deepEqual(mod.__test.initialValues(SCRIPT, false), { count: 2, mode: 'fast' })
})

test('表单: 必填、数字边界、枚举、日期、长度与路径校验', () => {
  const { validateValues } = mod.__test
  assert.deepEqual(validateValues(SCRIPT, {}), { name: '必填' })

  const base = { name: 'abc', count: 2, mode: 'fast', when: '2026-12-04', note: 'x', verbose: false, target: 'C:\\a.txt' }
  assert.deepEqual(validateValues(SCRIPT, base), {})

  assert.equal(validateValues(SCRIPT, { ...base, count: '2.5' }).count, '需要整数')
  assert.equal(validateValues(SCRIPT, { ...base, count: 9 }).count, '不能大于 5')
  assert.equal(validateValues(SCRIPT, { ...base, count: 0 }).count, '不能小于 1')
  assert.equal(validateValues(SCRIPT, { ...base, count: 'x' }).count, '需要数字')
  assert.equal(validateValues(SCRIPT, { ...base, mode: 'other' }).mode, '不在可选项里')
  assert.equal(validateValues(SCRIPT, { ...base, when: '2026-02-30' }).when, '需要 YYYY-MM-DD')
  assert.equal(validateValues(SCRIPT, { ...base, note: 'abcd' }).note, '超过 3 字')
  assert.equal(validateValues(SCRIPT, { ...base, target: 'a\u0000b' }).target, '含非法字符')
  assert.equal(validateValues(SCRIPT, { ...base, name: '123456789' }).name, '超过 8 字')
})

test('表单: 提交时做类型转换、空值跳过', () => {
  const { collectValues } = mod.__test
  assert.deepEqual(
    collectValues(SCRIPT, { name: 'hi', count: '3', mode: 'slow', when: '', note: '  ', verbose: false }),
    { name: 'hi', count: 3, mode: 'slow', verbose: false },
  )
})

test('表单: 日期只接受真实存在的日期与时间', () => {
  const { isDateText } = mod.__test
  assert.equal(isDateText('2026-12-04'), true)
  assert.equal(isDateText('2026-02-29'), false)
  assert.equal(isDateText('2024-02-29'), true)
  assert.equal(isDateText('2026-12-04T09:30'), true)
  assert.equal(isDateText('2026-12-04T24:00'), false)
})

test('表单: 模块暴露 slot 注册与测试钩子', () => {
  assert.deepEqual(mod.inject, ['slots'])
  assert.equal(typeof mod.apply, 'function')
  assert.equal(typeof mod.__test.appendOutput, 'function')
})
