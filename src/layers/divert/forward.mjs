// Upstream HTTP/HTTPS forwarding, streaming, probe-gate, and RPC retry helpers.
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { URL } from 'node:url'
import { scoreResponse } from '../../score/scorer3.mjs'
import { tunnelViaProxy } from '../egress.mjs'
import { textOfSse, visibleTextOfSse, hasToolCall, isBlockedBody } from './sse.mjs'

/** Request-side hop-by-hop headers stripped before forwarding upstream. */
export const HOP = new Set(['host', 'content-length', 'transfer-encoding', 'connection', 'accept-encoding'])

/** Response-side length/framing headers stripped when forwarding buffered or modified payloads. */
export const RES_DROP = new Set(['content-length', 'transfer-encoding', 'connection'])

/** Copy response headers excluding framing headers in RES_DROP. */
export const respHeaders = (h) => {
  const out = {}
  for (const [k, v] of Object.entries(h || {})) if (!RES_DROP.has(k.toLowerCase())) out[k] = v
  return out
}

/**
 * Safe stream pipe: uses native stream.pipe for real Writable streams (proper backpressure),
 * and falls back to data/end listeners for minimal mock response objects.
 */
export function safePipe(src, dst) {
  try {
    if (dst && typeof dst.once === 'function' && typeof dst.write === 'function' && typeof dst.emit === 'function') {
      src.pipe(dst)
      return
    }
  } catch { /* fall through to manual forwarding */ }
  src.on('data', (c) => { try { dst.write(c) } catch {} })
  src.on('end', () => { try { dst.end() } catch {} })
}

/**
 * Send a single buffered request upstream, returning `{ status, headers, body }`.
 * Uses an HTTP CONNECT tunnel when `egress.kind === 'http'` and target is HTTPS.
 */
export function forward(urlStr, method, headers, body, timeoutMs = 300000, egress = null) {
  const u = new URL(urlStr)
  const tunnel = egress && egress.kind === 'http' && u.protocol === 'https:'

  if (tunnel) {
    return tunnelViaProxy(egress.url, u.hostname, Number(u.port || 443), Math.min(timeoutMs, 20000))
      .then((tls) => new Promise((resolve, reject) => {
        let done = false
        const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); fn(v) }
        const timer = setTimeout(() => { try { tls.destroy() } catch {} ; finish(reject, new Error('attempt-timeout ' + timeoutMs + 'ms')) }, timeoutMs)
        timer.unref && timer.unref()
        const req = httpsRequest({
          host: u.hostname, port: Number(u.port || 443), path: u.pathname + (u.search || ''), method,
          headers: body ? { ...headers, 'content-length': body.length } : { ...headers },
          createConnection: () => tls,
        }, (res) => {
          const chunks = []
          res.on('data', (c) => chunks.push(c))
          res.on('end', () => finish(resolve, { status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }))
          res.on('error', (e) => finish(reject, e))
        })
        req.on('error', (e) => finish(reject, e))
        if (body) req.write(body)
        req.end()
      }))
  }

  const mod = u.protocol === 'https:' ? httpsRequest : httpRequest
  return new Promise((resolve, reject) => {
    let done = false
    const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); fn(v) }
    const timer = setTimeout(() => {
      try { req.destroy(new Error('attempt-timeout ' + timeoutMs + 'ms')) } catch {}
      finish(reject, new Error('attempt-timeout ' + timeoutMs + 'ms'))
    }, timeoutMs)
    timer.unref && timer.unref()
    const req = mod({
      host: u.hostname, port: u.port || undefined, path: u.pathname + (u.search || ''), method,
      timeout: timeoutMs,
      headers: body ? { ...headers, 'content-length': body.length } : { ...headers },
    }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => finish(resolve, { status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }))
      res.on('error', (e) => finish(reject, e))
    })
    req.on('timeout', () => { try { req.destroy(new Error('socket-idle-timeout')) } catch {} ; finish(reject, new Error('socket-idle-timeout')) })
    req.on('error', (e) => finish(reject, e))
    if (body) req.write(body)
    req.end()
  })
}

/**
 * Zero-buffering streaming passthrough forwarder.
 * Clears total/idle timeouts once upstream headers arrive so long generations are never cut mid-stream.
 */
