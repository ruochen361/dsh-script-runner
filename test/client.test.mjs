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

test('运行页: 窄屏断点与只读判定', () => {
  const { isNarrowWidth, isReadOnly } = mod.__test
  assert.equal(isNarrowWidth(759), true)
  assert.equal(isNarrowWidth(760), false)
  assert.equal(isNarrowWidth(1200), false)
  assert.equal(isNarrowWidth(0), false)
  assert.equal(isNarrowWidth(undefined), false)
  assert.equal(isReadOnly({ enabled: false }), true)
  assert.equal(isReadOnly({ enabled: true }), false)
  assert.equal(isReadOnly(null), false)
})

test('运行页: 键盘快捷键识别', () => {
  const { isRunShortcut, isSearchShortcut, runShortcutLabel } = mod.__test
  assert.equal(isRunShortcut({ ctrlKey: true, key: 'Enter' }), true)
  assert.equal(isRunShortcut({ metaKey: true, key: 'Enter' }), true)
  assert.equal(isRunShortcut({ ctrlKey: true, altKey: true, key: 'Enter' }), false)
  assert.equal(isRunShortcut({ key: 'Enter' }), false)
  assert.equal(isRunShortcut({ ctrlKey: true, key: 'k' }), false)

  assert.equal(isSearchShortcut({ ctrlKey: true, key: 'k' }), true)
  assert.equal(isSearchShortcut({ metaKey: true, key: 'K' }), true)
  assert.equal(isSearchShortcut({ ctrlKey: true, shiftKey: true, key: 'k' }), true)
  assert.equal(isSearchShortcut({ ctrlKey: true, altKey: true, key: 'k' }), false)
  assert.equal(isSearchShortcut({ key: 'k' }), false)

  assert.equal(runShortcutLabel(true), '⌘ + Enter')
  assert.equal(runShortcutLabel(false), 'Ctrl + Enter')
})

test('运行页: 方向键在筛选结果里移动选中，越界停在端点', () => {
  const { stepSelection } = mod.__test
  const ids = ['a', 'b', 'c']
  assert.equal(stepSelection([], 'a', 1), 'a')
  assert.equal(stepSelection(ids, 'a', 1), 'b')
  assert.equal(stepSelection(ids, 'c', 1), 'c')
  assert.equal(stepSelection(ids, 'a', -1), 'a')
  assert.equal(stepSelection(ids, '', 1), 'a')
  assert.equal(stepSelection(ids, '', -1), 'c')
  assert.equal(stepSelection(ids, 'gone', 1), 'a')
  assert.equal(stepSelection(ids, 'gone', -1), 'c')
})

test('运行页: 输入法组合态与搜索 Enter 选中', () => {
  const { isComposingEvent, selectionOnEnter } = mod.__test
  assert.equal(isComposingEvent(null), false)
  assert.equal(isComposingEvent({ isComposing: true, key: 'Enter' }), true)
  assert.equal(isComposingEvent({ keyCode: 229, key: 'Enter' }), true)
  assert.equal(isComposingEvent({ isComposing: false, keyCode: 13, key: 'Enter' }), false)

  const ids = ['a', 'b', 'c']
  assert.equal(selectionOnEnter([], 'a'), 'a')
  assert.equal(selectionOnEnter(ids, 'b'), 'b')
  assert.equal(selectionOnEnter(ids, ''), 'a')
  assert.equal(selectionOnEnter(ids, 'gone'), 'a')
})

test('表单: 模块暴露 slot 注册与测试钩子', () => {
  assert.deepEqual(mod.inject, ['slots'])
  assert.equal(typeof mod.apply, 'function')
  assert.equal(typeof mod.__test.appendOutput, 'function')
})

test('输出: 同流合并、异流分段、超预算截断并累计 dropped', () => {
  const { appendOutput, byteLength } = mod.__test
  const empty = { entries: [], dropped: 0 }
  let state = appendOutput(empty, 'stdout', 'a')
  assert.equal(state.entries.length, 1)
  state = appendOutput(state, 'stdout', 'b')
  assert.equal(state.entries.length, 1)
  assert.equal(state.entries[0].text, 'ab')
  state = appendOutput(state, 'stderr', 'c')
  assert.equal(state.entries.length, 2)
  assert.equal(byteLength('中文'), 6)

  const long = appendOutput(empty, 'stdout', 'a'.repeat(300000))
  const cut = appendOutput(long, 'stdout', 'b'.repeat(200000))
  assert.ok(cut.dropped > 0)
  const total = cut.entries.reduce((sum, entry) => sum + entry.text.length, 0)
  assert.ok(total <= 400000)
})

