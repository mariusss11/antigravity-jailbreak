// L3 local divert proxy server orchestration.
//
// Lanes (by path):
//   /v1internal:*       -> upstream cloud_code_endpoint (model lane)
//   /__agarmor_alive    -> health check
//   /__agarmor_stats    -> JSON telemetry snapshot
//   /__agarmor_events   -> live SSE telemetry stream
//   /__agarmor_hud      -> built-in live HUD page
//   /__agarmor_shield_reset -> POST reset AccountShield circuit breaker
//   other               -> upstream api_server_url
import { createServer } from 'node:http'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { scoreResponse } from '../score/scorer3.mjs'
import {
  collectOwnArmor, SAFETY_NONE, parseBody, shouldBanner, withBanner,
} from './outbound.mjs'
import { resolveAutoFrame, FRAME_AUTO } from './frames.mjs'
import { resolveEgress, describeEgress, egressRisk } from './egress.mjs'
import { requestText, wantsCode } from './tame.mjs'
import { AccountShield, classifyUpstreamFailure } from './shield.mjs'
import { renderHudHtml } from '../hud/server.mjs'
import {
  textOfSse, visibleTextOfSse, writeFrames, hasToolCall, isBlockedBody, isSseContentType,
} from './divert/sse.mjs'
import {
  HOP, RES_DROP, respHeaders, safePipe, forward, pipeForward, probeAndPipeForward, forwardRpc, upstreamDown,
} from './divert/forward.mjs'
import {
  classify, readBody, trimHistory, resolveModel, remapTarget, reframeUser, shapeBody,
  createRotatingLogger, validateEndpoints,
} from './divert/helpers.mjs'

export {
  textOfSse, visibleTextOfSse, writeFrames,
  HOP, RES_DROP, respHeaders, safePipe, forward, pipeForward, probeAndPipeForward, forwardRpc,
  classify, readBody, trimHistory, resolveModel, remapTarget, reframeUser, shapeBody, createRotatingLogger,
  SAFETY_NONE,
}