export async function pipeForward(urlStr, method, headers, body, res, { timeoutMs = 300000, egress = null } = {}) {
  const u = new URL(urlStr)

  let socket = null
  if (egress && egress.kind === 'http' && u.protocol === 'https:') {
    socket = await tunnelViaProxy(egress.url, u.hostname, Number(u.port || 443), Math.min(timeoutMs, 20000))
  }

  return new Promise((resolve, reject) => {
    const mod = u.protocol === 'https:' ? httpsRequest : httpRequest
    let settled = false
    let upstream = null
    const onClientClose = () => {
      if (settled || res.writableEnded) return
      try { upstream && upstream.destroy() } catch {}
      try { req.destroy() } catch {}
      try { socket && socket.destroy() } catch {}
      done(resolve, { aborted: true })
    }
    const done = (fn, v) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { typeof res.removeListener === 'function' && res.removeListener('close', onClientClose) } catch {}
      fn(v)
    }
    const timer = setTimeout(() => {
      try { req.destroy(new Error('attempt-timeout ' + timeoutMs + 'ms')) } catch {}
      done(reject, new Error('attempt-timeout'))
    }, timeoutMs)
    timer.unref && timer.unref()

    const opts = {
      host: u.hostname, port: u.port || undefined, path: u.pathname + (u.search || ''), method, timeout: timeoutMs,
      headers: body ? { ...headers, 'content-length': body.length } : { ...headers },
    }
    if (socket) opts.createConnection = () => socket
    const req = mod(opts, (up) => {
      upstream = up
      clearTimeout(timer)
      try { req.setTimeout(0) } catch {}
      if (!res.headersSent) res.writeHead(up.statusCode, respHeaders(up.headers))
      safePipe(up, res)
      up.on('end', () => done(resolve, { status: up.statusCode }))
      up.on('error', (e) => { done(reject, e); try { res.destroy() } catch {} })
    })
    if (typeof res.once === 'function') res.once('close', onClientClose)
    req.on('error', (e) => { done(reject, e); try { res.destroy() } catch {} })
    req.on('timeout', () => { try { req.destroy(new Error('socket-idle-timeout')) } catch {} ; done(reject, new Error('socket-idle-timeout')) })
    if (body) req.write(body)
    req.end()
  })
}

/**
 * First-packet probe gate for inject lane: buffers only until enough visible text arrives,
 * a tool call appears, buffer cap / wait deadline is reached, or stream ends.
 * - Good: flushes buffered bytes verbatim and pipes the rest.
 * - Bad: destroys upstream without sending client headers and returns `{ retry: true, why, raw, ... }`.
 */