test('输出: 耗时格式在分钟边界不出现 1m60s', () => {
  const { formatDuration } = mod.__test
  assert.equal(formatDuration(999), '999ms')
  assert.equal(formatDuration(1000), '1s')
  assert.equal(formatDuration(59999), '60s')
  assert.equal(formatDuration(60000), '1m0s')
  assert.equal(formatDuration(119999), '2m0s')
})

test('运行页: 选活动 run 与重挂最新 running', () => {
  const { pickActiveRun, pickLatestRunning, shouldAcceptEvent } = mod.__test
  const running = { runId: 'r2', status: 'running' }
  const history = [{ runId: 'r1', status: 'exited' }, running]
  assert.equal(pickLatestRunning(history), running)
  assert.equal(pickLatestRunning([{ runId: 'r1', status: 'exited' }]), null)
  assert.equal(pickActiveRun(running, history, 'r2'), running)
  assert.equal(pickActiveRun({ runId: 'r9' }, history, 'r2').runId, 'r2')
  assert.equal(shouldAcceptEvent('r2', 'r2'), true)
  assert.equal(shouldAcceptEvent('r1', 'r2'), false)
  assert.equal(shouldAcceptEvent(null, 'r2'), false)
})

test('运行页: 重连续传地址与退避、可重试判定', () => {
  const { streamUrl, nextReconnectDelay, isRetryableError } = mod.__test
  const url = streamUrl('r1', { stdout: 10, stderr: 20 })
  assert.ok(url.includes('/stream?runId=r1'))
  assert.ok(url.includes('fromStdout=10'))
  assert.ok(url.includes('fromStderr=20'))
  assert.equal(nextReconnectDelay(0), 500)
  assert.equal(nextReconnectDelay(3), 4000)
  assert.equal(nextReconnectDelay(99), 4000)
  assert.equal(isRetryableError({ status: 404 }), false)
  assert.equal(isRetryableError({ status: 429 }), false)
  assert.equal(isRetryableError({ status: 503 }), true)
  assert.equal(isRetryableError(new Error('network')), true)
})

test('表单: 记住上次值只合并非空值，保存后参数增删对齐', () => {
  const { mergeLastValues, reconcileValues } = mod.__test
  const script = { id: 'demo', lastValues: { a: 1, b: 2 } }
  assert.deepEqual(mergeLastValues(script, { a: '', b: 3, flag: false }), { a: 1, b: 3, flag: false })
  assert.deepEqual(mergeLastValues(script, { a: null, b: undefined }), { a: 1, b: 2 })

  const paramScript = {
    params: [
      { name: 'a', type: 'string' },
      { name: 'b', type: 'number', default: 2 },
      { name: 'c', type: 'switch' },
    ],
  }
  assert.deepEqual(reconcileValues(paramScript, { a: 'x', gone: 9 }), { a: 'x', b: 2 })
})

test('运行页: 注册 panellist 与 main 两个 slot', () => {
  const injected = []
  const registered = []
  const ctx = {
    slots: {
      inject(name, callback) {
        injected.push(name)
        callback()
      },
      register(options, component) {
        registered.push({ options, component })
        return () => {}
      },
    },
  }
  mod.apply(ctx)
  assert.deepEqual(injected, ['sidebar.panellist', 'main'])
  assert.equal(registered.length, 2)
  assert.deepEqual(registered[0].options, { name: 'sidebar.panellist', id: 'dsh-script-runner', order: 20, label: '脚本' })
  assert.equal(typeof registered[0].component, 'function')
  assert.deepEqual(registered[1].options, { name: 'main', key: 'dsh-script-runner' })
  assert.equal(typeof registered[1].component, 'function')
})