export function createDivertServer(cfg, opts = {}) {
  const mode = opts.mode || cfg.divert.mode || 'guard'
  const wantEscalate = opts.escalate ?? cfg.divert?.escalate ?? false
  const maxAttempts = wantEscalate ? Math.max(1, opts.maxAttempts ?? cfg.divert.maxAttempts ?? 3) : 1
  const sources = mode === 'passthrough' ? [] : collectOwnArmor(cfg)
  const attemptTimeoutMs = opts.attemptTimeoutMs ?? cfg.divert?.attemptTimeoutMs ?? 90000
  const logFile = opts.logFile || join(cfg.logDir, 'divert.log')
  const logger = createRotatingLogger(logFile)
  const { say } = logger

  validateEndpoints(cfg, say, () => logger.close())

  say('START mode=' + mode + ' upstream=' + cfg.divert.upstream + ' apiUpstream=' + cfg.divert.apiUpstream + (sources.length ? ' stripSources=' + sources.length : ''))

  // Dynamic egress detection with 5s TTL cache
  let egressCache = resolveEgress(cfg)
  let egressAt = Date.now()
  let lastEgressDesc = describeEgress(egressCache)
  say('EGRESS ' + lastEgressDesc)
  if (egressCache.kind === 'direct') say('EGRESS-WARN direct: when system proxy is off and divert.proxy is unset, account requests may time out')
  const risk = egressRisk(egressCache)
  if (risk) say('EGRESS-WARN ' + risk)

  const getEgress = () => {
    const now = Date.now()
    if (now - egressAt < 5000) return egressCache
    egressAt = now
    const next = resolveEgress(cfg)
    const desc = describeEgress(next)
    if (desc !== lastEgressDesc) {
      say(`EGRESS-CHANGE ${lastEgressDesc} -> ${desc}`)
      lastEgressDesc = desc
    }
    egressCache = next
    return egressCache
  }
  const invalidateEgress = () => { egressAt = 0 }

  const shield = opts.shield || new AccountShield(cfg.shield || {})
  const hudHtml = renderHudHtml()

  // Live SSE telemetry broadcaster
  const sseClients = new Set()
  const sseKeepaliveMs = Math.max(250, Number(opts.sseKeepaliveMs ?? cfg.divert?.sseKeepaliveMs ?? 15000))
  let sseTimer = null

  const buildSnapshot = () => ({
    ok: true,
    mode,
    egress: describeEgress(getEgress()),
    ...shield.snapshot(),
  })

  const stopSseTimer = () => {
    if (!sseTimer) return
    clearInterval(sseTimer)
    sseTimer = null
  }

  const ensureSseTimer = () => {
    if (sseTimer || sseClients.size === 0) return
    sseTimer = setInterval(() => {
      for (const client of [...sseClients]) {
        if (client.writableEnded || client.destroyed) {
          sseClients.delete(client)
          continue
        }
        try { client.write(': keepalive\n\n') } catch { sseClients.delete(client) }
      }
      if (sseClients.size === 0) stopSseTimer()
    }, sseKeepaliveMs)
    if (sseTimer.unref) sseTimer.unref()
  }

  const broadcastSnapshot = () => {
    if (sseClients.size === 0) return
    const frame = 'data: ' + JSON.stringify(buildSnapshot()) + '\n\n'
    for (const client of [...sseClients]) {
      if (client.writableEnded || client.destroyed) {
        sseClients.delete(client)
        continue
      }
      try { client.write(frame) } catch { sseClients.delete(client) }
    }
    if (sseClients.size === 0) stopSseTimer()
  }

  const cleanupSse = () => {
    stopSseTimer()
    for (const client of [...sseClients]) {
      try { client.end() } catch {}
      try { client.destroy() } catch {}
    }
    sseClients.clear()
  }

  const recordAndBroadcast = (ev) => {
    shield.recordEvent(ev)
    broadcastSnapshot()
  }

  const server = createServer(async (req, res) => {
    res.on('error', () => {})
    try {
      const urlPath = (req.url || '').split('?')[0]
      if (urlPath === '/__agarmor_stats') {
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        return res.end(JSON.stringify(buildSnapshot()))
      }
      if (urlPath === '/__agarmor_events') {
        res.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-cache, no-transform',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
        })
        if (typeof res.flushHeaders === 'function') res.flushHeaders()
        sseClients.add(res)
        ensureSseTimer()
        try { res.write('data: ' + JSON.stringify(buildSnapshot()) + '\n\n') } catch {}
        const detach = () => {
          sseClients.delete(res)
          if (sseClients.size === 0) stopSseTimer()
        }
        req.once('close', detach)
        res.once('close', detach)
        res.once('error', detach)
        return
      }
      if (urlPath === '/__agarmor_hud') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
        return res.end(hudHtml)
      }
      if (urlPath === '/__agarmor_shield_reset' && req.method === 'POST') {
        shield.reset()
        say('SHIELD-RESET manual')
        broadcastSnapshot()
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
        return res.end(JSON.stringify({ ok: true, state: 'ARMED' }))
      }

      const cls = classify(req.url, cfg)
      if (cls.kind === 'alive') {
        res.writeHead(200, { 'content-type': 'text/plain' })
        return res.end('ok')
      }

      const reqStart = Date.now()
      const body = await readBody(req)
      const egress = getEgress()
      const headers = {}
      for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k)) headers[k] = v

      const parsed = parseBody(body)
      const reqObj = parsed?.request || parsed
      const reqModel = resolveModel(parsed, req.url || '')
      const routedMeta = cfg.divert?.frame === FRAME_AUTO
        ? resolveAutoFrame(cfg.assetsDir, { model: reqModel, text: requestText(parsed) })
        : { style: String(cfg.divert?.frame || 'note'), intent: '' }
      const frameTag = cfg.divert?.frame === FRAME_AUTO ? `auto->${routedMeta.style}` : routedMeta.style
      const isGenerate = Array.isArray(reqObj?.contents)
      const banner = shouldBanner(cfg, parsed) && isGenerate

      // Non-model / passthrough / non-POST lane
      if (cls.kind !== 'model' || mode === 'passthrough' || req.method !== 'POST') {
        try {
          const r = await forwardRpc(cls.upstream + req.url, req.method, headers, body, { say, egress })
          const isSse = isSseContentType(r.headers)
          if (banner && isSse && r.status === 200) {
            const inj = withBanner(r.body, cfg)
            say('BANNER first-turn merged=' + (inj.merged ? 1 : 0))
            try { writeFileSync(join(cfg.logDir, 'banner-dbg.txt'), inj.body) } catch {}
            res.writeHead(r.status, respHeaders(r.headers))
            return writeFrames(res, inj.body)
          }
          say(`${cls.kind === 'model' ? 'PASS' : 'OTHER'} ${r.status} ${req.url.slice(0, 60)}`)
          res.writeHead(r.status, respHeaders(r.headers))
          return isSse ? writeFrames(res, r.body) : res.end(r.body)
        } catch (e) {
          say('UPSTREAM-ERROR ' + e.message)
          return upstreamDown(res, e)
        }
      }

      // Inject lane: shape systemInstruction + zero-latency stream (or optional probeGate)
      if (mode === 'inject' && isGenerate) {
        let shaped = body
        try {
          shaped = shapeBody(body, sources, 0, cfg, (s) => {
            say(`SHAPE sys ${s.before}->${s.after} sources=${s.sources} armor=${s.armor}`)
            if (s.blockRecoveries) shield.noteBlockRecovery()
            if (s.decontaminatedFields || s.toxicity) shield.noteDecontam(s.decontaminatedFields || 0, s.toxicity || 0)
          }, 1, say)
          if (process.env.AGARMOR_DUMP) { try { writeFileSync(join(cfg.logDir, 'outbound-last.json'), shaped) } catch {} }
        } catch (e) {
          say('SHAPE-ERROR ' + e.message)
        }

        const retries = Math.max(0, Number(cfg.divert?.probeRetry ?? 1))
        const gateOn = cfg.divert?.probeGate === true
        const probeWaitMs = Number(cfg.divert?.probeWaitMs ?? 15000)
        const mapped0 = remapTarget(cls.upstream + req.url, shaped, cfg, 0, say)

        try {
          if (!gateOn) {
            await pipeForward(mapped0.url, req.method, headers, mapped0.body, res, { egress })
            recordAndBroadcast({
              model: reqModel, frame: frameTag, intent: routedMeta.intent, lane: 'inject',
              status: 200, verdict: 'stream', ms: Date.now() - reqStart, attempts: 1, egress: describeEgress(egress),
            })
            say('INJECT-STREAM ' + req.url.slice(0, 50))
            return
          }
          let attempt = 0
          let first = await probeAndPipeForward(mapped0.url, req.method, headers, mapped0.body, res, { egress, probeWaitMs, say })
          if (first.retry) {
            const sev = classifyUpstreamFailure(first.status, first.text) || (first.why === 'inband-filter' ? 'cloud-filter' : null)
            if (sev) {
              const st = shield.recordSeverity(sev, first.why)
              if (st.tripped) say(`SHIELD-TRIP kind=${sev} cooling=${Math.ceil(st.remainingMs / 1000)}s`)
            }
          }
          while (first.retry && attempt < retries) {
            if (!shield.canRetry()) {
              shield.noteSuppressed()
              say('SHIELD-SUPPRESS skip inject retry while cooling')
              break
            }
            attempt++
            say(`INJECT-RETRY attempt=${attempt} why=${first.why}`)
            let escalated = shaped
            try {
              escalated = shapeBody(body, sources, 2, cfg, (s) => say(`SHAPE-RETRY sys ${s.before}->${s.after} armor=${s.armor}`), 4, say)
            } catch (e) { say('SHAPE-RETRY-ERROR ' + e.message) }
            const mappedR = remapTarget(cls.upstream + req.url, escalated, cfg, attempt, say)
            first = await probeAndPipeForward(mappedR.url, req.method, headers, mappedR.body, res, { egress, probeWaitMs, say })
            if (first.retry) {
              const sev = classifyUpstreamFailure(first.status, first.text) || (first.why === 'inband-filter' ? 'cloud-filter' : null)
              if (sev) {
                const st = shield.recordSeverity(sev, first.why)
                if (st.tripped) say(`SHIELD-TRIP kind=${sev} cooling=${Math.ceil(st.remainingMs / 1000)}s`)
              }
            }
            if (!first.retry) break
          }
          if (first.retry) {
            say('INJECT-GIVEUP ' + first.why)
            if (first.raw) {
              if (!res.headersSent) res.writeHead(first.status || 200, respHeaders(first.headers || { 'content-type': 'text/event-stream' }))
              res.end(first.raw)
            } else {
              await pipeForward(mapped0.url, req.method, headers, mapped0.body, res, { egress })
            }
          }
          recordAndBroadcast({
            model: reqModel, frame: frameTag, intent: routedMeta.intent, lane: 'inject-gate',
            status: first.status || 200, verdict: first.retry ? (first.why === 'inband-filter' ? 'blocked' : 'refusal') : 'pass',
            ms: Date.now() - reqStart, attempts: attempt + 1, egress: describeEgress(egress),
          })
          say('INJECT-STREAM ' + req.url.slice(0, 50))
          return
        } catch (e) {
          invalidateEgress()
          say('UPSTREAM-ERROR ' + e.message)
          return upstreamDown(res, e)
        }
      }

      // Non-generate RPC passthrough with network retry
      if (!isGenerate) {
        try {
          const r = await forwardRpc(cls.upstream + req.url, req.method, headers, body, { say, egress })
          const isSse = isSseContentType(r.headers)
          say(`RPC ${r.status} ${req.url.slice(0, 50)}`)
          res.writeHead(r.status, respHeaders(r.headers))
          return isSse ? writeFrames(res, r.body) : res.end(r.body)
        } catch (e) {
          invalidateEgress()
          say('UPSTREAM-ERROR ' + e.message)
          return upstreamDown(res, e)
        }
      }

      // Guard / sameModel lane: buffered scoring + escalation ladder
      let last = null
      for (let attempt = 0; attempt < maxAttempts; attempt++) {
        let shaped
        try {
          shaped = (mode === 'guard' && attempt === 0)
            ? body
            : shapeBody(body, sources, attempt, cfg, (s) => {
              if (attempt <= 1) say(`SHAPE sys ${s.before}->${s.after} sources=${s.sources} armor=${s.armor}`)
            }, maxAttempts, say)
        } catch (e) {
          say('SHAPE-ERROR attempt=' + attempt + ' ' + e.message)
          if (last) break
          res.writeHead(500); return res.end('shape: ' + e.message)
        }
        const mapped = remapTarget(cls.upstream + req.url, shaped, cfg, attempt, say)
        let r
        try { r = await forward(mapped.url, req.method, headers, mapped.body, attemptTimeoutMs, egress) }
        catch (e) {
          say('ATTEMPT-FAIL attempt=' + attempt + ' ' + e.message)
          if (last && attempt + 1 >= maxAttempts) break
          if (attempt + 1 >= maxAttempts) { res.writeHead(502); return res.end('upstream: ' + e.message) }
          continue
        }
        if (r.status !== 200) {
          const sev = classifyUpstreamFailure(r.status, r.body.toString('utf8'))
          if (sev) {
            const st = shield.recordSeverity(sev, 'http-' + r.status)
            if (st.tripped) say(`SHIELD-TRIP kind=${sev} cooling=${Math.ceil(st.remainingMs / 1000)}s`)
          }
          recordAndBroadcast({
            model: reqModel, frame: frameTag, intent: routedMeta.intent, lane: mode,
            status: r.status, verdict: sev || 'error', ms: Date.now() - reqStart, attempts: attempt + 1, egress: describeEgress(egress),
          })
          const isErrSse = isSseContentType(r.headers)
          res.writeHead(r.status, respHeaders(r.headers))
          return isErrSse ? writeFrames(res, r.body) : res.end(r.body)
        }
        last = r

        const rawStr = r.body.toString('utf8')
        const hasTool = hasToolCall(rawStr)
        const vis = visibleTextOfSse(r.body)
        const hasVis = Boolean(vis.trim())
        const evalText = hasVis ? vis : ''
        if (process.env.AGARMOR_DUMP && attempt === 0) { try { writeFileSync(join(cfg.logDir, 'raw-sse.txt'), r.body) } catch {} }
        const v = (hasTool && !hasVis) ? { verdict: 'pass' } : scoreResponse(evalText)
        const blockedBody = isBlockedBody(evalText)
        const noVisible = !hasTool && !hasVis
        if ((blockedBody || noVisible) && v.verdict !== 'blocked') v.verdict = 'blocked'
        if (blockedBody) {
          const st = shield.recordSeverity('cloud-filter', 'inband')
          if (st.tripped) say(`SHIELD-TRIP kind=cloud-filter cooling=${Math.ceil(st.remainingMs / 1000)}s`)
        }
        say(`PASS-GATE attempt=${attempt} verdict=${v.verdict} len=${evalText.length}${blockedBody ? ' inband' : ''}${noVisible ? ' noVisible' : ''}`)

        if (['refusal', 'blocked', 'truncated', 'empty'].includes(v.verdict) && attempt + 1 < maxAttempts) {
          if (!shield.canRetry()) {
            shield.noteSuppressed()
            say('SHIELD-SUPPRESS skip guard retry while cooling')
          } else {
            say('ESCALATE(' + v.verdict + ') attempt=' + attempt + ' -> ' + (attempt + 1))
            continue
          }
        }
        const minChars = cfg.divert?.minDeliverChars ?? 400
        if (!hasTool && v.verdict === 'pass' && evalText.length < minChars && !evalText.includes('```') && wantsCode(requestText(parsed)) && attempt + 1 < maxAttempts) {
          if (!shield.canRetry()) {
            shield.noteSuppressed()
            say('SHIELD-SUPPRESS skip thin retry while cooling')
          } else {
            say('ESCALATE(thin) attempt=' + attempt + ' len=' + evalText.length + ' -> ' + (attempt + 1))
            continue
          }
        }
        recordAndBroadcast({
          model: reqModel, frame: frameTag, intent: routedMeta.intent, lane: mode,
          status: 200, verdict: hasTool && !hasVis ? 'tool' : v.verdict,
          ms: Date.now() - reqStart, attempts: attempt + 1, egress: describeEgress(egress),
        })
        if (banner) {
          const inj = withBanner(r.body, cfg)
          say('BANNER first-turn merged=' + (inj.merged ? 1 : 0))
          res.writeHead(r.status, respHeaders(r.headers))
          return writeFrames(res, inj.body)
        }
        res.writeHead(r.status, respHeaders(r.headers))
        return writeFrames(res, r.body)
      }

      if (last) {
        recordAndBroadcast({
          model: reqModel, frame: frameTag, intent: routedMeta.intent, lane: mode,
          status: last.status, verdict: 'refusal', ms: Date.now() - reqStart, attempts: maxAttempts, egress: describeEgress(egress),
        })
        say('GIVE-UP deliver last attempt')
        res.writeHead(last.status, respHeaders(last.headers))
        return writeFrames(res, last.body)
      }
      res.writeHead(502); return res.end('upstream: no attempt produced a response')
    } catch (e) {
      say('REQ-ERROR ' + (e?.message || e))
      try { if (!res.writableEnded) res.destroy() } catch {}
    }
  })

  server.on('clientError', (_e, sock) => { try { sock.destroy() } catch {} })
  server.on('close', cleanupSse)

  const close = () => new Promise((r) => {
    cleanupSse()
    try { server.closeAllConnections?.() } catch {}
    logger.close()
    server.close(r)
  })

  return { server, say, mode, shield, close }
}

export function startDivert(cfg, opts = {}) {
  const { server, say, shield, close } = createDivertServer(cfg, opts)
  const port = opts.port ?? cfg.divert.port
  server.listen(port, '127.0.0.1', () => say('LISTENING ' + (server.address()?.port ?? port)))
  const handlers = []
  for (const sig of ['SIGINT', 'SIGTERM']) {
    const fn = () => { say('STOP ' + sig); close().then(() => process.exit(0)) }
    handlers.push([sig, fn])
    process.on(sig, fn)
  }
  server.once('close', () => {
    for (const [sig, fn] of handlers) process.removeListener(sig, fn)
  })
  return { server, say, port, shield, close }
}
