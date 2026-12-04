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
    const IMPORT_DIR_KEY = 'dsh-script-runner.import-dir'

    const mono = 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, "Liberation Mono", monospace'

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
        gap: 8,
        padding: '10px 14px',
        borderBottom: '1px solid rgba(127,127,127,0.18)',
        flex: '0 0 auto',
      },
      title: { fontSize: 14, fontWeight: 600, marginRight: 4 },
      grow: { flex: 1, minWidth: 0 },
      body: { flex: '1 1 auto', minHeight: 0, display: 'flex' },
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
      formGrid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(250px, 1fr))', gap: 10, marginTop: 4 },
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
      grid2: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, marginTop: 8 },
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
      if (ms < 60000) return `${(ms / 1000).toFixed(1)}s`
      return `${Math.floor(ms / 60000)}m${Math.round((ms % 60000) / 1000)}s`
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

    function appendOutput(list, stream, text) {
      if (!text) return list
      const next = list.concat([{ stream, text }])
      let total = 0
      for (let index = next.length - 1; index >= 0; index -= 1) {
        total += next[index].text.length
        if (total > MAX_OUTPUT_CHARS) return next.slice(index + 1)
      }
      return next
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
        throw new Error(message)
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
      const [candidates, setCandidates] = useState([])
      const [picked, setPicked] = useState(() => new Set())
      const [error, setError] = useState('')
      const [result, setResult] = useState(null)

      useEffect(() => {
        const onKey = (event) => {
          if (event.key === 'Escape') onClose()
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [onClose])

      const scan = async () => {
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
          rememberImportDir(dir.trim())
        } catch (failure) {
          setError(errorText(failure))
          setCandidates([])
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
          const data = await postJson('/import/add', { revision, items })
          setResult(data)
          await onImported(data)
          setCandidates((current) => current.filter((candidate) => !picked.has(candidate.path)))
          setPicked(new Set())
        } catch (failure) {
          setError(errorText(failure))
          if (failure.code === 'stale_registry') {
            await onImported(null)
            onClose()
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
                onKeyDown: (event) => event.key === 'Enter' && scan(),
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
    function ParamField({ param, value, error, onChange }) {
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
          h('input', { type: 'checkbox', checked: value === true, onChange: (event) => onChange(event.target.checked) }),
          h('span', { style: S.fieldHint }, value === true ? '是' : '否'),
        )
      } else if (param.type === 'enum') {
        const options = (param.values ?? []).map((item) => h('option', { key: item, value: item }, item))
        if (!param.required && param.default === undefined) options.unshift(h('option', { key: '', value: '' }, '（不传）'))
        else if (isBlankValue(value)) options.unshift(h('option', { key: '', value: '' }, '请选择'))
        control = h(
          'select',
          { style: S.field, value: isBlankValue(value) ? '' : String(value), onChange: (event) => onChange(event.target.value) },
          options,
        )
      } else if (param.type === 'text') {
        control = h('textarea', {
          style: { ...S.textarea, minHeight: 56 },
          spellCheck: false,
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
      const [output, setOutput] = useState([])
      const [history, setHistory] = useState([])
      const [error, setError] = useState('')
      const [notices, setNotices] = useState([])
      const [busy, setBusy] = useState(false)
      const [loading, setLoading] = useState(true)
      const [editing, setEditing] = useState(false)
      const [saving, setSaving] = useState(false)
      const [importOpen, setImportOpen] = useState(false)
      const abortRef = useRef(null)
      const outputRef = useRef(null)
      const stickRef = useRef(true)

      const selected = useMemo(() => scripts.find((script) => script.id === selectedId) ?? null, [scripts, selectedId])

      const loadScripts = useCallback(async (archived = showArchived) => {
        setLoading(true)
        try {
          const data = await api(`/scripts?audience=page&archived=${archived ? '1' : '0'}`)
          setScripts(data.scripts ?? [])
          setRevision(data.revision ?? 0)
          setErrors(data.errors ?? data.problems ?? [])
          setRememberLast(data.settings?.form?.rememberLast !== false)
          setSelectedId((current) => {
            if (current && (data.scripts ?? []).some((script) => script.id === current)) return current
            return data.scripts?.[0]?.id ?? ''
          })
          setError('')
        } catch (failure) {
          setError(errorText(failure))
        } finally {
          setLoading(false)
        }
      }, [showArchived])

      useEffect(() => {
        loadScripts(showArchived)
      }, [loadScripts, showArchived])

      useEffect(() => {
        setEditing(false)
        if (!selected) {
          setValues({})
          return
        }
        setValues(initialValues(selected, rememberLast))
      }, [selected?.id, selected?.lastValues, rememberLast])

      const loadHistory = useCallback(async (scriptId) => {
        if (!scriptId) {
          setHistory([])
          return
        }
        try {
          const data = await api(`/runs?limit=20&scriptId=${encodeURIComponent(scriptId)}`)
          setHistory(data.runs ?? [])
        } catch {
          setHistory([])
        }
      }, [])

      useEffect(() => {
        loadHistory(selected?.id)
        setRun(null)
        setOutput([])
      }, [selected?.id, loadHistory])

      const stopStream = useCallback(() => {
        if (abortRef.current) {
          abortRef.current.abort()
          abortRef.current = null
        }
      }, [])

      useEffect(() => () => stopStream(), [stopStream])

      const watch = useCallback(
        async (runId, from = 0) => {
          stopStream()
          const controller = new AbortController()
          abortRef.current = controller
          try {
            await consumeSSE(`${API}/stream?runId=${encodeURIComponent(runId)}&from=${from}`, controller.signal, (event, payload) => {
              if (event === 'text') {
                setOutput((current) => appendOutput(current, payload.stream, payload.text))
              } else if (event === 'status') {
                setRun((current) => ({ ...(current ?? {}), ...payload }))
              } else if (event === 'end') {
                setRun((current) => ({ ...(current ?? {}), ...payload }))
                setBusy(false)
                loadHistory(selected?.id)
              }
            })
          } catch (failure) {
            if (!controller.signal.aborted) setError(errorText(failure))
          } finally {
            if (abortRef.current === controller) abortRef.current = null
          }
        },
        [loadHistory, selected?.id, stopStream],
      )

      const applySaved = useCallback((data) => {
        if (!data) return
        setRevision(data.revision ?? revision)
        const saved = data.script
        if (saved?.id) {
          setScripts((current) => current.map((script) => (script.id === saved.id ? saved : script)))
          setSelectedId(saved.id)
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
        [applySaved, handleWriteError, loadScripts, revision, showArchived],
      )

      const archiveSelected = useCallback(async () => {
        if (!selected) return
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
      }, [handleWriteError, loadScripts, revision, selected, showArchived])

      const restoreSelected = useCallback(async () => {
        if (!selected) return
        setError('')
        try {
          const data = await postJson('/scripts/restore', { revision, id: selected.id })
          setRevision(data.revision ?? revision)
          setNotices([`已恢复「${selected.name}」`])
          await loadScripts(showArchived)
        } catch (failure) {
          await handleWriteError(failure)
        }
      }, [handleWriteError, loadScripts, revision, selected, showArchived])

      const startRun = useCallback(async () => {
        if (!selected) return
        const issues = validateValues(selected, values)
        const names = Object.keys(issues)
        if (names.length > 0) {
          setError(`还有 ${names.length} 个参数需要修正：${names.join('、')}`)
          return
        }
        setBusy(true)
        setError('')
        setOutput([])
        try {
          const data = await postJson('/run', { scriptId: selected.id, values: collectValues(selected, values) })
          setRun({ runId: data.runId, scriptId: selected.id, scriptName: selected.name, status: data.status })
          setHistory((current) => [
            { runId: data.runId, scriptId: selected.id, scriptName: selected.name, status: data.status, queuedAt: new Date().toISOString(), argv: [], bytes: { stdout: 0, stderr: 0 } },
            ...current,
          ])
          watch(data.runId, 0)
        } catch (failure) {
          setBusy(false)
          setError(errorText(failure))
        }
      }, [selected, values, watch])

      const killRun = useCallback(async () => {
        if (!run?.runId) return
        try {
          const data = await postJson('/kill', { runId: run.runId })
          setRun((current) => ({ ...(current ?? {}), ...(data.run ?? {}) }))
        } catch (failure) {
          setError(errorText(failure))
        }
      }, [run?.runId])

      const replay = useCallback(
        async (historyRun) => {
          setError('')
          setBusy(historyRun.status === 'running' || historyRun.status === 'queued')
          setOutput([])
          try {
            const data = await api(`/run?id=${encodeURIComponent(historyRun.runId)}`)
            setRun(data.run)
            watch(historyRun.runId, 0)
          } catch (failure) {
            setBusy(false)
            setError(errorText(failure))
          }
        },
        [watch],
      )

      const activeRunId = run?.runId ?? ''
      const active = activeRunId ? history.find((item) => item.runId === activeRunId) ?? run : run
      const isActive = busy || active?.status === 'running' || active?.status === 'queued'
      const issues = useMemo(() => validateValues(selected, values), [selected, values])
      const issueCount = Object.keys(issues).length
      const filtered = useMemo(() => {
        const keyword = filter.trim().toLowerCase()
        if (!keyword) return scripts
        return scripts.filter((script) => `${script.name} ${script.id} ${script.cwd} ${(script.tags ?? []).join(' ')}`.toLowerCase().includes(keyword))
      }, [scripts, filter])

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

      return h(
        'div',
        { style: S.root },
        h(
          'div',
          { style: S.header },
          h(Icon, { size: 16 }),
          h('div', { style: S.title }, '脚本'),
          h('div', { style: S.grow }),
          h('span', { style: S.hint }, loading ? '加载中…' : `${scripts.length} 个脚本 · revision ${revision}`),
          h('button', { type: 'button', style: S.button, onClick: () => setImportOpen(true) }, '从工作区导入'),
          h('button', { type: 'button', style: { ...S.button, ...(loading ? S.disabled : null) }, disabled: loading, onClick: () => loadScripts(showArchived) }, '刷新'),
        ),
        error ? h('div', { style: S.error }, error) : null,
        notices.length > 0
          ? h(
              'div',
              { style: S.notice },
              notices.join('\n'),
              h('div', { style: { marginTop: 4 } }, h('button', { type: 'button', style: { ...S.button, ...S.smallButton }, onClick: () => setNotices([]) }, '知道了')),
            )
          : null,
        h(
          'div',
          { style: S.body },
          h(
            'div',
            { style: S.sidebar },
            h('input', {
              style: S.search,
              placeholder: '搜索名称 / 路径 / 标签',
              value: filter,
              onChange: (event) => setFilter(event.target.value),
            }),
            h(
              'div',
              { style: S.filterRow },
              h(
                'span',
                { style: { ...S.filterTab, ...(showArchived ? null : S.filterTabActive) }, onClick: () => setShowArchived(false) },
                '在用的',
              ),
              h(
                'span',
                { style: { ...S.filterTab, ...(showArchived ? S.filterTabActive : null) }, onClick: () => setShowArchived(true) },
                '已归档',
              ),
            ),
            h(
              'div',
              { style: S.scriptList },
              filtered.length === 0
                ? h('div', { style: S.empty }, loading ? '正在读取脚本清单…' : showArchived ? '没有归档的脚本。' : '还没有脚本。点上方「从工作区导入」，或让 Agent 用 script_add 入库。')
                : filtered.map((script) =>
                    h(
                      'div',
                      {
                        key: script.id,
                        style: { ...S.scriptItem, ...(script.id === selectedId ? S.scriptItemActive : null) },
                        onClick: () => setSelectedId(script.id),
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
            { style: S.main },
            selected
              ? h(
                  'div',
                  { style: S.scriptHead },
                  h(
                    'div',
                    { style: S.scriptTitle },
                    h('span', null, selected.name),
                    selected.archived ? h('span', { style: S.pill }, '已归档') : isActive ? h('span', { style: S.pill }, '运行中') : null,
                    h('span', { style: { ...S.pill, ...S.pillAccent } }, sourceLabel(selected.source)),
                    h('div', { style: S.grow }),
                    selected.archived
                      ? h('button', { type: 'button', style: S.button, onClick: restoreSelected }, '恢复')
                      : h('button', { type: 'button', style: S.button, onClick: () => setEditing((value) => !value) }, editing ? '收起编辑' : '编辑'),
                    selected.archived ? null : h('button', { type: 'button', style: { ...S.button, ...S.danger }, onClick: archiveSelected }, '归档'),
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
                    { style: S.form },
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
                          style: S.button,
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
                          { style: S.formGrid },
                          (selected.params ?? []).map((param) =>
                            h(ParamField, {
                              key: param.name,
                              param,
                              value: values[param.name],
                              error: issues[param.name],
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
                          style: { ...S.button, ...S.primary, ...(isActive || issueCount > 0 ? S.disabled : null) },
                          disabled: isActive || issueCount > 0,
                          onClick: startRun,
                        },
                        isActive ? '运行中…' : '运行',
                      ),
                      isActive ? h('button', { type: 'button', style: { ...S.button, ...S.danger }, onClick: killRun }, '中断') : null,
                      h('div', { style: S.grow }),
                      active?.runId ? h('span', { style: S.hint, title: active.runId }, statusLabel(active)) : null,
                      active?.durationMs ? h('span', { style: S.hint }, formatDuration(active.durationMs)) : null,
                    ),
                  ),
                  h(
                    'div',
                    { style: S.outputWrap },
                    h(
                      'div',
                      { style: S.outputHead },
                      h('span', null, '输出'),
                      h('div', { style: S.grow }),
                      active?.bytes ? h('span', null, `stdout ${active.bytes.stdout ?? 0} B · stderr ${active.bytes.stderr ?? 0} B`) : null,
                      active?.truncated ? h('span', { style: { color: 'var(--dsw-alias-danger, #c62828)' } }, '已截断') : null,
                    ),
                    h(
                      'pre',
                      { ref: outputRef, style: S.output, onScroll: onOutputScroll },
                      output.length === 0
                        ? h('span', { style: { opacity: 0.45 } }, isActive ? '等待输出…' : '尚未运行。')
                        : output.map((entry, index) =>
                            h('span', { key: index, style: entry.stream === 'stderr' ? { color: 'var(--dsw-alias-danger, #c62828)' } : null }, entry.text),
                          ),
                    ),
                  ),
                  h(
                    'div',
                    { style: S.historyWrap },
                    h(
                      'div',
                      { style: S.historyHead },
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
        importOpen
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
      __test: { initialValues, validateValues, collectValues, isDateText, appendOutput, statusLabel, formatDuration },
      apply(ctx) {
        ctx.slots.inject('sidebar.panellist', () =>
          ctx.slots.register({ name: 'sidebar.panellist', id: PANEL_ID, order: 20, label: '脚本' }, Icon),
        )
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: PANEL_ID }, App))
      },
    }
  },
})