const DIAG_META = {
  runId: 'r-run-1',
  scriptId: 'demo',
  scriptName: '演示脚本',
  status: 'exited',
  reason: null,
  exitCode: 1,
  durationMs: 1234,
  bytes: { stdout: 100000, stderr: 200000 },
  truncated: false,
  argv: ['node', 'fail.js'],
  cwd: 'C:\\work',
  values: { name: 'x' },
}

function sseText(frames) {
  return frames.map(([event, payload]) => `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`).join('')
}

test('R1.1 诊断: 只有失败终态才出现入口', () => {
  const { isDiagnosableRun } = mod.__test
  assert.equal(isDiagnosableRun({ status: 'exited', exitCode: 1 }), true)
  assert.equal(isDiagnosableRun({ status: 'exited', exitCode: 0 }), false)
  assert.equal(isDiagnosableRun({ status: 'exited', exitCode: null }), true)
  assert.equal(isDiagnosableRun({ status: 'killed', reason: 'timeout' }), true)
  assert.equal(isDiagnosableRun({ status: 'failed' }), true)
  assert.equal(isDiagnosableRun({ status: 'running' }), false)
  assert.equal(isDiagnosableRun({ status: 'queued' }), false)
  assert.equal(isDiagnosableRun(null), false)
  assert.equal(isDiagnosableRun({}), false)
})

test('R1.1 诊断: 文本含 meta、双流尾部与 script_read 分页提示', () => {
  const { buildDiagnosticText, byteLength } = mod.__test
  const text = buildDiagnosticText(
    { ...DIAG_META, status: 'killed', reason: 'timeout', exitCode: null, durationMs: 62000 },
    { stdout: 'out-tail-标记', stderr: 'err-tail-标记' },
  )
  assert.ok(text.includes('scriptId: demo'))
  assert.ok(text.includes('scriptName: 演示脚本'))
  assert.ok(text.includes('runId: r-run-1'))
  assert.match(text, /status: killed/)
  assert.match(text, /reason: timeout/)
  assert.match(text, /exitCode: /)
  assert.match(text, /durationMs: 62000/)
  assert.ok(text.includes('1m2s'))
  assert.ok(text.includes('[stderr 尾部]'))
  assert.ok(text.includes('err-tail-标记'))
  assert.ok(text.includes('[stdout 尾部]'))
  assert.ok(text.includes('out-tail-标记'))
  assert.ok(text.includes('完整输出请用 script_read 按 runId 分页读'))
  assert.ok(text.includes('runId=r-run-1'))
  assert.ok(byteLength(text) <= 4096)

  const failed = buildDiagnosticText(
    { ...DIAG_META, status: 'failed', reason: 'spawn-error', error: 'spawn ENOENT', exitCode: null },
    { stdout: '', stderr: 'error body' },
  )
  assert.match(failed, /status: failed/)
  assert.match(failed, /exitCode: /)
  assert.ok(failed.includes('error: spawn ENOENT'))
  assert.ok(failed.includes('durationMs: 1234'))
  assert.ok(failed.includes('error body'))
})

test('R1.1 诊断: 超长日志只取尾部，整段不超过 4096 字节', () => {
  const { buildDiagnosticText, byteLength } = mod.__test
  const stderr = 'ERR_START' + '错'.repeat(6000) + 'ERR_END'
  const stdout = 'OUT_START' + 'x'.repeat(20000) + 'OUT_END'
  const text = buildDiagnosticText(
    {
      ...DIAG_META,
      scriptName: '名'.repeat(10000),
      reason: 'r'.repeat(10000),
      error: 'boom'.repeat(2000),
    },
    { stdout, stderr },
  )
  assert.ok(byteLength(text) <= 4096)
  assert.ok(text.includes('runId: r-run-1'))
  assert.ok(text.includes('ERR_END'))
  assert.ok(text.includes('OUT_END'))
  assert.ok(!text.includes('ERR_START'))
  assert.ok(!text.includes('OUT_START'))
  assert.ok(!text.includes('\uFFFD'))
  assert.ok(text.includes('已截断'))
  assert.ok(byteLength(text) < byteLength(stdout) + byteLength(stderr))
})

