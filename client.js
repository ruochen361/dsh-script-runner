/**
 * dsh-script-runner — 页面（sidebar.panellist 入口 + main 面板）。
 *
 * M2：脚本库管理（导入、改名改参数、归档/恢复）+ 运行/输出/历史。
 * 所有请求都走 Host 的 /dsh-script-runner/* 同源路由；页面不接触文件系统。
 */

window.__ModuleLoader__.load({
  id: 'dsh-script-runner',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useMemo, useRef, useState } = React

    const PANEL_ID = 'dsh-script-runner'
    const API = '/dsh-script-runner'
    const MAX_OUTPUT_CHARS = 400000
    const OUTPUT_MERGE_LIMIT = 64 * 1024
    const REPLAY_TAIL_BYTES = 512 * 1024
    const MAX_RECONNECTS = 4
    const EMPTY_OUTPUT = { entries: [], dropped: 0 }
    const IMPORT_DIR_KEY = 'dsh-script-runner.import-dir'
    const NARROW_WIDTH = 760
    const DIAGNOSTIC_BYTE_BUDGET = 4096
    const DIAGNOSTIC_TAIL_BYTES = 4096
    const DIAGNOSTIC_VALUE_BYTES = 256

    const mono = 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace'
    const isMacPlatform = (() => {
      try {
        return typeof navigator !== 'undefined' && /mac|iphone|ipad/i.test(`${navigator.platform ?? ''} ${navigator.userAgent ?? ''}`)
      } catch {
        return false
      }
    })()

    const S = {
      root: {
        height: '100%',
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        overflow: 'hidden',
        background: 'var(--dsw-alias-bg-base, #fff)',
        color: 'var(--dsw-alias-label, inherit)',
        fontSize: 13,
        marginTop: 'var(--dsh-frame-top-clearance, 0px)',
      },
      header: {
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 8,
        padding: '10px 14px',
        borderBottom: '1px solid rgba(127,127,127,0.18)',
        flex: '0 0 auto',
      },
      title: { fontSize: 14, fontWeight: 600, marginRight: 4 },
      grow: { flex: 1, minWidth: 0 },
      body: { flex: '1 1 auto', minHeight: 0, display: 'flex', position: 'relative' },
      sidebar: {
        width: 232,
        flex: '0 0 auto',
        borderRight: '1px solid rgba(127,127,127,0.18)',
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
      },
      search: {
        margin: '8px 10px 4px',
        padding: '5px 8px',
        borderRadius: 6,
        border: '1px solid rgba(127,127,127,0.25)',
        background: 'transparent',
        color: 'inherit',
        fontSize: 12,
        outline: 'none',
      },
      filterRow: { display: 'flex', gap: 6, padding: '2px 10px 6px' },
      filterTab: {
        padding: '2px 9px',
        fontSize: 11,
        borderRadius: 999,
        cursor: 'pointer',
        border: '1px solid transparent',
        opacity: 0.6,
      },
      filterTabActive: { borderColor: 'rgba(127,127,127,0.3)', background: 'rgba(127,127,127,0.12)', opacity: 1 },
      scriptList: { flex: '1 1 auto', overflow: 'auto', padding: '4px 6px 10px' },
      scriptItem: {
        padding: '7px 9px',
        borderRadius: 6,
        cursor: 'pointer',
        display: 'flex',
        flexDirection: 'column',
        gap: 2,
        marginBottom: 2,
      },
      scriptItemActive: { background: 'rgba(127,127,127,0.14)' },
      scriptName: { fontSize: 12.5, fontWeight: 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
      scriptMeta: { fontSize: 11, opacity: 0.55, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
      main: { flex: '1 1 auto', minWidth: 0, minHeight: 0, display: 'flex', flexDirection: 'column' },
      scriptHead: { padding: '12px 16px 8px', borderBottom: '1px solid rgba(127,127,127,0.12)', flex: '0 0 auto' },
      scriptTitle: { fontSize: 15, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
      desc: { fontSize: 12, opacity: 0.62, marginTop: 3 },
      cmd: { fontFamily: mono, fontSize: 11, opacity: 0.55, marginTop: 6, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' },
      split: { flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column' },
      form: { padding: '10px 16px', borderBottom: '1px solid rgba(127,127,127,0.12)', flex: '0 0 auto' },
      formHead: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 },
      label: { fontSize: 12, opacity: 0.7 },
      smallLabel: { fontSize: 11, opacity: 0.6, marginBottom: 3, display: 'block' },
      field: {
        width: '100%',
        boxSizing: 'border-box',
        padding: '5px 8px',
        borderRadius: 6,
        border: '1px solid rgba(127,127,127,0.25)',
        background: 'rgba(127,127,127,0.05)',
        color: 'inherit',
        fontSize: 12,
        outline: 'none',
      },
      textarea: {
        width: '100%',
        boxSizing: 'border-box',
        minHeight: 76,
        maxHeight: 180,
        resize: 'vertical',
        fontFamily: mono,
        fontSize: 12,
        lineHeight: 1.5,
        padding: '7px 9px',
        borderRadius: 6,
        border: '1px solid rgba(127,127,127,0.25)',
        background: 'rgba(127,127,127,0.05)',
        color: 'inherit',
        outline: 'none',
      },
      row: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 8, flexWrap: 'wrap' },
      formGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(250px, 100%), 1fr))', gap: 10, marginTop: 4 },
      fieldBlock: { display: 'flex', flexDirection: 'column', gap: 3, minWidth: 0 },
      fieldHead: { display: 'flex', alignItems: 'baseline', gap: 6, fontSize: 12 },
      requiredMark: { color: 'var(--dsw-alias-danger, #c62828)' },
      inferredBadge: {
        fontSize: 10,
        lineHeight: '15px',
        padding: '0 5px',
        borderRadius: 999,
        border: '1px solid rgba(127,127,127,0.35)',
        opacity: 0.75,
      },
      fieldHint: { fontSize: 11, opacity: 0.55, lineHeight: 1.4 },
      fieldError: { fontSize: 11, color: 'var(--dsw-alias-danger, #c62828)', lineHeight: 1.4 },
      banner: {
        fontSize: 11.5,
        padding: '5px 8px',
        borderRadius: 6,
        background: 'rgba(127,127,127,0.1)',
        opacity: 0.85,
        marginBottom: 8,
        lineHeight: 1.5,
      },
      checkboxRow: { display: 'flex', alignItems: 'center', gap: 6, padding: '4px 0', cursor: 'pointer' },
      grid2: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(200px, 100%), 1fr))', gap: 10, marginTop: 8 },
      button: {
        padding: '5px 12px',
        borderRadius: 6,
        border: '1px solid rgba(127,127,127,0.28)',
        background: 'transparent',
        color: 'inherit',
        fontSize: 12,
        cursor: 'pointer',
      },
      smallButton: { padding: '2px 8px', fontSize: 11 },
      primary: {
        background: 'var(--dsw-alias-button-primary-fill, #2c2c2c)',
        color: 'var(--dsw-alias-button-primary-ink, #fff)',
        borderColor: 'transparent',
      },
      danger: { color: 'var(--dsw-alias-danger, #c62828)', borderColor: 'rgba(198,40,40,0.35)' },
      disabled: { opacity: 0.45, cursor: 'not-allowed' },
      pill: { display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, padding: '1px 7px', borderRadius: 999, border: '1px solid rgba(127,127,127,0.3)' },
      pillAccent: { borderColor: 'rgba(80,140,255,0.5)', color: 'var(--dsw-alias-accent, #4b7bec)' },
      outputWrap: { flex: '1 1 auto', minHeight: 0, display: 'flex', flexDirection: 'column', background: 'rgba(127,127,127,0.045)' },
      outputHead: { display: 'flex', alignItems: 'center', gap: 8, padding: '6px 16px', fontSize: 11, opacity: 0.65, borderBottom: '1px solid rgba(127,127,127,0.12)' },
      output: {
        flex: '1 1 auto',
        minHeight: 80,
        overflow: 'auto',
        margin: 0,
        padding: '8px 16px 14px',
        fontFamily: mono,
        fontSize: 12,
        lineHeight: 1.5,
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        tabSize: 4,
      },
      historyWrap: { flex: '0 0 auto', maxHeight: 170, borderTop: '1px solid rgba(127,127,127,0.18)', display: 'flex', flexDirection: 'column', minHeight: 0 },
      historyHead: { display: 'flex', gap: 8, alignItems: 'center', padding: '6px 16px', fontSize: 11, opacity: 0.7 },
      historyList: { overflow: 'auto', padding: '0 8px 8px' },
      historyItem: { display: 'flex', gap: 8, alignItems: 'center', padding: '4px 8px', borderRadius: 5, cursor: 'pointer', fontFamily: mono, fontSize: 11 },
      error: {
        margin: '8px 16px 0',
        padding: '6px 10px',
        borderRadius: 6,
        border: '1px solid rgba(198,40,40,0.35)',
        color: 'var(--dsw-alias-danger, #c62828)',
        fontSize: 12,
        whiteSpace: 'pre-wrap',
      },
      notice: {
        margin: '8px 16px 0',
        padding: '6px 10px',
        borderRadius: 6,
        border: '1px solid rgba(186,132,0,0.35)',
        color: 'var(--dsw-alias-warning, #a06a00)',
        fontSize: 12,
        whiteSpace: 'pre-wrap',
      },
      empty: { padding: 24, fontSize: 12, opacity: 0.6, lineHeight: 1.7 },
      hint: { fontSize: 11, opacity: 0.5 },
      overlay: {
        position: 'fixed',
        inset: 0,
        background: 'rgba(0,0,0,0.4)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        zIndex: 1200,
      },
      dialog: {
        width: 'min(720px, 92vw)',
        maxHeight: '82vh',
        display: 'flex',
        flexDirection: 'column',
        background: 'var(--dsw-alias-bg-layer-2, #fff)',
        color: 'var(--dsw-alias-label, inherit)',
        borderRadius: 10,
        border: '1px solid rgba(127,127,127,0.25)',
        boxShadow: '0 16px 48px rgba(0,0,0,0.28)',
        overflow: 'hidden',
      },
      dialogHead: { display: 'flex', alignItems: 'center', gap: 8, padding: '12px 14px', borderBottom: '1px solid rgba(127,127,127,0.18)' },
      dialogBody: { padding: '12px 14px', overflow: 'auto', minHeight: 0 },
      dialogFoot: { display: 'flex', alignItems: 'center', gap: 8, padding: '10px 14px', borderTop: '1px solid rgba(127,127,127,0.18)', flexWrap: 'wrap' },
      candidate: { display: 'flex', gap: 8, padding: '6px 4px', borderBottom: '1px solid rgba(127,127,127,0.08)', alignItems: 'flex-start' },
      candidatePath: { fontFamily: mono, fontSize: 10.5, opacity: 0.55, wordBreak: 'break-all' },
      warn: { fontSize: 11, color: 'var(--dsw-alias-warning, #a06a00)' },
      readonlyBanner: {
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        flexWrap: 'wrap',
        margin: '8px 14px 0',
        padding: '7px 10px',
        borderRadius: 6,
        border: '1px solid rgba(186,132,0,0.45)',
        background: 'rgba(186,132,0,0.10)',
        color: 'var(--dsw-alias-warning, #8a5a00)',
        fontSize: 12,
        lineHeight: 1.5,
      },
      backdrop: { position: 'absolute', inset: 0, background: 'rgba(0,0,0,0.35)', zIndex: 30 },
      kbd: {
        fontFamily: mono,
        fontSize: 10,
        opacity: 0.6,
        marginLeft: 6,
        padding: '0 4px',
        border: '1px solid rgba(127,127,127,0.35)',
        borderRadius: 4,
      },
    }

    function Icon(props) {
      const size = props?.size ?? 16
      return h(
        'svg',
        { width: size, height: size, viewBox: '0 0 16 16', fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true' },
        h('rect', { x: 1.8, y: 2.6, width: 12.4, height: 10.8, rx: 1.8 }),
        h('path', { d: 'M4.6 6.1 6.9 8.1 4.6 10.1' }),
        h('path', { d: 'M8.4 10.3h3' }),
      )
    }

    async function api(pathname, options = {}) {
      const res = await fetch(API + pathname, { credentials: 'same-origin', ...options })
      const text = await res.text()
      let data = null
      if (text) {
        try {
          data = JSON.parse(text)
        } catch {
          data = null
        }
      }
      if (!res.ok) {
        const message = data?.message || data?.error || `请求失败（HTTP ${res.status}）`
        const error = new Error(message)
        error.status = res.status
        error.code = data?.error
        error.details = data?.details
        throw error
      }
      return data
    }

    function postJson(pathname, body) {
      return api(pathname, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
    }

    function errorText(error) {
      if (Array.isArray(error?.details) && error.details.length > 0) {
        return `${error.message}：${error.details.map((item) => item.message ?? String(item)).join('；')}`
      }
      return String(error?.message ?? error)
    }

    function formatTime(iso) {
      if (!iso) return '—'
      const date = new Date(iso)
      if (Number.isNaN(date.getTime())) return '—'
      const pad = (n) => String(n).padStart(2, '0')
      return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    }

    function formatDuration(ms) {
      if (typeof ms !== 'number' || !Number.isFinite(ms)) return ''
      if (ms < 1000) return `${ms}ms`
      const seconds = Math.max(0, Math.round(ms / 1000))
      if (ms < 60000) return `${seconds}s`
      return `${Math.floor(seconds / 60)}m${seconds % 60}s`
    }

    function byteLength(text) {
      if (!text) return 0
      try {
        return new TextEncoder().encode(text).length
      } catch {
        return text.length
      }
    }

    function isDiagnosableRun(run) {
      if (!run || typeof run !== 'object') return false
      if (run.status === 'failed' || run.status === 'killed') return true
      if (run.status === 'exited') return run.exitCode !== 0
      return false
    }

    function diagnosticOffsets(meta, tailBytes = DIAGNOSTIC_TAIL_BYTES) {
      const bytes = meta?.bytes ?? {}
      const start = (value) => Math.max(0, Math.floor(Number(value) || 0) - tailBytes)
      return { stdout: start(bytes.stdout), stderr: start(bytes.stderr) }
    }

    function clampTextBytes(value, maxBytes) {
      const text = value === null || value === undefined ? '' : String(value)
      if (!text || byteLength(text) <= maxBytes) return text
      const bytes = new TextEncoder().encode(text)
      let end = Math.max(0, maxBytes - 3)
      // 不把多字节字符切一半：回退到字符起始字节为止。
      while (end > 0 && (bytes[end] & 0xc0) === 0x80) end -= 1
      return new TextDecoder().decode(bytes.subarray(0, end)) + '…'
    }

    function tailTextBytes(value, maxBytes) {
      const text = value === null || value === undefined ? '' : String(value)
      if (!text) return ''
      const limit = Math.max(0, Math.floor(maxBytes))
      if (byteLength(text) <= limit) return text
      const bytes = new TextEncoder().encode(text)
      let start = Math.max(0, bytes.length - limit)
      // 从字符边界开始解码，尾部不会出现替换符。
      while (start < bytes.length && (bytes[start] & 0xc0) === 0x80) start += 1
      return new TextDecoder().decode(bytes.subarray(start))
    }

    function diagnosticTailNotice(rawTail, keptTail, totalBytes) {
      const rawBytes = byteLength(rawTail)
      const keptBytes = byteLength(keptTail)
      const reported = Number(totalBytes)
      const total = Number.isFinite(reported) ? Math.max(reported, rawBytes) : rawBytes
      if (total <= keptBytes) return ''
      return `…（已截断，共 ${total} 字节，仅保留末尾 ${keptBytes} 字节；其余用 script_read 分页读）`
    }

    function buildDiagnosticText(meta, tails) {
      const run = meta && typeof meta === 'object' ? meta : {}
      const raw = {
        stdout: typeof tails?.stdout === 'string' ? tails.stdout : '',
        stderr: typeof tails?.stderr === 'string' ? tails.stderr : '',
      }
      const runIdText = clampTextBytes(run.runId ?? '—', 200)
      const lines = [
        '脚本运行诊断',
        `scriptId: ${clampTextBytes(run.scriptId ?? '—', DIAGNOSTIC_VALUE_BYTES)}`,
        `scriptName: ${clampTextBytes(run.scriptName ?? '—', DIAGNOSTIC_VALUE_BYTES)}`,
        `runId: ${runIdText}`,
        `status: ${clampTextBytes(run.status ?? 'unknown', 64)}`,
      ]
      if (run.reason) lines.push(`reason: ${clampTextBytes(run.reason, DIAGNOSTIC_VALUE_BYTES)}`)
      lines.push(`exitCode: ${run.exitCode === null || run.exitCode === undefined ? '—' : run.exitCode}`)
      if (typeof run.durationMs === 'number' && Number.isFinite(run.durationMs)) {
        const human = formatDuration(run.durationMs)
        lines.push(`durationMs: ${run.durationMs}${human ? ` (${human})` : ''}`)
      } else {
        lines.push('durationMs: —')
      }
      if (run.error) lines.push(`error: ${clampTextBytes(run.error, DIAGNOSTIC_VALUE_BYTES)}`)
      const bytes = run.bytes && typeof run.bytes === 'object' ? run.bytes : null
      if (bytes) {
        const size = (value) => Math.max(0, Math.floor(Number(value) || 0))
        lines.push(`bytes: stdout ${size(bytes.stdout)} B · stderr ${size(bytes.stderr)} B`)
      }
      const head = `${lines.join('\n')}\n`
      const footer = `\n完整输出请用 script_read 按 runId 分页读：runId=${runIdText}（stream=stdout|stderr，按 offset 字节翻页）。`
      const stderrHead = '\n[stderr 尾部]\n'
      const stdoutHead = '\n[stdout 尾部]\n'
      const fixedBytes = byteLength(head) + byteLength(footer) + byteLength(stderrHead) + byteLength(stdoutHead)
      const available = Math.max(0, DIAGNOSTIC_BYTE_BUDGET - fixedBytes)
      const rawBytes = { stdout: byteLength(raw.stdout), stderr: byteLength(raw.stderr) }
      const budget = { stdout: Math.floor(available / 2), stderr: available - Math.floor(available / 2) }
      // 一条流用不完的额度让给另一条，再给尾部截断提示留出空间。
      if (budget.stdout > rawBytes.stdout) {
        budget.stderr += budget.stdout - rawBytes.stdout
        budget.stdout = rawBytes.stdout
      }
      if (budget.stderr > rawBytes.stderr) {
        budget.stdout += budget.stderr - rawBytes.stderr
        budget.stderr = rawBytes.stderr
      }
      let text = ''
      for (let attempt = 0; attempt < 12; attempt += 1) {
        const kept = {
          stdout: tailTextBytes(raw.stdout, budget.stdout),
          stderr: tailTextBytes(raw.stderr, budget.stderr),
        }
        const notice = {
          stdout: diagnosticTailNotice(raw.stdout, kept.stdout, bytes?.stdout),
          stderr: diagnosticTailNotice(raw.stderr, kept.stderr, bytes?.stderr),
        }
        text =
          `${head}${stderrHead}${kept.stderr}${notice.stderr ? `\n${notice.stderr}` : ''}` +
          `${stdoutHead}${kept.stdout}${notice.stdout ? `\n${notice.stdout}` : ''}${footer}`
        const overflow = byteLength(text) - DIAGNOSTIC_BYTE_BUDGET
        if (overflow <= 0) return text
        if (budget.stdout <= 0 && budget.stderr <= 0) break
        if (budget.stdout >= budget.stderr && budget.stdout > 0) budget.stdout = Math.max(0, budget.stdout - Math.max(overflow, 1))
        else budget.stderr = Math.max(0, budget.stderr - Math.max(overflow, 1))
      }
      return text
    }

    function delay(ms, signal) {
      return new Promise((resolve) => {
        const timer = setTimeout(resolve, ms)
        const stop = () => {
          clearTimeout(timer)
          resolve()
        }
        if (!signal) return
        if (signal.aborted) stop()
        else signal.addEventListener('abort', stop, { once: true })
      })
    }

    function pickLatestRunning(history) {
      return (history ?? []).find((item) => item?.status === 'running' || item?.status === 'queued') ?? null
    }

    function pickActiveRun(run, history, activeRunId) {
      if (!activeRunId) return run ?? null
      if (run && run.runId === activeRunId) return run
      return (history ?? []).find((item) => item.runId === activeRunId) ?? run ?? null
    }

    function shouldAcceptEvent(activeRunId, runId) {
      return Boolean(activeRunId) && activeRunId === runId
    }

    function streamUrl(runId, offsets = {}) {
      const fromStdout = Math.max(0, Number(offsets.stdout) || 0)
      const fromStderr = Math.max(0, Number(offsets.stderr) || 0)
      return `${API}/stream?runId=${encodeURIComponent(runId)}&fromStdout=${fromStdout}&fromStderr=${fromStderr}`
    }

    function nextReconnectDelay(attempt) {
      const delays = [500, 1000, 2000, 4000]
      return delays[Math.min(Math.max(attempt, 0), delays.length - 1)]
    }

    function isRetryableError(error) {
      const status = error?.status
      if (typeof status !== 'number') return true
      return status >= 500
    }

    function streamErrorText(error) {
      if (error?.status === 404) return '运行记录已被清理，可点历史重放。'
      if (error?.status === 429) return '输出连接过多，稍后重试。'
      return errorText(error)
    }

    function mergeLastValues(script, values) {
      const next = { ...(script?.lastValues ?? {}) }
      for (const [key, value] of Object.entries(values ?? {})) {
        if (isBlankValue(value)) continue
        next[key] = value
      }
      return next
    }

    function reconcileValues(script, values) {
      const next = {}
      const source = values && typeof values === 'object' ? values : {}
      for (const param of script?.params ?? []) {
        const value = source[param.name]
        if (value !== undefined && value !== null) {
          next[param.name] = value
          continue
        }
        if (param.default === undefined || param.default === null) continue
        if (param.default === 'today' || param.default === 'now' || param.default === 'last') continue
        next[param.name] = param.default
      }
      return next
    }

    function statusLabel(run) {
      if (!run) return ''
      const status = run.status || 'unknown'
      if (status === 'exited') return `退出码 ${run.exitCode ?? '—'}`
      if (status === 'killed') return `已中断${run.reason ? `（${run.reason}）` : ''}`
      if (status === 'failed') return '失败'
      if (status === 'queued') return '排队中'
      if (status === 'running') return '运行中'
      return status
    }

    function sourceLabel(source) {
      if (source === 'agent') return 'Agent'
      if (source === 'import') return '导入'
      if (source === 'page' || source === 'manual') return '手写'
      return '未知'
    }

    function isNarrowWidth(width) {
      return typeof width === 'number' && Number.isFinite(width) && width > 0 && width < NARROW_WIDTH
    }

    function isReadOnly(settings) {
      return Boolean(settings) && settings.enabled === false
    }

    function hasCommandModifier(event) {
      return Boolean(event) && (event.ctrlKey === true || event.metaKey === true) && event.altKey !== true
    }

    function isRunShortcut(event) {
      return hasCommandModifier(event) && event.key === 'Enter'
    }

    function isSearchShortcut(event) {
      return hasCommandModifier(event) && typeof event.key === 'string' && event.key.toLowerCase() === 'k'
    }

    function stepSelection(ids, currentId, delta) {
      if (!Array.isArray(ids) || ids.length === 0) return currentId ?? ''
      const index = ids.indexOf(currentId)
      if (index < 0) return delta > 0 ? ids[0] : ids[ids.length - 1]
      const next = index + delta
      if (next < 0 || next >= ids.length) return currentId
      return ids[next]
    }

    function selectionOnEnter(ids, currentId) {
      if (!Array.isArray(ids) || ids.length === 0) return currentId ?? ''
      return ids.includes(currentId) ? currentId : ids[0]
    }

    // IME 上屏候选时浏览器也会派发 Enter/Escape，不能把这些键当成页面操作。
    function isComposingEvent(event) {
      return Boolean(event) && (event.isComposing === true || event.keyCode === 229)
    }

    function runShortcutLabel(isMac) {
      return isMac ? '⌘ + Enter' : 'Ctrl + Enter'
    }

    function isBlankValue(value) {
      return value === undefined || value === null || (typeof value === 'string' && value.trim() === '')
    }

    function isDateText(value) {
      const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
      if (date) {
        const probe = new Date(Number(date[1]), Number(date[2]) - 1, Number(date[3]))
        return probe.getFullYear() === Number(date[1]) && probe.getMonth() === Number(date[2]) - 1 && probe.getDate() === Number(date[3])
      }
      const time = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value)
      if (!time) return false
      if (!isDateText(`${time[1]}-${time[2]}-${time[3]}`)) return false
      return Number(time[4]) <= 23 && Number(time[5]) <= 59
    }

    function initialValues(script, rememberLast = true) {
      const values = {}
      for (const param of script?.params ?? []) {
        if (param.default === undefined || param.default === null) continue
        if (param.default === 'today' || param.default === 'now' || param.default === 'last') continue
        values[param.name] = param.default
      }
      if (rememberLast) {
        for (const [key, value] of Object.entries(script?.lastValues ?? {})) {
          if (value !== undefined && value !== null) values[key] = value
        }
      }
      return values
    }

    /** 表单校验：与 Host 侧 resolveValues 的规则保持一致，错误按参数名收口。 */
    function validateValues(script, values) {
      const errors = {}
      const source = values && typeof values === 'object' ? values : {}
      for (const param of script?.params ?? []) {
        const value = source[param.name]
        if (param.type === 'switch') continue
        if (isBlankValue(value)) {
          if (param.required) errors[param.name] = '必填'
          continue
        }
        if (param.type === 'number') {
          const number = Number(value)
          if (!Number.isFinite(number)) errors[param.name] = '需要数字'
          else if (param.integer && !Number.isInteger(number)) errors[param.name] = '需要整数'
          else if (param.min !== undefined && number < param.min) errors[param.name] = `不能小于 ${param.min}`
          else if (param.max !== undefined && number > param.max) errors[param.name] = `不能大于 ${param.max}`
        } else if (param.type === 'enum') {
          if (!(param.values ?? []).includes(String(value))) errors[param.name] = '不在可选项里'
        } else if (param.type === 'date') {
          if (!isDateText(String(value))) errors[param.name] = '需要 YYYY-MM-DD'
        } else if (param.type === 'path') {
          if (String(value).includes('\u0000')) errors[param.name] = '含非法字符'
        } else {
          const limit = param.maxLength ?? (param.type === 'text' ? 65536 : 4096)
          if (String(value).length > limit) errors[param.name] = `超过 ${limit} 字`
        }
      }
      return errors
    }

    /** 只提交表单里真正有值的字段；类型按参数声明转换，其余交给 Host 再校验。 */
    function collectValues(script, values) {
      const out = {}
      const source = values && typeof values === 'object' ? values : {}
      for (const param of script?.params ?? []) {
        const value = source[param.name]
        if (param.type === 'switch') {
          out[param.name] = value === true
          continue
        }
        if (isBlankValue(value)) continue
        out[param.name] = param.type === 'number' ? Number(value) : String(value)
      }
      return out
    }

    function paramsTextOf(script) {
      return JSON.stringify(script?.params ?? [], null, 2)
    }

    /** 追加一段输出；同流且末条未超过合并上限时拼进去，超预算从头部丢弃并累计 dropped。 */
    function appendOutput(state, stream, text) {
      if (!text) return state
      const current = state && Array.isArray(state.entries) ? state : EMPTY_OUTPUT
      const entries = current.entries.slice()
      const last = entries[entries.length - 1]
      if (last && last.stream === stream && last.text.length < OUTPUT_MERGE_LIMIT) {
        entries[entries.length - 1] = { stream, text: last.text + text }
      } else {
        entries.push({ stream, text })
      }
      let total = 0
      let cut = 0
      for (let index = entries.length - 1; index >= 0; index -= 1) {
        total += entries[index].text.length
        if (total > MAX_OUTPUT_CHARS) {
          cut = index + 1
          break
        }
      }
      if (cut === 0) return { entries, dropped: current.dropped }
      let dropped = current.dropped
      for (let index = 0; index < cut; index += 1) dropped += entries[index].text.length
      return { entries: entries.slice(cut), dropped }
    }

    async function consumeSSE(url, signal, onEvent) {
      const res = await fetch(url, { credentials: 'same-origin', signal })
      if (!res.ok) {
        let message = `连接输出失败（HTTP ${res.status}）`
        try {
          const data = JSON.parse(await res.text())
          message = data.message || data.error || message
        } catch {
          // 非 JSON 响应就用默认文案。
        }
        const error = new Error(message)
        error.status = res.status
        throw error
      }
      if (!res.body) throw new Error('当前环境不支持流式响应')
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        let index
        while ((index = buffer.indexOf('\n\n')) >= 0) {
          const frame = buffer.slice(0, index)
          buffer = buffer.slice(index + 2)
          let event = 'message'
          const dataLines = []
          for (const line of frame.split('\n')) {
            if (line.startsWith(':')) continue
            if (line.startsWith('event:')) event = line.slice(6).trim()
            else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart())
          }
          if (dataLines.length === 0) continue
          let payload = null
          try {
            payload = JSON.parse(dataLines.join('\n'))
          } catch {
            continue
          }
          onEvent(event, payload)
        }
      }
    }

    /**
     * 静默读取某个 run 的两条流尾部：只调用 /stream 的字节偏移读取，不写入输出面板、不改运行数据。
     * 收到 end 立刻中止连接；调用方通过 runId/序号自行丢弃过期结果。
     */
    function readRunTails(runId, offsets = {}) {
      const controller = new AbortController()
      const tails = { stdout: '', stderr: '' }
      let endMeta = null
      let settled = false
      return new Promise((resolve, reject) => {
        const finish = (error) => {
          if (settled) return
          settled = true
          if (!controller.signal.aborted) controller.abort()
          if (error) reject(error)
          else resolve({ tails, meta: endMeta })
        }
        consumeSSE(streamUrl(runId, offsets), controller.signal, (event, payload) => {
          if (settled) return
          if (event === 'text') {
            if ((payload?.stream === 'stdout' || payload?.stream === 'stderr') && typeof payload.text === 'string') {
              tails[payload.stream] += payload.text
            }
          } else if (event === 'status' || event === 'end') {
            if (payload && typeof payload === 'object') endMeta = payload
            if (event === 'end') finish()
          }
        }).then(
          () => finish(),
          (error) => {
            if (controller.signal.aborted) return
            finish(error)
          },
        )
      })
    }

    async function compileDiagnostic(runId) {
      if (!runId) throw new Error('缺少 runId，无法生成诊断。')
      const data = await api(`/run?id=${encodeURIComponent(runId)}`)
      const meta = data?.run
      if (!isDiagnosableRun(meta)) throw new Error('这次运行没有失败，无需生成诊断。')
      const offsets = diagnosticOffsets(meta)
      const result = await readRunTails(runId, offsets)
      const text = buildDiagnosticText(meta, result.tails)
      return { runId: meta.runId ?? runId, meta, offsets, tails: result.tails, text }
    }

    async function copyDiagnosticText(text, clipboard) {
      if (typeof text !== 'string' || !text) return false
      let board = clipboard
      if (board === undefined) {
        try {
          board = typeof navigator !== 'undefined' ? navigator.clipboard : null
        } catch {
          board = null
        }
      }
      if (!board || typeof board.writeText !== 'function') return false
      try {
        await board.writeText(text)
        return true
      } catch {
        return false
      }
    }

    function readImportDir() {
      try {
        return window.localStorage.getItem(IMPORT_DIR_KEY) ?? ''
      } catch {
        return ''
      }
    }

    function rememberImportDir(dir) {
      try {
        window.localStorage.setItem(IMPORT_DIR_KEY, dir)
      } catch {
        // 隐私模式下写不了，忽略。
      }
    }

    function EditPanel(props) {
      const { script, busy, onSave, onCancel } = props
      const [form, setForm] = useState(() => ({
        name: script.name,
        description: script.description ?? '',
        cwd: script.cwd,
        tags: (script.tags ?? []).join(', '),
        encoding: script.encoding ?? 'auto',
        paramsText: paramsTextOf(script),
      }))
      const [error, setError] = useState('')

      const submit = () => {
        let params
        try {
          params = JSON.parse(form.paramsText || '[]')
        } catch (failure) {
          setError(`参数不是合法 JSON：${errorText(failure)}`)
          return
        }
        if (!Array.isArray(params)) {
          setError('参数必须是 JSON 数组')
          return
        }
        if (!form.name.trim()) {
          setError('名称不能为空')
          return
        }
        setError('')
        onSave({
          ...script,
          name: form.name.trim(),
          description: form.description.trim(),
          cwd: form.cwd.trim(),
          tags: form.tags.split(',').map((tag) => tag.trim()).filter(Boolean),
          encoding: form.encoding,
          params: params.map((param) => (param && typeof param === 'object' ? { ...param, inferred: false } : param)),
        })
      }

      return h(
        'div',
        { style: S.form },
        h(
          'div',
          { style: S.formHead },
          h('span', { style: S.label }, '编辑脚本'),
          h('div', { style: S.grow }),
          h('span', { style: S.hint }, '参数推断结果保存后视为已确认'),
        ),
        h(
          'div',
          null,
          h('span', { style: S.smallLabel }, '名称'),
          h('input', { style: S.field, value: form.name, maxLength: 40, onChange: (event) => setForm({ ...form, name: event.target.value }) }),
        ),
        h(
          'div',
          null,
          h('span', { style: S.smallLabel }, '说明'),
          h('input', { style: S.field, value: form.description, onChange: (event) => setForm({ ...form, description: event.target.value }) }),
        ),
        h(
          'div',
          { style: S.grid2 },
          h(
            'div',
            null,
            h('span', { style: S.smallLabel }, '工作目录（绝对路径）'),
            h('input', { style: S.field, value: form.cwd, onChange: (event) => setForm({ ...form, cwd: event.target.value }) }),
          ),
          h(
            'div',
            null,
            h('span', { style: S.smallLabel }, '标签（逗号分隔）'),
            h('input', { style: S.field, value: form.tags, onChange: (event) => setForm({ ...form, tags: event.target.value }) }),
          ),
        ),
        h(
          'div',
          { style: { marginTop: 8 } },
          h('span', { style: S.smallLabel }, '输出编码'),
          h(
            'select',
            { style: S.field, value: form.encoding, onChange: (event) => setForm({ ...form, encoding: event.target.value }) },
            ['auto', 'utf8', 'gbk', 'big5'].map((value) => h('option', { key: value, value }, value)),
          ),
        ),
        h(
          'div',
          { style: { marginTop: 8 } },
          h('span', { style: S.smallLabel }, '参数声明（JSON 数组）'),
          h('textarea', {
            style: S.textarea,
            spellCheck: false,
            value: form.paramsText,
            onChange: (event) => setForm({ ...form, paramsText: event.target.value }),
          }),
        ),
        error ? h('div', { style: { ...S.error, margin: '8px 0 0' } }, error) : null,
        h(
          'div',
          { style: S.row },
          h('button', { type: 'button', style: { ...S.button, ...S.primary, ...(busy ? S.disabled : null) }, disabled: busy, onClick: submit }, busy ? '保存中…' : '保存'),
          h('button', { type: 'button', style: S.button, disabled: busy, onClick: onCancel }, '取消'),
        ),
      )
    }

    function ImportDialog(props) {
      const { revision, onClose, onImported } = props
      const [dir, setDir] = useState(readImportDir)
      const [depth, setDepth] = useState(3)
      const [scanning, setScanning] = useState(false)
      const [adding, setAdding] = useState(false)
      const [scanId, setScanId] = useState('')
      const [candidates, setCandidates] = useState([])
      const [picked, setPicked] = useState(() => new Set())
      const [error, setError] = useState('')
      const [result, setResult] = useState(null)

      useEffect(() => {
        const onKey = (event) => {
          if (event.key === 'Escape' && !isComposingEvent(event)) onClose()
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [onClose])

      const scan = async () => {
        if (scanning) return
        if (!dir.trim()) {
          setError('先填要扫描的目录')
          return
        }
        setScanning(true)
        setError('')
        setResult(null)
        try {
          const data = await postJson('/import/scan', { dir: dir.trim(), depth })
          setCandidates(data.candidates ?? [])
          setPicked(new Set())
          setScanId(data.scanId ?? '')
          rememberImportDir(dir.trim())
        } catch (failure) {
          setError(errorText(failure))
          setCandidates([])
          setScanId('')
        } finally {
          setScanning(false)
        }
      }

      const toggle = (path) => {
        const next = new Set(picked)
        if (next.has(path)) next.delete(path)
        else next.add(path)
        setPicked(next)
      }

      const addPicked = async () => {
        if (picked.size === 0) {
          setError('先勾选要入库的脚本')
          return
        }
        setAdding(true)
        setError('')
        try {
          const items = candidates.filter((candidate) => picked.has(candidate.path)).map((candidate) => ({ path: candidate.path, cwd: candidate.cwd }))
          const data = await postJson('/import/add', { revision, scanId, items })
          setResult(data)
          await onImported(data)
          setCandidates((current) => current.filter((candidate) => !picked.has(candidate.path)))
          setPicked(new Set())
        } catch (failure) {
          setError(errorText(failure))
          if (failure.code === 'stale_registry') {
            await onImported(null)
            onClose()
          } else if (failure.code === 'unknown_scan' || failure.code === 'path_not_scanned') {
            setCandidates([])
            setPicked(new Set())
            setScanId('')
          }
        } finally {
          setAdding(false)
        }
      }

      const toggleAll = () => {
        if (picked.size === candidates.length) setPicked(new Set())
        else setPicked(new Set(candidates.map((candidate) => candidate.path)))
      }

      return h(
        'div',
        { style: S.overlay, onMouseDown: (event) => event.target === event.currentTarget && onClose() },
        h(
          'div',
          { style: S.dialog, role: 'dialog', 'aria-label': '从工作区导入脚本' },
          h(
            'div',
            { style: S.dialogHead },
            h('strong', { style: { fontSize: 13 } }, '从工作区导入'),
            h('div', { style: S.grow }),
            h('button', { type: 'button', style: { ...S.button, ...S.smallButton }, onClick: onClose }, '关闭'),
          ),
          h(
            'div',
            { style: S.dialogBody },
            h(
              'div',
              { style: S.row },
              h('input', {
                style: { ...S.field, flex: '1 1 320px' },
                placeholder: '要扫描的目录，例如 F:\\projects\\demo',
                value: dir,
                onChange: (event) => setDir(event.target.value),
                onKeyDown: (event) => event.key === 'Enter' && !isComposingEvent(event) && !scanning && scan(),
              }),
              h(
                'select',
                { style: { ...S.field, width: 110, flex: '0 0 auto' }, value: depth, onChange: (event) => setDepth(Number(event.target.value)) },
                [1, 2, 3, 4].map((value) => h('option', { key: value, value }, `深度 ${value}`)),
              ),
              h('button', { type: 'button', style: { ...S.button, ...(scanning ? S.disabled : null) }, disabled: scanning, onClick: scan }, scanning ? '扫描中…' : '扫描'),
            ),
            error ? h('div', { style: { ...S.error, margin: '8px 0 0' } }, error) : null,
            result
              ? h(
                  'div',
                  { style: { ...S.notice, margin: '8px 0 0' } },
                  `已入库 ${result.added?.length ?? 0} 个；跳过 ${result.skipped?.length ?? 0} 个` +
                    (result.skipped?.length ? `：\n${result.skipped.map((item) => `· ${item.path ?? ''} ${item.reason}`).join('\n')}` : ''),
                )
              : null,
            candidates.length > 0
              ? h(
                  'div',
                  { style: { ...S.row, marginTop: 12 } },
                  h('button', { type: 'button', style: { ...S.button, ...S.smallButton }, onClick: toggleAll }, picked.size === candidates.length ? '全不选' : '全选'),
                  h('span', { style: S.hint }, `共 ${candidates.length} 个候选，已选 ${picked.size}`),
                )
              : null,
            candidates.map((candidate) =>
              h(
                'label',
                { key: candidate.path, style: S.candidate },
                h('input', { type: 'checkbox', checked: picked.has(candidate.path), onChange: () => toggle(candidate.path), style: { marginTop: 2 } }),
                h(
                  'span',
                  { style: { flex: 1, minWidth: 0 } },
                  h('div', { style: { fontSize: 12 } }, `${candidate.name}`, candidate.params?.length ? h('span', { style: S.hint }, ` · ${candidate.params.length} 个参数`) : null),
                  h('div', { style: S.candidatePath }, candidate.path),
                  candidate.warnings?.length ? h('div', { style: S.warn }, candidate.warnings.join('；')) : null,
                ),
              ),
            ),
            candidates.length === 0 && !scanning ? h('div', { style: { ...S.empty, padding: '16px 4px' } }, '扫描后在这里挑选要入库的 .ps1 / .py / .sh / .cmd / .bat。node_modules、.git、venv、__pycache__ 会跳过。') : null,
          ),
          h(
            'div',
            { style: S.dialogFoot },
            h('span', { style: S.hint }, '入库只登记路径与推断出的参数，不复制文件'),
            h('div', { style: S.grow }),
            h('button', { type: 'button', style: { ...S.button, ...(adding || picked.size === 0 ? S.disabled : null) }, disabled: adding || picked.size === 0, onClick: addPicked }, adding ? '入库中…' : `入库 ${picked.size} 个`),
          ),
        ),
      )
    }

    /** 单个参数控件：7 种类型各走各的分支，值统一由父组件按参数名收集。 */
    function ParamField({ param, value, error, onChange, disabled = false }) {
      const label = param.label || param.name
      const placeHint = param.flag || (param.position !== undefined ? `位置 ${param.position}` : '')
      const head = h(
        'div',
        { style: S.fieldHead },
        h('span', null, label),
        param.required ? h('span', { style: S.requiredMark, title: '必填' }, '*') : null,
        param.inferred ? h('span', { style: S.inferredBadge, title: '从脚本正文推断，请核对' }, '推断') : null,
        placeHint ? h('span', { style: { ...S.fieldHint, marginLeft: 'auto' } }, placeHint) : null,
      )

      let control
      if (param.type === 'switch') {
        control = h(
          'label',
          { style: S.checkboxRow },
          h('input', { type: 'checkbox', checked: value === true, disabled, onChange: (event) => onChange(event.target.checked) }),
          h('span', { style: S.fieldHint }, value === true ? '是' : '否'),
        )
      } else if (param.type === 'enum') {
        const options = (param.values ?? []).map((item) => h('option', { key: item, value: item }, item))
        if (!param.required && param.default === undefined) options.unshift(h('option', { key: '', value: '' }, '（不传）'))
        else if (isBlankValue(value)) options.unshift(h('option', { key: '', value: '' }, '请选择'))
        control = h(
          'select',
          { style: S.field, value: isBlankValue(value) ? '' : String(value), disabled, onChange: (event) => onChange(event.target.value) },
          options,
        )
      } else if (param.type === 'text') {
        control = h('textarea', {
          style: { ...S.textarea, minHeight: 56 },
          spellCheck: false,
          disabled,
          value: isBlankValue(value) ? '' : String(value),
          maxLength: param.maxLength ?? 65536,
          placeholder: param.placeholder || '',
          onChange: (event) => onChange(event.target.value),
        })
      } else {
        const inputProps = {
          style: S.field,
          value: isBlankValue(value) ? '' : String(value),
          placeholder: param.placeholder || '',
          spellCheck: false,
          disabled,
          onChange: (event) => onChange(event.target.value),
        }
        if (param.type === 'number') {
          inputProps.type = 'number'
          if (param.min !== undefined) inputProps.min = param.min
          if (param.max !== undefined) inputProps.max = param.max
          inputProps.step = param.integer ? 1 : 'any'
        } else if (param.type === 'date') {
          inputProps.type = typeof inputProps.value === 'string' && inputProps.value.includes('T') ? 'text' : 'date'
        } else {
          inputProps.type = 'text'
          if (param.maxLength) inputProps.maxLength = param.maxLength
        }
        control = h('input', inputProps)
      }

      return h(
        'div',
        { style: S.fieldBlock },
        head,
        control,
        param.description ? h('div', { style: S.fieldHint }, param.description) : null,
        param.type === 'date' && (param.default === 'today' || param.default === 'now')
          ? h('div', { style: S.fieldHint }, param.default === 'today' ? '留空 = 今天' : '留空 = 现在')
          : null,
        param.type === 'path' ? h('div', { style: S.fieldHint }, '绝对路径；文件不存在时运行可能失败') : null,
        error ? h('div', { style: S.fieldError }, error) : null,
      )
    }

    /** 输出正文只依赖 entries；配合 memo 避免每个 chunk 重渲染整棵历史树。 */
    function OutputBody(props) {
      const { state, style, innerRef, onScroll, isActive } = props
      const entries = state?.entries ?? []
      if (entries.length === 0) {
        return h('pre', { ref: innerRef, style, onScroll }, h('span', { style: { opacity: 0.45 } }, isActive ? '等待输出…' : '尚未运行。'))
      }
      return h(
        'pre',
        { ref: innerRef, style, onScroll },
        entries.map((entry, index) =>
          h('span', { key: index, style: entry.stream === 'stderr' ? { color: 'var(--dsw-alias-danger, #c62828)' } : null }, entry.text),
        ),
      )
    }
    const OutputView = typeof React.memo === 'function' ? React.memo(OutputBody) : OutputBody

    function App() {
      const [scripts, setScripts] = useState([])
      const [revision, setRevision] = useState(0)
      const [errors, setErrors] = useState([])
      const [showArchived, setShowArchived] = useState(false)
      const [selectedId, setSelectedId] = useState('')
      const [filter, setFilter] = useState('')
      const [values, setValues] = useState({})
      const [rememberLast, setRememberLast] = useState(true)
      const [run, setRun] = useState(null)
      const [output, setOutput] = useState(EMPTY_OUTPUT)
      const [history, setHistory] = useState([])
      const [error, setError] = useState('')
      const [notices, setNotices] = useState([])
      const [busy, setBusy] = useState(false)
      const [loading, setLoading] = useState(true)
      const [editing, setEditing] = useState(false)
      const [saving, setSaving] = useState(false)
      const [importOpen, setImportOpen] = useState(false)
      const [enabled, setEnabled] = useState(true)
      const [narrow, setNarrow] = useState(false)
      const [drawerOpen, setDrawerOpen] = useState(false)
      const [diagnostic, setDiagnostic] = useState(null)
      const abortRef = useRef(null)
      const outputRef = useRef(null)
      const stickRef = useRef(true)
      const rootRef = useRef(null)
      const searchRef = useRef(null)
      const sidebarRef = useRef(null)
      const triggerRef = useRef(null)
      const drawerWasOpenRef = useRef(false)
      const startingRef = useRef(false)
      const selectedRef = useRef(null)
      const rememberLastRef = useRef(true)
      const activeRef = useRef(null)
      const submittedRef = useRef(null)
      const pendingRef = useRef([])
      const flushTimerRef = useRef(0)
      const historySeqRef = useRef(0)
      const diagnosticSeqRef = useRef(0)
      const diagnosticTextRef = useRef(null)
      const lineRefs = useRef(new Map())

      const selected = useMemo(() => scripts.find((script) => script.id === selectedId) ?? null, [scripts, selectedId])
      selectedRef.current = selected
      rememberLastRef.current = rememberLast

      const loadScripts = useCallback(async (archived = showArchived) => {
        setLoading(true)
        try {
          const data = await api(`/scripts?audience=page&archived=${archived ? '1' : '0'}`)
          setScripts(data.scripts ?? [])
          setRevision(data.revision ?? 0)
          setErrors(data.errors ?? data.problems ?? [])
          setEnabled(!isReadOnly(data.settings))
          setRememberLast(data.settings?.form?.rememberLast !== false)
          setSelectedId((current) => {
            if (current && (data.scripts ?? []).some((script) => script.id === current)) return current
            return data.scripts?.[0]?.id ?? ''
          })
          setError('')
        } catch (failure) {
          if (failure?.code === 'disabled') setEnabled(false)
          setError(errorText(failure))
        } finally {
          setLoading(false)
        }
      }, [showArchived])

      useEffect(() => {
        loadScripts(showArchived)
      }, [loadScripts, showArchived])

      useEffect(() => {
        const node = rootRef.current
        if (!node) return undefined
        const update = () => setNarrow(isNarrowWidth(node.clientWidth))
        update()
        if (typeof ResizeObserver === 'undefined') {
          if (typeof window === 'undefined') return undefined
          window.addEventListener('resize', update)
          return () => window.removeEventListener('resize', update)
        }
        const observer = new ResizeObserver(update)
        observer.observe(node)
        return () => observer.disconnect()
      }, [])

      useEffect(() => {
        if (!narrow) setDrawerOpen(false)
      }, [narrow])

      useEffect(() => {
        if (!narrow) {
          drawerWasOpenRef.current = false
          return undefined
        }
        if (drawerOpen) {
          drawerWasOpenRef.current = true
          const timer = setTimeout(() => searchRef.current?.focus(), 0)
          return () => clearTimeout(timer)
        }
        if (drawerWasOpenRef.current) {
          drawerWasOpenRef.current = false
          if (!importOpen) triggerRef.current?.focus()
        }
        return undefined
      }, [drawerOpen, importOpen, narrow])

      useEffect(() => {
        if (enabled) return
        setEditing(false)
        setImportOpen(false)
      }, [enabled])

      useEffect(() => {
        setEditing(false)
        const script = selectedRef.current
        if (!script) {
          setValues({})
          return
        }
        setValues(initialValues(script, rememberLast))
      }, [selected?.id, rememberLast])

      const loadHistory = useCallback(async (scriptId) => {
        const seq = ++historySeqRef.current
        if (!scriptId) {
          if (seq === historySeqRef.current) setHistory([])
          return []
        }
        try {
          const data = await api(`/runs?limit=20&scriptId=${encodeURIComponent(scriptId)}`)
          if (seq !== historySeqRef.current) return data.runs ?? []
          const rows = data.runs ?? []
          setHistory(rows)
          return rows
        } catch {
          if (seq === historySeqRef.current) setHistory([])
          return []
        }
      }, [])

      const flushPending = useCallback(() => {
        if (flushTimerRef.current) {
          if (typeof window !== 'undefined' && window.cancelAnimationFrame) window.cancelAnimationFrame(flushTimerRef.current)
          else clearTimeout(flushTimerRef.current)
          flushTimerRef.current = 0
        }
        const chunks = pendingRef.current
        if (chunks.length === 0) return
        pendingRef.current = []
        const activeId = activeRef.current?.runId
        let stdout = 0
        let stderr = 0
        for (const chunk of chunks) {
          if (chunk.stream === 'stderr') stderr += byteLength(chunk.text)
          else stdout += byteLength(chunk.text)
        }
        setOutput((current) => {
          let next = current
          for (const chunk of chunks) next = appendOutput(next, chunk.stream, chunk.text)
          return next
        })
        if (activeId) {
          setRun((current) => {
            if (!current || current.runId !== activeId) return current
            const bytes = current.bytes ?? { stdout: 0, stderr: 0 }
            return {
              ...current,
              bytes: { stdout: (bytes.stdout ?? 0) + stdout, stderr: (bytes.stderr ?? 0) + stderr },
            }
          })
        }
      }, [])

      const queueText = useCallback(
        (stream, text) => {
          if (!text) return
          pendingRef.current.push({ stream, text })
          if (flushTimerRef.current) return
          if (typeof window !== 'undefined' && window.requestAnimationFrame) {
            flushTimerRef.current = window.requestAnimationFrame(() => {
              flushTimerRef.current = 0
              flushPending()
            })
          } else {
            flushTimerRef.current = setTimeout(() => {
              flushTimerRef.current = 0
              flushPending()
            }, 100)
          }
        },
        [flushPending],
      )

      const stopStream = useCallback(() => {
        if (flushTimerRef.current) {
          if (typeof window !== 'undefined' && window.cancelAnimationFrame) window.cancelAnimationFrame(flushTimerRef.current)
          else clearTimeout(flushTimerRef.current)
          flushTimerRef.current = 0
        }
        pendingRef.current = []
        if (abortRef.current) {
          abortRef.current.abort()
          abortRef.current = null
        }
      }, [])

      const watch = useCallback(
        async (runId, options = {}) => {
          stopStream()
          const controller = new AbortController()
          abortRef.current = controller
          const scriptId = options.scriptId ?? selectedRef.current?.id ?? ''
          activeRef.current = { runId, scriptId }
          const offsets = {
            stdout: Math.max(0, Number(options.fromStdout) || 0),
            stderr: Math.max(0, Number(options.fromStderr) || 0),
          }
          let attempt = 0
          try {
            for (;;) {
              if (controller.signal.aborted) return
              let ended = false
              let sawEvent = false
              try {
                await consumeSSE(streamUrl(runId, offsets), controller.signal, (event, payload) => {
                  if (controller.signal.aborted) return
                  if (!shouldAcceptEvent(activeRef.current?.runId, runId)) return
                  sawEvent = true
                  if (event === 'text') {
                    if (payload.stream === 'stdout' || payload.stream === 'stderr') {
                      offsets[payload.stream] = Number(payload.offset) || offsets[payload.stream]
                    }
                    queueText(payload.stream, payload.text)
                  } else if (event === 'status') {
                    setRun((current) => ({ ...(current ?? {}), ...payload }))
                  } else if (event === 'end') {
                    ended = true
                    setRun((current) => ({ ...(current ?? {}), ...payload }))
                    flushPending()
                    setBusy(false)
                    if (activeRef.current?.runId === runId) activeRef.current = null
                    loadHistory(scriptId)
                    if (
                      rememberLastRef.current &&
                      payload.status === 'exited' &&
                      payload.exitCode === 0 &&
                      submittedRef.current?.scriptId === scriptId
                    ) {
                      const submitted = submittedRef.current.values
                      setScripts((current) =>
                        current.map((script) =>
                          script.id === scriptId ? { ...script, lastValues: mergeLastValues(script, submitted) } : script,
                        ),
                      )
                    }
                  }
                })
              } catch (failure) {
                if (controller.signal.aborted) return
                if (!isRetryableError(failure) || attempt >= MAX_RECONNECTS) {
                  flushPending()
                  setBusy(false)
                  setError(isRetryableError(failure) ? '输出连接已断开，可点历史重新观看。' : streamErrorText(failure))
                  activeRef.current = null
                  return
                }
                await delay(nextReconnectDelay(attempt), controller.signal)
                attempt += 1
                continue
              }
              if (ended) return
              if (controller.signal.aborted) return
              if (sawEvent) attempt = 0
              if (attempt >= MAX_RECONNECTS) {
                flushPending()
                setBusy(false)
                setError('输出连接已断开，可点历史重新观看。')
                activeRef.current = null
                return
              }
              await delay(nextReconnectDelay(attempt), controller.signal)
              attempt += 1
            }
          } finally {
            if (abortRef.current === controller) abortRef.current = null
          }
        },
        [flushPending, loadHistory, queueText, stopStream],
      )

      useEffect(() => {
        const scriptId = selected?.id
        stopStream()
        activeRef.current = null
        submittedRef.current = null
        setBusy(false)
        setRun(null)
        setOutput(EMPTY_OUTPUT)
        diagnosticSeqRef.current += 1
        setDiagnostic(null)
        let cancelled = false
        loadHistory(scriptId).then((rows) => {
          if (cancelled || !scriptId) return
          if (selectedRef.current?.id !== scriptId) return
          const target = pickLatestRunning(rows)
          if (!target) return
          setRun(target)
          setBusy(true)
          watch(target.runId, { scriptId }).catch(() => {})
        })
        return () => {
          cancelled = true
        }
      }, [loadHistory, selected?.id, stopStream, watch])

      useEffect(() => () => stopStream(), [stopStream])

      const applySaved = useCallback((data) => {
        if (!data) return
        setRevision(data.revision ?? revision)
        const saved = data.script
        if (saved?.id) {
          setScripts((current) => current.map((script) => (script.id === saved.id ? saved : script)))
          setSelectedId(saved.id)
          setValues((current) => reconcileValues(saved, current))
        }
        if (data.warnings?.length) setNotices(data.warnings)
        else setNotices([])
      }, [revision])

      const handleWriteError = useCallback(
        async (failure) => {
          if (failure.code === 'stale_registry') {
            await loadScripts(showArchived)
            setEditing(false)
            setError('清单已在别处更新，页面已刷新，请重新操作。')
            return
          }
          setError(errorText(failure))
        },
        [loadScripts, showArchived],
      )

      const saveEdit = useCallback(
        async (script) => {
          if (!enabled) {
            setError('只读模式：脚本运行器已在设置中停用。')
            return
          }
          setSaving(true)
          setError('')
          try {
            const data = await postJson('/scripts/save', { revision, script })
            applySaved(data)
            setEditing(false)
            await loadScripts(showArchived)
          } catch (failure) {
            await handleWriteError(failure)
          } finally {
            setSaving(false)
          }
        },
        [applySaved, enabled, handleWriteError, loadScripts, revision, showArchived],
      )

      const archiveSelected = useCallback(async () => {
        if (!selected) return
        if (!enabled) {
          setError('只读模式：脚本运行器已在设置中停用。')
          return
        }
        if (!window.confirm(`归档「${selected.name}」？归档后不再出现在运行列表，可随时恢复。`)) return
        setError('')
        try {
          const data = await postJson('/scripts/delete', { revision, id: selected.id })
          setRevision(data.revision ?? revision)
          await loadScripts(showArchived)
          setNotices([`已归档「${selected.name}」`])
        } catch (failure) {
          await handleWriteError(failure)
        }
      }, [enabled, handleWriteError, loadScripts, revision, selected, showArchived])

      const restoreSelected = useCallback(async () => {
        if (!selected) return
        if (!enabled) {
          setError('只读模式：脚本运行器已在设置中停用。')
          return
        }
        setError('')
        try {
          const data = await postJson('/scripts/restore', { revision, id: selected.id })
          setRevision(data.revision ?? revision)
          setNotices([`已恢复「${selected.name}」`])
          await loadScripts(showArchived)
        } catch (failure) {
          await handleWriteError(failure)
        }
      }, [enabled, handleWriteError, loadScripts, revision, selected, showArchived])

      const startRun = useCallback(async () => {
        if (!enabled) {
          setError('只读模式：脚本运行器已在设置中停用。')
          return
        }
        if (!selected) return
        const issues = validateValues(selected, values)
        const names = Object.keys(issues)
        if (names.length > 0) {
          setError(`还有 ${names.length} 个参数需要修正：${names.join('、')}`)
          return
        }
        // 键盘长按会连续触发 keydown；在后端返回 runId 前用 ref 挡住重复提交。
        if (startingRef.current) return
        startingRef.current = true
        setBusy(true)
        setError('')
        setOutput(EMPTY_OUTPUT)
        diagnosticSeqRef.current += 1
        setDiagnostic(null)
        try {
          const payload = collectValues(selected, values)
          submittedRef.current = { scriptId: selected.id, values: payload }
          const data = await postJson('/run', { scriptId: selected.id, values: payload })
          setRun({ runId: data.runId, scriptId: selected.id, scriptName: selected.name, status: data.status })
          setHistory((current) => [
            { runId: data.runId, scriptId: selected.id, scriptName: selected.name, status: data.status, queuedAt: new Date().toISOString(), argv: [], bytes: { stdout: 0, stderr: 0 } },
            ...current,
          ])
          watch(data.runId, { scriptId: selected.id })
        } catch (failure) {
          submittedRef.current = null
          setBusy(false)
          setError(errorText(failure))
        } finally {
          startingRef.current = false
        }
      }, [enabled, selected, values, watch])

      const killRun = useCallback(async () => {
        if (!enabled) {
          setError('只读模式：脚本运行器已在设置中停用。')
          return
        }
        if (!run?.runId) return
        try {
          const data = await postJson('/kill', { runId: run.runId })
          setRun((current) => ({ ...(current ?? {}), ...(data.run ?? {}) }))
        } catch (failure) {
          setError(errorText(failure))
        }
      }, [enabled, run?.runId])

      const replay = useCallback(
        async (historyRun) => {
          setError('')
          setBusy(historyRun.status === 'running' || historyRun.status === 'queued')
          submittedRef.current = null
          stopStream()
          setOutput(EMPTY_OUTPUT)
          diagnosticSeqRef.current += 1
          setDiagnostic(null)
          try {
            const data = await api(`/run?id=${encodeURIComponent(historyRun.runId)}`)
            setRun(data.run)
            const bytes = data.run?.bytes ?? {}
            watch(historyRun.runId, {
              scriptId: historyRun.scriptId ?? selectedRef.current?.id ?? '',
              fromStdout: Math.max(0, (bytes.stdout ?? 0) - REPLAY_TAIL_BYTES),
              fromStderr: Math.max(0, (bytes.stderr ?? 0) - REPLAY_TAIL_BYTES),
            })
          } catch (failure) {
            setBusy(false)
            setError(errorText(failure))
          }
        },
        [stopStream, watch],
      )

      const activeRunId = run?.runId ?? ''
      const active = pickActiveRun(run, history, activeRunId)
      const isActive = busy || active?.status === 'running' || active?.status === 'queued'

      const showDiagnostic = async () => {
        const runId = active?.runId
        if (!runId || !isDiagnosableRun(active) || isActive) return
        const seq = diagnosticSeqRef.current + 1
        diagnosticSeqRef.current = seq
        setDiagnostic({ runId, phase: 'loading', text: '', error: '', copied: false, manual: false })
        try {
          const result = await compileDiagnostic(runId)
          if (diagnosticSeqRef.current !== seq) return
          const copied = await copyDiagnosticText(result.text)
          if (diagnosticSeqRef.current !== seq) return
          setDiagnostic({ runId, phase: 'ready', text: result.text, error: '', copied, manual: !copied })
        } catch (failure) {
          if (diagnosticSeqRef.current !== seq) return
          setDiagnostic({ runId, phase: 'error', text: '', error: errorText(failure), copied: false, manual: false })
        }
      }
      const issues = useMemo(() => validateValues(selected, values), [selected, values])
      const issueCount = Object.keys(issues).length
      const filtered = useMemo(() => {
        const keyword = filter.trim().toLowerCase()
        if (!keyword) return scripts
        return scripts.filter((script) => `${script.name} ${script.id} ${script.cwd} ${(script.tags ?? []).join(' ')}`.toLowerCase().includes(keyword))
      }, [scripts, filter])

      const openImport = useCallback(() => {
        if (!enabled) {
          setError('只读模式：脚本运行器已在设置中停用。')
          return
        }
        if (narrow) setDrawerOpen(false)
        setImportOpen(true)
      }, [enabled, narrow])

      const selectScript = useCallback(
        (id) => {
          setSelectedId(id)
          if (narrow) setDrawerOpen(false)
        },
        [narrow],
      )

      const toggleDrawer = () => {
        setDrawerOpen((open) => !open)
      }

      const onDrawerKeyDown = useCallback((event) => {
        if (event.key !== 'Tab' || !narrow || !drawerOpen) return
        const node = sidebarRef.current
        if (!node) return
        const focusables = Array.from(
          node.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'),
        ).filter((item) => item.getClientRects().length > 0)
        if (focusables.length === 0) return
        const index = focusables.indexOf(document.activeElement)
        if (event.shiftKey) {
          if (index <= 0) {
            event.preventDefault()
            focusables[focusables.length - 1].focus()
          }
        } else if (index < 0 || index === focusables.length - 1) {
          event.preventDefault()
          focusables[0].focus()
        }
      }, [drawerOpen, narrow])

      const onSearchKeyDown = (event) => {
        if (isComposingEvent(event)) return
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          const ids = filtered.map((script) => script.id)
          setSelectedId((current) => stepSelection(ids, current, event.key === 'ArrowDown' ? 1 : -1))
          return
        }
        if (event.key === 'Enter' && narrow && filtered.length > 0) {
          event.preventDefault()
          const ids = filtered.map((script) => script.id)
          setSelectedId((current) => selectionOnEnter(ids, current))
          setDrawerOpen(false)
        }
      }

      useEffect(() => {
        if (typeof window === 'undefined') return undefined
        const onKeyDown = (event) => {
          if (isComposingEvent(event)) return
          if (event.key === 'Tab' && narrow && drawerOpen) {
            onDrawerKeyDown(event)
            return
          }
          if (isSearchShortcut(event)) {
            if (importOpen) return
            event.preventDefault()
            if (narrow) {
              setDrawerOpen(true)
              if (drawerOpen) searchRef.current?.focus()
            } else {
              searchRef.current?.focus()
            }
            return
          }
          if (isRunShortcut(event)) {
            if (!enabled || isActive || !selected || selected.archived || editing || importOpen) return
            event.preventDefault()
            startRun()
            return
          }
          if (event.key !== 'Escape') return
          if (importOpen) {
            event.preventDefault()
            setImportOpen(false)
          } else if (narrow && drawerOpen) {
            event.preventDefault()
            setDrawerOpen(false)
          } else if (editing) {
            event.preventDefault()
            setEditing(false)
          }
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
      }, [drawerOpen, editing, enabled, importOpen, isActive, narrow, onDrawerKeyDown, selected, startRun])

      const headerStyle = narrow ? { ...S.header, padding: '8px 10px', gap: 6 } : S.header
      const formGridStyle = narrow ? { ...S.formGrid, gridTemplateColumns: '1fr' } : S.formGrid
      const formStyle = narrow ? { ...S.form, padding: '8px 10px', maxHeight: '42vh', overflowY: 'auto' } : S.form
      const scriptHeadStyle = narrow ? { ...S.scriptHead, padding: '10px 10px 6px' } : S.scriptHead
      const outputStyle = narrow ? { ...S.output, padding: '8px 10px 12px' } : S.output
      const outputHeadStyle = narrow ? { ...S.outputHead, padding: '6px 10px', flexWrap: 'wrap', rowGap: 2 } : S.outputHead
      const historyWrapStyle = narrow ? { ...S.historyWrap, maxHeight: 132 } : S.historyWrap
      const historyHeadStyle = narrow ? { ...S.historyHead, padding: '6px 10px' } : S.historyHead
      const sidebarStyle = narrow
        ? {
            ...S.sidebar,
            position: 'absolute',
            top: 0,
            bottom: 0,
            left: 0,
            width: 'min(300px, 88%)',
            zIndex: 40,
            background: 'var(--dsw-alias-bg-layer-2, #fff)',
            boxShadow: '0 12px 40px rgba(0,0,0,0.3)',
            ...(drawerOpen ? null : { display: 'none' }),
          }
        : S.sidebar

      useEffect(() => {
        if (!selectedId) return
        const node = lineRefs.current.get(selectedId)
        if (node && typeof node.scrollIntoView === 'function') node.scrollIntoView({ block: 'nearest' })
      }, [selectedId, filter])

      useEffect(() => {
        const node = outputRef.current
        if (!node) return
        if (stickRef.current) node.scrollTop = node.scrollHeight
      }, [output])

      const onOutputScroll = () => {
        const node = outputRef.current
        if (!node) return
        stickRef.current = node.scrollHeight - node.scrollTop - node.clientHeight < 48
      }

      const syncBackgroundInert = useCallback(
        (node) => {
          if (node) node.inert = Boolean(narrow && drawerOpen)
        },
        [drawerOpen, narrow],
      )

      return h(
        'div',
        { ref: rootRef, style: S.root },
        h(
          'div',
          { style: headerStyle },
          narrow
            ? h(
                'button',
                {
                  ref: triggerRef,
                  type: 'button',
                  style: { ...S.button, ...S.smallButton },
                  onClick: toggleDrawer,
                  'aria-label': '脚本列表',
                  'aria-expanded': drawerOpen ? 'true' : 'false',
                  'aria-controls': 'script-runner-sidebar',
                  title: `脚本列表（${isMacPlatform ? '⌘' : 'Ctrl'} + K）`,
                },
                '☰',
              )
            : null,
          h(Icon, { size: 16 }),
          h('div', { style: S.title }, '脚本'),
          h('div', { style: S.grow }),
          narrow ? null : h('span', { style: S.hint }, loading ? '加载中…' : `${scripts.length} 个脚本 · revision ${revision}`),
          h(
            'button',
            {
              type: 'button',
              style: { ...S.button, ...(enabled ? null : S.disabled) },
              disabled: !enabled,
              onClick: openImport,
              title: enabled ? '' : '只读模式：不能导入',
            },
            narrow ? '导入' : '从工作区导入',
          ),
          h('button', { type: 'button', style: { ...S.button, ...(loading ? S.disabled : null) }, disabled: loading, onClick: () => loadScripts(showArchived) }, '刷新'),
        ),
        enabled
          ? null
          : h(
              'div',
              { style: S.readonlyBanner, role: 'status', ref: syncBackgroundInert },
              h('strong', null, '只读模式'),
              h('span', null, 'settings.json 的 enabled=false，运行、编辑、导入、归档都已停用；仍可查看清单与历史输出。'),
              h('button', { type: 'button', style: { ...S.button, ...S.smallButton, marginLeft: 'auto' }, onClick: () => loadScripts(showArchived) }, '重新检查'),
            ),
        error ? h('div', { style: S.error, ref: syncBackgroundInert }, error) : null,
        notices.length > 0
          ? h(
              'div',
              { style: S.notice, ref: syncBackgroundInert },
              notices.join('\n'),
              h('div', { style: { marginTop: 4 } }, h('button', { type: 'button', style: { ...S.button, ...S.smallButton }, onClick: () => setNotices([]) }, '知道了')),
            )
          : null,
        h(
          'div',
          { style: S.body },
          narrow && drawerOpen
            ? h('div', { style: S.backdrop, onClick: () => setDrawerOpen(false), 'aria-hidden': 'true' })
            : null,
          h(
            'div',
            {
              id: 'script-runner-sidebar',
              ref: sidebarRef,
              style: sidebarStyle,
              ...(narrow && drawerOpen ? { role: 'dialog', 'aria-modal': 'true', 'aria-label': '脚本列表' } : null),
            },
            h('input', {
              ref: searchRef,
              style: S.search,
              placeholder: '搜索名称 / 路径 / 标签',
              value: filter,
              onChange: (event) => setFilter(event.target.value),
              onKeyDown: onSearchKeyDown,
            }),
            h(
              'div',
              { style: S.filterRow },
              h(
                'span',
                {
                  style: { ...S.filterTab, ...(showArchived ? null : S.filterTabActive) },
                  onClick: () => setShowArchived(false),
                  onKeyDown: (event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      setShowArchived(false)
                    }
                  },
                  role: 'button',
                  tabIndex: 0,
                  'aria-pressed': showArchived ? 'false' : 'true',
                },
                '在用的',
              ),
              h(
                'span',
                {
                  style: { ...S.filterTab, ...(showArchived ? S.filterTabActive : null) },
                  onClick: () => setShowArchived(true),
                  onKeyDown: (event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault()
                      setShowArchived(true)
                    }
                  },
                  role: 'button',
                  tabIndex: 0,
                  'aria-pressed': showArchived ? 'true' : 'false',
                },
                '已归档',
              ),
              h('span', { style: { ...S.hint, marginLeft: 'auto', alignSelf: 'center' } }, '↑↓ 选择'),
            ),
            h(
              'div',
              {
                style: S.scriptList,
                tabIndex: 0,
                'aria-label': '脚本列表，方向键选择',
                onKeyDown: (event) => {
                  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
                  event.preventDefault()
                  const ids = filtered.map((script) => script.id)
                  setSelectedId((current) => stepSelection(ids, current, event.key === 'ArrowDown' ? 1 : -1))
                },
              },
              filtered.length === 0
                ? h('div', { style: S.empty }, loading ? '正在读取脚本清单…' : showArchived ? '没有归档的脚本。' : '还没有脚本。点上方「从工作区导入」，或让 Agent 用 script_add 入库。')
                : filtered.map((script) =>
                    h(
                      'div',
                      {
                        key: script.id,
                        ref: (node) => {
                          if (node) lineRefs.current.set(script.id, node)
                          else lineRefs.current.delete(script.id)
                        },
                        style: { ...S.scriptItem, ...(script.id === selectedId ? S.scriptItemActive : null) },
                        onClick: () => selectScript(script.id),
                        onKeyDown: (event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault()
                            selectScript(script.id)
                          }
                        },
                        role: 'button',
                        tabIndex: 0,
                        'aria-current': script.id === selectedId ? 'true' : undefined,
                        title: script.cwd,
                      },
                      h('div', { style: S.scriptName }, script.name),
                      h('div', { style: S.scriptMeta }, `${script.id} · ${script.params?.length ?? 0} 参数 · ${sourceLabel(script.source)}`),
                    ),
                  ),
            ),
          ),
          h(
            'div',
            { style: S.main, ref: syncBackgroundInert },
            selected
              ? h(
                  'div',
                  { style: scriptHeadStyle },
                  h(
                    'div',
                    { style: S.scriptTitle },
                    h('span', null, selected.name),
                    selected.archived ? h('span', { style: S.pill }, '已归档') : isActive ? h('span', { style: S.pill }, '运行中') : null,
                    h('span', { style: { ...S.pill, ...S.pillAccent } }, sourceLabel(selected.source)),
                    h('div', { style: S.grow }),
                    selected.archived
                      ? h(
                          'button',
                          {
                            type: 'button',
                            style: { ...S.button, ...(enabled ? null : S.disabled) },
                            disabled: !enabled,
                            title: enabled ? '' : '只读模式：不能恢复',
                            onClick: restoreSelected,
                          },
                          '恢复',
                        )
                      : h(
                          'button',
                          {
                            type: 'button',
                            style: { ...S.button, ...(enabled ? null : S.disabled) },
                            disabled: !enabled,
                            title: enabled ? '' : '只读模式：不能编辑',
                            onClick: () => setEditing((value) => !value),
                          },
                          editing ? '收起编辑' : '编辑',
                        ),
                    selected.archived
                      ? null
                      : h(
                          'button',
                          {
                            type: 'button',
                            style: { ...S.button, ...S.danger, ...(enabled ? null : S.disabled) },
                            disabled: !enabled,
                            title: enabled ? '' : '只读模式：不能归档',
                            onClick: archiveSelected,
                          },
                          '归档',
                        ),
                  ),
                  selected.description ? h('div', { style: S.desc }, selected.description) : null,
                  h('div', { style: S.cmd, title: `${selected.command?.[0] ?? ''}` }, `${selected.command?.join(' ') ?? ''}  ·  ${selected.cwd}`),
                )
              : h('div', { style: S.empty }, showArchived ? '从左侧选一个已归档的脚本。' : '从左侧选一个脚本，或从工作区导入。'),
            selected && editing && !selected.archived
              ? h(EditPanel, { key: selected.id, script: selected, busy: saving, onSave: saveEdit, onCancel: () => setEditing(false) })
              : null,
            selected && !selected.archived
              ? h(
                  'div',
                  { style: S.split },
                  h(
                    'div',
                    { style: formStyle },
                    h(
                      'div',
                      { style: S.formHead },
                      h('span', { style: S.label }, selected.params?.length ? `${selected.params.length} 个参数` : '无参数'),
                      issueCount > 0 ? h('span', { style: S.fieldError }, `${issueCount} 项待修正`) : null,
                      h('div', { style: S.grow }),
                      h(
                        'button',
                        {
                          type: 'button',
                          style: { ...S.button, ...(enabled ? null : S.disabled) },
                          disabled: !enabled,
                          title: enabled ? '' : '只读模式：不能修改参数',
                          onClick: () => setValues(initialValues(selected, rememberLast)),
                        },
                        '重置为默认',
                      ),
                    ),
                    (selected.params ?? []).some((param) => param.inferred)
                      ? h('div', { style: S.banner }, '有参数是从脚本正文推断出来的（标「推断」），请核对后再运行。确认无误可点「编辑 → 保存」，推断标记会清除。')
                      : null,
                    (selected.params ?? []).length > 0
                      ? h(
                          'div',
                          { style: formGridStyle },
                          (selected.params ?? []).map((param) =>
                            h(ParamField, {
                              key: param.name,
                              param,
                              value: values[param.name],
                              error: issues[param.name],
                              disabled: !enabled,
                              onChange: (next) => setValues((current) => ({ ...current, [param.name]: next })),
                            }),
                          ),
                        )
                      : h('div', { style: S.fieldHint }, '这个脚本没有声明参数，直接运行即可。'),
                    h(
                      'div',
                      { style: S.row },
                      h(
                        'button',
                        {
                          type: 'button',
                          style: { ...S.button, ...S.primary, ...(!enabled || isActive || issueCount > 0 ? S.disabled : null) },
                          disabled: !enabled || isActive || issueCount > 0,
                          title: !enabled ? '只读模式：不能运行' : `运行（${runShortcutLabel(isMacPlatform)}）`,
                          onClick: startRun,
                        },
                        isActive ? '运行中…' : '运行',
                        enabled && !isActive
                          ? h('span', { key: 'kbd', style: S.kbd }, isMacPlatform ? '⌘↵' : 'Ctrl↵')
                          : null,
                      ),
                      isActive
                        ? h(
                            'button',
                            {
                              type: 'button',
                              style: { ...S.button, ...S.danger, ...(enabled ? null : S.disabled) },
                              disabled: !enabled,
                              title: enabled ? '' : '只读模式：不能中断',
                              onClick: killRun,
                            },
                            '中断',
                          )
                        : null,
                      h('div', { style: S.grow }),
                      active?.runId ? h('span', { style: S.hint, title: active.runId }, statusLabel(active)) : null,
                      active?.durationMs ? h('span', { style: S.hint }, formatDuration(active.durationMs)) : null,
                      active && isDiagnosableRun(active) && !isActive
                        ? h(
                            'button',
                            {
                              type: 'button',
                              style: {
                                ...S.button,
                                padding: '2px 8px',
                                ...(diagnostic?.runId === active.runId && diagnostic.phase === 'loading' ? S.disabled : null),
                              },
                              disabled: diagnostic?.runId === active.runId && diagnostic.phase === 'loading',
                              title: '生成一段 ≤4KB 的诊断摘要并复制；只静默读日志尾部，不写入会话日志',
                              onClick: showDiagnostic,
                            },
                            '让 agent 看',
                          )
                        : null,
                    ),
                    diagnostic && active && diagnostic.runId === active.runId
                      ? h(
                          'div',
                          {
                            style: {
                              marginTop: 8,
                              padding: '8px 10px',
                              borderRadius: 6,
                              border: '1px solid rgba(127,127,127,0.25)',
                              background: 'rgba(127,127,127,0.06)',
                              fontSize: 12,
                              lineHeight: 1.5,
                            },
                          },
                          h(
                            'div',
                            { style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
                            diagnostic.phase === 'loading'
                              ? h('span', { style: S.hint, role: 'status' }, '正在静默读取 stderr / stdout 尾部并生成诊断摘要…')
                              : diagnostic.phase === 'error'
                                ? h(
                                    'span',
                                    { role: 'status', style: { color: 'var(--dsw-alias-danger, #c62828)' } },
                                    `生成诊断失败：${diagnostic.error}`,
                                  )
                                : h(
                                    'span',
                                    { style: S.hint, role: 'status' },
                                    diagnostic.copied
                                      ? `已复制诊断摘要（${byteLength(diagnostic.text)} 字节）。粘贴到对话里发给 agent 即可。`
                                      : '剪贴板不可用，请手动全选复制下面的诊断文本。',
                                  ),
                            h('div', { style: S.grow }),
                            diagnostic.phase === 'ready'
                              ? h(
                                  'button',
                                  {
                                    type: 'button',
                                    style: { ...S.button, padding: '2px 8px' },
                                    onClick: async () => {
                                      const text = diagnostic.text
                                      const ok = await copyDiagnosticText(text)
                                      setDiagnostic((current) =>
                                        current && current.text === text ? { ...current, copied: ok, manual: !ok } : current,
                                      )
                                    },
                                  },
                                  diagnostic.copied ? '再复制一次' : '重试复制',
                                )
                              : null,
                            diagnostic.phase === 'ready' && diagnostic.manual
                              ? h(
                                  'button',
                                  {
                                    type: 'button',
                                    style: { ...S.button, padding: '2px 8px' },
                                    onClick: () => {
                                      const node = diagnosticTextRef.current
                                      if (!node) return
                                      node.focus()
                                      node.select()
                                    },
                                  },
                                  '全选',
                                )
                              : null,
                            diagnostic.phase !== 'loading'
                              ? h(
                                  'button',
                                  {
                                    type: 'button',
                                    style: { ...S.button, padding: '2px 8px' },
                                    onClick: () => {
                                      diagnosticSeqRef.current += 1
                                      setDiagnostic(null)
                                    },
                                  },
                                  '关闭',
                                )
                              : null,
                          ),
                          diagnostic.phase === 'ready' && diagnostic.manual
                            ? h('textarea', {
                                ref: diagnosticTextRef,
                                readOnly: true,
                                value: diagnostic.text,
                                'aria-label': '诊断文本（可手动全选复制）',
                                style: { ...S.textarea, minHeight: 120, maxHeight: 260, marginTop: 6, fontSize: 11, lineHeight: 1.4 },
                                onFocus: (event) => event.target.select(),
                              })
                            : null,
                        )
                      : null,
                  ),
                  h(
                    'div',
                    { style: S.outputWrap },
                    h(
                      'div',
                      { style: outputHeadStyle },
                      h('span', null, '输出'),
                      output.dropped > 0 ? h('span', { style: S.hint }, `已省略前 ${output.dropped} 字`) : null,
                      h('div', { style: S.grow }),
                      active?.bytes ? h('span', null, `stdout ${active.bytes.stdout ?? 0} B · stderr ${active.bytes.stderr ?? 0} B`) : null,
                      active?.truncated ? h('span', { style: { color: 'var(--dsw-alias-danger, #c62828)' } }, '已截断') : null,
                    ),
                    h(OutputView, { state: output, style: outputStyle, innerRef: outputRef, onScroll: onOutputScroll, isActive }),
                  ),
                  h(
                    'div',
                    { style: historyWrapStyle },
                    h(
                      'div',
                      { style: historyHeadStyle },
                      h('span', null, '历史'),
                      h('div', { style: S.grow }),
                      h('button', { type: 'button', style: { ...S.button, padding: '2px 8px' }, onClick: () => loadHistory(selected.id) }, '刷新'),
                    ),
                    h(
                      'div',
                      { style: S.historyList },
                      history.length === 0
                        ? h('div', { style: { ...S.empty, padding: '6px 8px' } }, '还没有运行记录。')
                        : history.map((item) =>
                            h(
                              'div',
                              {
                                key: item.runId,
                                style: { ...S.historyItem, ...(item.runId === activeRunId ? S.scriptItemActive : null) },
                                onClick: () => replay(item),
                                onKeyDown: (event) => {
                                  if ((event.key === 'Enter' || event.key === ' ') && event.target === event.currentTarget) {
                                    event.preventDefault()
                                    replay(item)
                                  }
                                },
                                role: 'button',
                                tabIndex: 0,
                                title: (item.argv ?? []).join(' '),
                              },
                              h('span', { style: { opacity: 0.6, flex: '0 0 auto' } }, formatTime(item.startedAt || item.queuedAt)),
                              h('span', { style: { flex: '1 1 auto', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, item.scriptName || item.scriptId || item.runId),
                              h('span', { style: { flex: '0 0 auto', opacity: 0.7 } }, statusLabel(item)),
                              item.values && Object.keys(item.values).length > 0
                                ? h(
                                    'button',
                                    {
                                      type: 'button',
                                      style: { ...S.button, ...S.smallButton, flex: '0 0 auto' },
                                      title: '用这次的值回填表单（不直接运行）',
                                      onClick: (event) => {
                                        event.stopPropagation()
                                        setValues({ ...item.values })
                                        setError('')
                                      },
                                    },
                                    '填入',
                                  )
                                : null,
                              h('span', { style: { flex: '0 0 auto', opacity: 0.55, minWidth: 42, textAlign: 'right' } }, formatDuration(item.durationMs)),
                            ),
                          ),
                    ),
                  ),
                )
              : null,
          ),
        ),
        errors.length > 0
          ? h(
              'div',
              { style: { ...S.error, marginBottom: 8 } },
              `registry.json 有 ${errors.length} 个问题：\n${errors.map((problem) => `· ${problem.id ?? ''} ${problem.message}`).join('\n')}`,
            )
          : null,
        importOpen && enabled
          ? h(ImportDialog, {
              revision,
              onClose: () => setImportOpen(false),
              onImported: async (data) => {
                if (data?.revision !== undefined) setRevision(data.revision)
                if (data?.added?.length) setNotices(data.added.flatMap((entry) => entry.warnings ?? []))
                if (data === null) await loadScripts(showArchived)
                else {
                  setShowArchived(false)
                  await loadScripts(false)
                }
              },
            })
          : null,
      )
    }

    return {
      inject: ['slots'],
      __test: {
        initialValues,
        validateValues,
        collectValues,
        isDateText,
        isNarrowWidth,
        isReadOnly,
        isRunShortcut,
        isSearchShortcut,
        stepSelection,
        selectionOnEnter,
        isComposingEvent,
        runShortcutLabel,
        appendOutput,
        statusLabel,
        formatDuration,
        pickLatestRunning,
        pickActiveRun,
        shouldAcceptEvent,
        streamUrl,
        nextReconnectDelay,
        isRetryableError,
        mergeLastValues,
        reconcileValues,
        byteLength,
        isDiagnosableRun,
        diagnosticOffsets,
        buildDiagnosticText,
        readRunTails,
        compileDiagnostic,
        copyDiagnosticText,
      },
      apply(ctx) {
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 20, label: '脚本' }, Icon),
        )
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID }, App))
      },
    }
  },
})