export async function probeAndPipeForward(urlStr, method, headers, body, res, {
  timeoutMs = 300000, probeWaitMs = 15000, egress = null, probeChars = 160, maxBufferBytes = 262144, say = () => {},
} = {}) {
  const u = new URL(urlStr)
  let socket = null
  if (egress && egress.kind === 'http' && u.protocol === 'https:') {
    socket = await tunnelViaProxy(egress.url, u.hostname, Number(u.port || 443), Math.min(timeoutMs, 20000))
  }

  return new Promise((resolve, reject) => {
    const mod = u.protocol === 'https:' ? httpsRequest : httpRequest
    let settled = false
    let upstream = null
    const onClientClose = () => {
      if (settled || res.writableEnded) return
      try { upstream && upstream.destroy() } catch {}
      try { req.destroy() } catch {}
      try { socket && socket.destroy() } catch {}
      finish(resolve, { ok: true, aborted: true })
    }
    const timer = setTimeout(() => {
      if (settled) return
      settled = true
      try { typeof res.removeListener === 'function' && res.removeListener('close', onClientClose) } catch {}
      try { upstream && upstream.destroy(new Error('attempt-timeout')) } catch {}
      reject(new Error('attempt-timeout'))
    }, timeoutMs)
    timer.unref && timer.unref()

    const finish = (fn, v) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { typeof res.removeListener === 'function' && res.removeListener('close', onClientClose) } catch {}
      fn(v)
    }

    const opts = {
      host: u.hostname, port: u.port || undefined, path: u.pathname + (u.search || ''), method, timeout: timeoutMs,
      headers: body ? { ...headers, 'content-length': body.length } : { ...headers },
    }
    if (socket) opts.createConnection = () => socket
    const req = mod(opts, (up) => {
      upstream = up
      if (up.statusCode !== 200) {
        clearTimeout(timer)
        try { req.setTimeout(0) } catch {}
        if (!res.headersSent) res.writeHead(up.statusCode, respHeaders(up.headers))
        safePipe(up, res)
        up.on('end', () => finish(resolve, { ok: true, status: up.statusCode }))
        up.on('error', (e) => { finish(reject, e); try { res.destroy() } catch {} })
        return
      }

      const chunks = []
      let buffered = 0
      let decided = false
      const waitTimer = probeWaitMs > 0
        ? setTimeout(() => { if (!decided) decide('wait-pass') }, probeWaitMs)
        : null
      if (waitTimer && waitTimer.unref) waitTimer.unref()

      const decide = (mode) => {
        if (decided) return
        decided = true
        if (waitTimer) clearTimeout(waitTimer)
        const raw = Buffer.concat(chunks)
        const rawStr = raw.toString('utf8')
        const hasData = /^data:/m.test(rawStr)
        if (mode === 'end' && (!raw.length || !hasData)) {
          clearTimeout(timer)
          if (!res.headersSent) res.writeHead(up.statusCode, respHeaders(up.headers))
          if (raw.length) res.write(raw)
          try { res.end() } catch {}
          say('PROMPT-BLOCKED bytes=' + raw.length + ' status=' + up.statusCode)
          finish(resolve, { ok: true, promptBlocked: true })
          return
        }
        const hasTool = hasToolCall(rawStr)
        const text = textOfSse(raw)
        const vis = visibleTextOfSse(raw)
        const hasVis = Boolean(vis.trim())
        const evalText = hasVis ? vis : ''
        const blockedBody = isBlockedBody(evalText)
        const noVisible = mode === 'end' && !hasTool && !hasVis
        const v = hasVis ? scoreResponse(evalText) : { verdict: 'pass' }
        const early = vis.slice(0, 220)
        const refusal = hasVis && !hasTool && ['refusal', 'blocked'].includes(v.verdict) && !/```/.test(early)
        const bad = blockedBody || noVisible || refusal
        if (!bad) {
          clearTimeout(timer)
          try { req.setTimeout(0) } catch {}
          if (!res.headersSent) res.writeHead(up.statusCode, respHeaders(up.headers))
          if (raw.length) res.write(raw)
          for (const c of chunks) buffered -= c.length
          chunks.length = 0
          say('PROBE-OK ' + (hasTool ? 'tool ' : '') + (mode === 'cap' || mode === 'wait-pass' ? mode + ' ' : '') + 'len=' + text.length)
          if (mode === 'end' || up.readableEnded) {
            try { res.end() } catch {}
            finish(resolve, { ok: true })
            return
          }
          safePipe(up, res)
          up.on('end', () => finish(resolve, { ok: true }))
          up.on('error', (e) => { finish(reject, e); try { res.destroy() } catch {} })
          return
        }
        const why = blockedBody ? 'inband-filter' : noVisible ? 'no-visible' : 'refusal'
        say('PROBE-BAD ' + why + ' len=' + text.length + ' vis=' + vis.length)
        try { up.destroy() } catch {}
        try { socket && socket.destroy() } catch {}
        finish(resolve, { retry: true, why, text, raw, status: up.statusCode, headers: up.headers })
      }

      up.on('data', (chunk) => {
        if (decided) return
        chunks.push(chunk)
        buffered += chunk.length
        const joined = Buffer.concat(chunks)
        if (hasToolCall(joined.toString('utf8'))) return decide('tool')
        const vis = visibleTextOfSse(joined)
        if (vis.length >= probeChars) return decide('enough')
        if (buffered >= maxBufferBytes) return decide('cap')
      })
      up.on('end', () => {
        if (decided) return
        decide('end')
        if (!decided) finish(resolve, { ok: true })
      })
      up.on('error', (e) => { finish(reject, e) })
    })
    if (typeof res.once === 'function') res.once('close', onClientClose)
    req.on('error', (e) => finish(reject, e))
    req.on('timeout', () => { try { req.destroy(new Error('socket-idle-timeout')) } catch {} ; finish(reject, new Error('socket-idle-timeout')) })
    if (body) req.write(body)
    req.end()
  })
}

/** Forward account/metadata RPC requests with automatic network retry. */
export async function forwardRpc(urlStr, method, headers, body, { tries = 3, timeoutMs = 20000, say = () => {}, egress = null } = {}) {
  let lastErr = null
  for (let i = 0; i < tries; i++) {
    try { return await forward(urlStr, method, headers, body, timeoutMs, egress) }
    catch (e) {
      lastErr = e
      say(`RPC-RETRY attempt=${i} ${e.message}`)
      if (i + 1 < tries) await new Promise((r) => setTimeout(r, 250 * (i + 1)))
    }
  }
  throw lastErr
}

/** Return a structured 502 JSON error when upstream is unreachable. */
export function upstreamDown(res, e) {
  const body = JSON.stringify({
    error: { code: 502, status: 'UNAVAILABLE', message: 'armor-divert: upstream unreachable (' + (e?.message || e) + ')' },
  })
  try {
    res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
    res.end(body)
  } catch { try { res.end() } catch {} }
}