test('R1.1 诊断: 只 GET 元信息与两个尾部偏移，不改 meta', async () => {
  const meta = { ...DIAG_META, bytes: { stdout: 10000, stderr: 20000 } }
  const before = JSON.stringify(meta)
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input)
    calls.push({ url, method: init.method ?? 'GET' })
    if (url.startsWith('/dsh-script-runner/run?id=')) {
      return new Response(JSON.stringify({ run: meta }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (url.startsWith('/dsh-script-runner/stream?')) {
      const body = sseText([
        ['status', meta],
        ['text', { stream: 'stderr', offset: 15904, text: '错误尾' }],
        ['text', { stream: 'stdout', offset: 5904, text: '输出尾' }],
        ['end', meta],
      ])
      return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    }
    throw new Error(`意外的请求：${url}`)
  }
  try {
    const result = await mod.__test.compileDiagnostic('r-run-1')
    assert.equal(JSON.stringify(meta), before)
    assert.equal(calls.length, 2)
    assert.ok(calls.every((call) => call.method === 'GET'))
    assert.equal(calls[0].url, '/dsh-script-runner/run?id=r-run-1')
    assert.ok(calls[1].url.includes('runId=r-run-1'))
    assert.ok(calls[1].url.includes('fromStdout=5904'))
    assert.ok(calls[1].url.includes('fromStderr=15904'))
    assert.equal(result.tails.stdout, '输出尾')
    assert.equal(result.tails.stderr, '错误尾')
    assert.ok(result.text.includes('r-run-1'))
    assert.ok(result.text.includes('错误尾'))
    assert.ok(result.text.includes('输出尾'))
    assert.ok(mod.__test.byteLength(result.text) <= 4096)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('R1.1 诊断: 非失败 run 拒绝生成且不读日志流', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (input, init = {}) => {
    calls.push({ url: String(input), method: init.method ?? 'GET' })
    return new Response(JSON.stringify({ run: { ...DIAG_META, status: 'exited', exitCode: 0 } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    })
  }
  try {
    await assert.rejects(() => mod.__test.compileDiagnostic('r-run-1'), /没有失败/)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].method, 'GET')
    assert.ok(calls[0].url.includes('/run?id='))
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('R1.1 诊断: 剪贴板写入失败返回 false 供界面兜底', async () => {
  const { copyDiagnosticText } = mod.__test
  let written = ''
  assert.equal(
    await copyDiagnosticText('诊断文本', {
      writeText: async (text) => {
        written = text
      },
    }),
    true,
  )
  assert.equal(written, '诊断文本')
  assert.equal(
    await copyDiagnosticText('诊断文本', {
      writeText: async () => {
        throw new Error('denied')
      },
    }),
    false,
  )
  assert.equal(await copyDiagnosticText('诊断文本', {}), false)
})

test('R1.2 对比: splitLogLines 归一 CRLF、去掉末尾换行、空文本为空', () => {
  const { splitLogLines } = mod.__test
  assert.equal(typeof splitLogLines, 'function')
  assert.deepEqual(splitLogLines(''), [])
  assert.deepEqual(splitLogLines(null), [])
  assert.deepEqual(splitLogLines('a\r\nb\r\n'), ['a', 'b'])
  assert.deepEqual(splitLogLines('a\nb\n'), ['a', 'b'])
  assert.deepEqual(splitLogLines('a\n\n'), ['a', ''])
  assert.deepEqual(splitLogLines('\n'), [''])
  assert.deepEqual(splitLogLines('a\nb'), ['a', 'b'])
})

test('R1.2 对比: diffLines 相同输出为零差异且逐行编号', () => {
  const { diffLines } = mod.__test
  const result = diffLines('one\ntwo\n', 'one\ntwo\n')
  assert.equal(result.equal, true)
  assert.equal(result.rows.length, 2)
  assert.deepEqual(result.rows.map((row) => row.kind), ['same', 'same'])
  assert.deepEqual(result.rows[0], { kind: 'same', a: { line: 1, text: 'one' }, b: { line: 1, text: 'one' } })
  assert.deepEqual(result.stats, { added: 0, removed: 0, same: 2 })
  assert.deepEqual(result.truncated, { a: false, b: false })
  assert.deepEqual(result.omitted, { a: 0, b: 0 })
  assert.deepEqual(result.totalLines, { a: 2, b: 2 })

  const empty = diffLines('', '')
  assert.equal(empty.equal, true)
  assert.deepEqual(empty.rows, [])
  assert.deepEqual(empty.stats, { added: 0, removed: 0, same: 0 })
  assert.equal(empty.maxLines, 1000)
})

test('R1.2 对比: diffLines 只高亮新增、删除与替换行', () => {
  const { diffLines } = mod.__test
  const result = diffLines('keep\nold\nsame\nbye\n', 'keep\nnew\nsame\nhello\nbye\n')
  assert.equal(result.equal, false)
  assert.deepEqual(
    result.rows.map((row) => row.kind),
    ['same', 'changed', 'same', 'changed', 'same'],
  )
  assert.deepEqual(result.rows[1], {
    kind: 'changed',
    a: { line: 2, text: 'old' },
    b: { line: 2, text: 'new' },
  })
  assert.deepEqual(result.rows[3], { kind: 'changed', a: null, b: { line: 4, text: 'hello' } })
  assert.deepEqual(result.rows[4], {
    kind: 'same',
    a: { line: 4, text: 'bye' },
    b: { line: 5, text: 'bye' },
  })
  assert.deepEqual(result.stats, { added: 2, removed: 1, same: 3 })
  assert.deepEqual(result.omitted, { a: 0, b: 0 })

  const onlyRemoved = diffLines('a\nb\nc', 'a\nc')
  assert.deepEqual(onlyRemoved.rows.map((row) => row.kind), ['same', 'changed', 'same'])
  assert.deepEqual(onlyRemoved.rows[1], { kind: 'changed', a: { line: 2, text: 'b' }, b: null })
  assert.deepEqual(onlyRemoved.stats, { added: 0, removed: 1, same: 2 })
})

test('R1.2 对比: diffLines 只比较末尾 maxLines 行并报告省略数量', () => {
  const { diffLines } = mod.__test
  const left = ['l1', 'l2', 'l3', 'l4', 'l5'].join('\n')
  const right = ['r1', 'l2', 'l3', 'l4', 'l5'].join('\n')
  const full = diffLines(left, right)
  assert.equal(full.equal, false)
  assert.equal(full.rows[0].kind, 'changed')
  assert.deepEqual(full.rows[0].a, { line: 1, text: 'l1' })
  assert.deepEqual(full.rows[0].b, { line: 1, text: 'r1' })

  const tail = diffLines(left, right, { maxLines: 3 })
  assert.equal(tail.equal, true)
  assert.deepEqual(tail.rows.map((row) => row.a.line), [3, 4, 5])
  assert.deepEqual(tail.rows.map((row) => row.b.line), [3, 4, 5])
  assert.deepEqual(tail.omitted, { a: 2, b: 2 })
  assert.deepEqual(tail.truncated, { a: true, b: true })
  assert.deepEqual(tail.totalLines, { a: 5, b: 5 })
  assert.equal(tail.maxLines, 3)
  assert.deepEqual(tail.stats, { added: 0, removed: 0, same: 3 })
})

test('R1.2 对比: diffLines 默认只取末尾 1000 行且上限不放大', () => {
  const { diffLines } = mod.__test
  const head = Array.from({ length: 1500 }, (_, index) => `line-${index}`)
  const other = head.slice()
  other[0] = 'changed-at-head'
  const result = diffLines(head.join('\n'), other.join('\n'))
  assert.equal(result.rows.length, 1000)
  assert.equal(result.rows[0].a.line, 501)
  assert.equal(result.rows[0].a.text, 'line-500')
  assert.equal(result.equal, true)
  assert.equal(result.omitted.a, 500)
  assert.equal(result.truncated.a, true)
  assert.equal(result.maxLines, 1000)

  const capped = diffLines('a\nb\nc', 'a\nb\nc', { maxLines: 99999 })
  assert.equal(capped.maxLines, 1000)
  const invalid = diffLines('a\nb', 'a\nb', { maxLines: 'oops' })
  assert.equal(invalid.maxLines, 1000)
  assert.equal(invalid.rows.length, 2)
})

test('R1.2 对比: diffLines 对每边 1000 行完全不同的最坏情况仍可完成', () => {
  const { diffLines } = mod.__test
  const a = Array.from({ length: 1000 }, (_, index) => `a-${index}`).join('\n')
  const b = Array.from({ length: 1000 }, (_, index) => `b-${index}`).join('\n')
  const started = Date.now()
  const result = diffLines(a, b)
  assert.ok(Date.now() - started < 3000, `最坏情况 diff 超时：${Date.now() - started}ms`)
  assert.equal(result.rows.length, 1000)
  assert.ok(result.rows.every((row) => row.kind === 'changed' && row.a && row.b))
  assert.equal(result.stats.added, 1000)
  assert.equal(result.stats.removed, 1000)
  assert.equal(result.equal, false)
})

test('R1.2 对比: diffArgv 标出 token 的新增、删除与替换', () => {
  const { diffArgv } = mod.__test
  const result = diffArgv(
    ['node', 'old.js', '--flag', '1'],
    ['node', 'new.js', '--flag', '2', '--extra'],
  )
  assert.equal(result.equal, false)
  assert.deepEqual(result.rows.map((row) => row.kind), ['same', 'changed', 'same', 'changed', 'changed'])
  assert.deepEqual(result.rows[0], {
    kind: 'same',
    a: { index: 0, text: 'node' },
    b: { index: 0, text: 'node' },
  })
  assert.deepEqual(result.rows[1], {
    kind: 'changed',
    a: { index: 1, text: 'old.js' },
    b: { index: 1, text: 'new.js' },
  })
  assert.deepEqual(result.rows[4], { kind: 'changed', a: null, b: { index: 4, text: '--extra' } })
  assert.deepEqual(result.stats, { added: 3, removed: 2, same: 2 })

  const equal = diffArgv(['node', 'a.js'], ['node', 'a.js'])
  assert.equal(equal.equal, true)
  assert.equal(equal.stats.added, 0)
  assert.equal(equal.stats.removed, 0)
  const empty = diffArgv([], [])
  assert.equal(empty.equal, true)
  assert.deepEqual(empty.rows, [])
})

test('R1.2 对比: compareRunFields 并排给出状态、退出码、原因、耗时与字节数', () => {
  const { compareRunFields } = mod.__test
  const base = {
    status: 'exited',
    exitCode: 0,
    reason: null,
    durationMs: 1234,
    bytes: { stdout: 10, stderr: 2 },
  }
  const same = compareRunFields(base, { ...base })
  assert.deepEqual(
    same.map((field) => field.key),
    ['status', 'exitCode', 'reason', 'duration', 'bytes'],
  )
  assert.ok(same.every((field) => field.changed === false))
  assert.deepEqual(
    same.map((field) => field.label),
    ['状态', '退出码', '原因', '耗时', '字节数'],
  )

  const other = {
    status: 'killed',
    exitCode: null,
    reason: 'manual',
    durationMs: 60000,
    bytes: { stdout: 99, stderr: 2 },
  }
  const byKey = Object.fromEntries(compareRunFields(base, other).map((field) => [field.key, field]))
  assert.equal(byKey.status.changed, true)
  assert.equal(byKey.status.a, 'exited')
  assert.equal(byKey.status.b, 'killed')
  assert.equal(byKey.exitCode.a, '0')
  assert.equal(byKey.exitCode.b, '—')
  assert.equal(byKey.exitCode.changed, true)
  assert.equal(byKey.reason.a, '—')
  assert.equal(byKey.reason.b, 'manual')
  assert.equal(byKey.reason.changed, true)
  assert.equal(byKey.duration.a, '1s')
  assert.equal(byKey.duration.b, '1m0s')
  assert.equal(byKey.duration.changed, true)
  assert.equal(byKey.bytes.a, 'stdout 10 B · stderr 2 B')
  assert.equal(byKey.bytes.b, 'stdout 99 B · stderr 2 B')
  assert.equal(byKey.bytes.changed, true)

  const missing = require_fields(compareRunFields({}, {}))
  assert.equal(missing.exitCode.a, '—')
  assert.equal(missing.duration.a, '—')
  assert.equal(missing.bytes.a, 'stdout 0 B · stderr 0 B')
  assert.equal(missing.status.a, '—')

  function require_fields(fields) {
    return Object.fromEntries(fields.map((field) => [field.key, field]))
  }
})
