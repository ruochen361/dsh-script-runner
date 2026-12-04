/** 路由共用的 HTTP 小工具：只做 JSON、no-store、请求体限长。 */

export class HttpError extends Error {
  constructor(status, code, message, details) {
    super(message)
    this.name = 'HttpError'
    this.status = status
    this.code = code
    this.details = details
  }
}

export function setNoStore(res) {
  res.setHeader('Cache-Control', 'no-store')
}

export function sendJson(res, status, body) {
  const text = JSON.stringify(body)
  setNoStore(res)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(text),
  })
  res.end(text)
}

export function sendError(res, error) {
  if (res.writableEnded) return
  if (error instanceof HttpError) {
    sendJson(res, error.status, {
      error: error.code,
      message: error.message,
      ...(error.details ? { details: error.details } : {}),
    })
    return
  }
  sendJson(res, 500, {
    error: 'internal',
    message: error instanceof Error ? error.message : String(error),
  })
}

export function methodNotAllowed(res, allowed) {
  setNoStore(res)
  res.setHeader('Allow', allowed.join(', '))
  sendJson(res, 405, { error: 'method_not_allowed', message: `只支持 ${allowed.join(' / ')}`, allowed })
}

export function queryOf(req) {
  return new URL(req.url ?? '/', 'http://127.0.0.1').searchParams
}

/**
 * 读 JSON 请求体：上限 64KB、10 秒超时；超限返回 413，而不是把内存吃满。
 */
export function readJson(req, { limit = 65536, timeoutMs = 10000 } = {}) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let settled = false
    const finish = (error, value) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      req.off?.('data', onData)
      req.off?.('end', onEnd)
      req.off?.('error', onError)
      if (error) reject(error)
      else resolve(value)
    }
    const timer = setTimeout(() => {
      finish(new HttpError(408, 'request_timeout', '请求体读取超时'))
    }, timeoutMs)
    timer.unref?.()
    const onData = (chunk) => {
      size += chunk.length
      if (size > limit) {
        finish(new HttpError(413, 'payload_too_large', `请求体超过 ${limit} 字节`))
        return
      }
      chunks.push(chunk)
    }
    const onEnd = () => {
      const text = Buffer.concat(chunks).toString('utf8').trim()
      if (!text) {
        finish(null, {})
        return
      }
      try {
        const parsed = JSON.parse(text)
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          finish(new HttpError(400, 'bad_request', '请求体必须是 JSON 对象'))
          return
        }
        finish(null, parsed)
      } catch {
        finish(new HttpError(400, 'bad_request', '请求体不是合法 JSON'))
      }
    }
    const onError = (error) => finish(error)
    req.on('data', onData)
    req.on('end', onEnd)
    req.on('error', onError)
  })
}

export function requireJsonContentType(req) {
  const type = String(req.headers?.['content-type'] ?? '').split(';')[0].trim().toLowerCase()
  if (type !== 'application/json') {
    throw new HttpError(415, 'unsupported_media_type', 'Content-Type 必须是 application/json')
  }
}
