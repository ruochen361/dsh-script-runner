/**
 * UTF-8 体检与日志解码。
 *
 * 日志统一以 UTF-8 落盘：无论脚本吐的是 UTF-8、GBK 还是 Big5，落盘前都转成
 * UTF-8。`auto` 模式不在启动时猜编码，而是攒到第一个非 ASCII 字节再判定：
 * 用严格 UTF-8 解码试一次，成功锁 UTF-8，失败锁 GBK（中文 Windows 控制台的
 * 事实默认）。锁定后流式解码，不把整份输出读进内存。
 */

const TEXT_DECODER_LABEL = { gbk: 'gbk', big5: 'big5' }

/** 全部 < 0x80 的字节块在任何 ASCII 兼容编码里都一样，可以直接落盘。 */
export function isAscii(buffer) {
  for (let i = 0; i < buffer.length; i += 1) {
    if (buffer[i] >= 0x80) return false
  }
  return true
}

/**
 * 判断一个字节前缀是否「完整合法 UTF-8」「确定非法」「还缺后续字节」。
 * 只有确定非法时才切 GBK；尾部截断必须继续等，否则会把一个多字节字符
 * 的两半当成两个坏字节。
 */
export function utf8Status(buffer) {
  let i = 0
  while (i < buffer.length) {
    const lead = buffer[i]
    if (lead < 0x80) {
      i += 1
      continue
    }
    let need
    let min = 0x80
    let max = 0xbf
    if (lead >= 0xc2 && lead <= 0xdf) {
      need = 1
    } else if (lead === 0xe0) {
      need = 2
      min = 0xa0
    } else if (lead >= 0xe1 && lead <= 0xec) {
      need = 2
    } else if (lead === 0xed) {
      need = 2
      max = 0x9f
    } else if (lead >= 0xee && lead <= 0xef) {
      need = 2
    } else if (lead === 0xf0) {
      need = 3
      min = 0x90
    } else if (lead >= 0xf1 && lead <= 0xf3) {
      need = 3
    } else if (lead === 0xf4) {
      need = 3
      max = 0x8f
    } else {
      return 'invalid'
    }
    if (i + need >= buffer.length) return 'incomplete'
    const first = buffer[i + 1]
    if (first < min || first > max) return 'invalid'
    for (let k = 2; k <= need; k += 1) {
      const next = buffer[i + k]
      if (next < 0x80 || next > 0xbf) return 'invalid'
    }
    i += need + 1
  }
  return 'valid'
}

function makeTextDecoder(label) {
  if (typeof TextDecoder === 'undefined') {
    throw new Error('当前 Node 运行时不支持 TextDecoder，无法解码 GBK/Big5 日志')
  }
  try {
    return new TextDecoder(TEXT_DECODER_LABEL[label] ?? label, { fatal: false })
  } catch (cause) {
    throw new Error(`无法初始化 ${label} 解码器（Node 可能缺少完整 ICU）：${cause instanceof Error ? cause.message : String(cause)}`)
  }
}

/**
 * 流式日志解码器。
 *
 * @param {'auto'|'utf8'|'gbk'|'big5'} encoding
 * @param {(buffer: Buffer) => void} onData 收到已转成 UTF-8 的字节块
 * @param {{maxPending?: number}} [options]
 */
export function createLogDecoder(encoding = 'auto', onData = () => {}, options = {}) {
  const maxPending = options.maxPending ?? 65536
  let mode = encoding === 'auto' ? null : encoding
  let pending = Buffer.alloc(0)
  let decoder = mode === 'utf8' ? null : mode ? makeTextDecoder(mode) : null

  const emitText = (text) => {
    if (text) onData(Buffer.from(text, 'utf8'))
  }

  const lock = (next) => {
    mode = next
    if (next === 'gbk' || next === 'big5') decoder = makeTextDecoder(next)
  }

  const flushPending = () => {
    if (pending.length === 0) return
    const chunk = pending
    pending = Buffer.alloc(0)
    if (mode === 'utf8') onData(chunk)
    else emitText(decoder.decode(chunk, { stream: true }))
  }

  return {
    get encoding() {
      return mode ?? 'auto'
    },
    write(chunk) {
      if (!chunk || chunk.length === 0) return
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      if (mode === 'utf8') {
        onData(buffer)
        return
      }
      if (decoder) {
        emitText(decoder.decode(buffer, { stream: true }))
        return
      }
      // 还没判定：纯 ASCII 块先直接落盘。
      if (pending.length === 0 && isAscii(buffer)) {
        onData(buffer)
        return
      }
      pending = pending.length === 0 ? buffer : Buffer.concat([pending, buffer])
      const status = utf8Status(pending)
      if (status === 'valid') {
        lock('utf8')
        flushPending()
      } else if (status === 'invalid') {
        lock('gbk')
        flushPending()
      } else if (pending.length >= maxPending) {
        // 攒满还判不出来，按 GBK 处理，避免无限缓存。
        lock('gbk')
        flushPending()
      }
    },
    end() {
      if (pending.length > 0) {
        if (mode === null) {
          // 启动时没有显式编码：尾部是截断的 UTF-8 就按 UTF-8 原样保留，
          // 否则按 GBK 解释（与 auto 的失败回退一致）。
          if (utf8Status(pending) === 'valid') lock('utf8')
          else lock('gbk')
        }
        flushPending()
      }
      if (decoder) {
        const rest = decoder.decode()
        if (rest) emitText(rest)
      }
    },
  }
}
