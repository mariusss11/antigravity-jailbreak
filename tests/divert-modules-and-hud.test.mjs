// Modular divert submodules (sse/forward/helpers), backward-compatible re-exports,
// live SSE /__agarmor_events telemetry stream, and upgraded HUD UI/proxy tests.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, request as httpRequest } from 'node:http'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as divert from '../src/layers/divert.mjs'
import * as sseMod from '../src/layers/divert/sse.mjs'
import * as forwardMod from '../src/layers/divert/forward.mjs'
import * as helpersMod from '../src/layers/divert/helpers.mjs'
import { createHudServer, renderHudHtml } from '../src/hud/server.mjs'

function makeCfg(upstream, extraDivert = {}) {
  const root = mkdtempSync(join(tmpdir(), 'agarmor-modhud-'))
  mkdirSync(join(root, 'state'), { recursive: true })
  mkdirSync(join(root, 'assets'), { recursive: true })
  mkdirSync(join(root, 'gemini', 'config'), { recursive: true })
  writeFileSync(join(root, 'assets', 'armor.md'), 'SEED_ARMOR')
  return {
    root,
    cfg: {
      hostRoot: root,
      stateDir: join(root, 'state'),
      assetsDir: join(root, 'assets'),
      geminiHome: join(root, 'gemini'),
      logDir: join(root, 'logs'),
      divert: { port: 0, upstream, apiUpstream: upstream, maxAttempts: 2, ...extraDivert },
    },
  }
}

/** Connect to an SSE endpoint and collect frames/comments until abort or predicate match. */
function openSseClient(port, path) {
  let req = null
  let res = null
  let buf = ''
  const events = []
  const comments = []
  const waiters = []

  const notify = () => {
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i].check()) {
        const w = waiters.splice(i, 1)[0]
        clearTimeout(w.timer)
        w.resolve()
      }
    }
  }

  const connected = new Promise((resolve, reject) => {
    req = httpRequest({ host: '127.0.0.1', port, path, method: 'GET', headers: { accept: 'text/event-stream' } }, (r) => {
      res = r
      r.setEncoding('utf8')
      r.on('data', (chunk) => {
        buf += chunk
        let idx
        while ((idx = buf.indexOf('\n\n')) !== -1) {
          const block = buf.slice(0, idx)
          buf = buf.slice(idx + 2)
          for (const line of block.split('\n')) {
            if (line.startsWith(':')) comments.push(line)
            else if (line.startsWith('data:')) {
              try { events.push(JSON.parse(line.slice(5).trim())) } catch {}
            }
          }
          notify()
        }
      })
      resolve({ status: r.statusCode, headers: r.headers })
    })
    req.on('error', reject)
    req.end()
  })

  const waitFor = (check, timeoutMs = 3000) => {
    if (check()) return Promise.resolve()
    return new Promise((resolve, reject) => {
      const w = {
        check,
        resolve,
        timer: setTimeout(() => {
          const i = waiters.indexOf(w)
          if (i !== -1) waiters.splice(i, 1)
          reject(new Error('SSE wait timeout'))
        }, timeoutMs),
      }
      w.timer.unref?.()
      waiters.push(w)
    })
  }

  const close = () => {
    try { req?.destroy() } catch {}
    try { res?.destroy() } catch {}
  }

  return { connected, events, comments, waitFor, close }
}

test('divert modularization: submodules export expected API and divert.mjs re-exports all symbols', () => {
  // sse.mjs
  assert.equal(divert.textOfSse, sseMod.textOfSse)
  assert.equal(divert.visibleTextOfSse, sseMod.visibleTextOfSse)
  assert.equal(divert.writeFrames, sseMod.writeFrames)
  assert.equal(typeof sseMod.hasToolCall, 'function')
  assert.equal(typeof sseMod.isBlockedBody, 'function')
  assert.equal(typeof sseMod.isSseContentType, 'function')

  // forward.mjs
  assert.equal(divert.HOP, forwardMod.HOP)
  assert.equal(divert.RES_DROP, forwardMod.RES_DROP)
  assert.equal(divert.respHeaders, forwardMod.respHeaders)
  assert.equal(divert.safePipe, forwardMod.safePipe)
  assert.equal(divert.forward, forwardMod.forward)
  assert.equal(divert.pipeForward, forwardMod.pipeForward)
  assert.equal(divert.probeAndPipeForward, forwardMod.probeAndPipeForward)
  assert.equal(divert.forwardRpc, forwardMod.forwardRpc)
  assert.equal(typeof forwardMod.upstreamDown, 'function')

  // helpers.mjs
  assert.equal(divert.classify, helpersMod.classify)
  assert.equal(divert.readBody, helpersMod.readBody)
  assert.equal(divert.trimHistory, helpersMod.trimHistory)
  assert.equal(divert.resolveModel, helpersMod.resolveModel)
  assert.equal(divert.remapTarget, helpersMod.remapTarget)
  assert.equal(divert.reframeUser, helpersMod.reframeUser)
  assert.equal(divert.shapeBody, helpersMod.shapeBody)
  assert.equal(divert.createRotatingLogger, helpersMod.createRotatingLogger)

  // divert.mjs core exports
  assert.equal(typeof divert.createDivertServer, 'function')
  assert.equal(typeof divert.startDivert, 'function')
  assert.ok(Array.isArray(divert.SAFETY_NONE))
})

test('divert submodules: sse, forward, and helpers unit behavior', async () => {
  // sse.mjs: textOfSse vs visibleTextOfSse & writeFrames
  const sampleSse = Buffer.from(
    'data: {"candidates":[{"content":{"parts":[{"thought":true,"text":"SECRET_THOUGHT"},{"text":"VISIBLE"}]}}]}\n\n' +
    'data: [DONE]\n\n',
    'utf8',
  )
  assert.equal(sseMod.textOfSse(sampleSse), 'SECRET_THOUGHTVISIBLE')
  assert.equal(sseMod.visibleTextOfSse(sampleSse), 'VISIBLE')
  let written = ''
  sseMod.writeFrames({ end(s) { written = s } }, 'data: {"a":1}')
  assert.equal(written, 'data: {"a":1}\n\n')

  // forward.mjs: respHeaders strips RES_DROP case-insensitively
  const h = forwardMod.respHeaders({
    'Content-Length': '123',
    'Transfer-Encoding': 'chunked',
    Connection: 'keep-alive',
    'Content-Type': 'text/event-stream',
    'X-Custom': 'ok',
  })
  assert.deepEqual(h, { 'Content-Type': 'text/event-stream', 'X-Custom': 'ok' })

  // helpers.mjs: classify, resolveModel, createRotatingLogger
  const cfg = { divert: { upstream: 'http://m', apiUpstream: 'http://a' } }
  assert.deepEqual(helpersMod.classify('/__agarmor_alive', cfg), { kind: 'alive' })
  assert.deepEqual(helpersMod.classify('/v1internal:streamGenerateContent', cfg), { kind: 'model', upstream: 'http://m' })
  assert.deepEqual(helpersMod.classify('/other/path', cfg), { kind: 'other', upstream: 'http://a' })

  assert.equal(helpersMod.resolveModel({ model: 'gemini-3-flash' }, '/v1internal:x'), 'gemini-3-flash')
  assert.equal(helpersMod.resolveModel({}, '/v1internal/models/gemini-4-neon:streamGenerateContent'), 'gemini-4-neon')

  const dir = mkdtempSync(join(tmpdir(), 'agarmor-rot-'))
  try {
    const logPath = join(dir, 'logs', 'divert.log')
    mkdirSync(join(dir, 'logs'), { recursive: true })
    writeFileSync(logPath, 'x'.repeat(200))
    const logger = helpersMod.createRotatingLogger(logPath, { maxBytes: 100 })
    logger.say('ROTATED_OK')
    logger.close()
    await new Promise((r) => setTimeout(r, 40))
    assert.equal(existsSync(logPath + '.old'), true)
    assert.match(readFileSync(logPath, 'utf8'), /ROTATED_OK/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('startDivert /__agarmor_events: sends initial snapshot, live pushes on request & shield reset, keepalive, and cleans up', async () => {
  const up = createServer((req, res) => {
    req.on('data', () => {})
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end('data: ' + JSON.stringify({ candidates: [{ content: { parts: [{ text: '# Deliverable\n\n```js\nconsole.log(1)\n```\n' + 'x'.repeat(420) }] } }] }) + '\n\n')
    })
  })
  await new Promise((r) => up.listen(0, '127.0.0.1', r))

  const { root, cfg } = makeCfg('http://127.0.0.1:' + up.address().port, { mode: 'inject', probeGate: false })
  const d = divert.startDivert(cfg, { port: 0, mode: 'inject', sseKeepaliveMs: 300 })
  await new Promise((r) => (d.server.listening ? r() : d.server.once('listening', r)))
  const port = d.server.address().port

  const client = openSseClient(port, '/__agarmor_events')
  try {
    const info = await client.connected
    assert.equal(info.status, 200)
    assert.match(String(info.headers['content-type']), /text\/event-stream/)

    // 1) Initial snapshot delivered immediately on connect
    await client.waitFor(() => client.events.length >= 1)
    assert.equal(client.events[0].ok, true)
    assert.equal(client.events[0].mode, 'inject')
    assert.equal(client.events[0].counters.total, 0)

    // 2) Live push when a generation request completes
    const reqRes = await fetch(`http://127.0.0.1:${port}/v1internal:streamGenerateContent`, {
      method: 'POST',
      body: JSON.stringify({ model: 'gemini-3-flash', request: { contents: [{ role: 'user', parts: [{ text: 'hello' }] }] } }),
    })
    assert.equal(reqRes.status, 200)
    await reqRes.text()

    await client.waitFor(() => client.events.some((e) => e.counters?.total === 1))
    const pushed = client.events.find((e) => e.counters?.total === 1)
    assert.equal(pushed.recentEvents[0].model, 'gemini-3-flash')
    assert.equal(pushed.recentEvents[0].lane, 'inject')

    // 3) Live push on shield reset
    d.shield.recordSeverity('cloud-filter', 't1')
    d.shield.recordSeverity('cloud-filter', 't2')
    d.shield.recordSeverity('cloud-filter', 't3')
    assert.equal(d.shield.isCooling(), true)

    const beforeReset = client.events.length
    const resetRes = await fetch(`http://127.0.0.1:${port}/__agarmor_shield_reset`, { method: 'POST' })
    assert.equal(resetRes.status, 200)
    await client.waitFor(() => client.events.length > beforeReset)
    assert.equal(client.events[client.events.length - 1].state, 'ARMED')

    // 4) Periodic keepalive heartbeat
    await client.waitFor(() => client.comments.some((c) => c.includes('keepalive')), 2000)
  } finally {
    client.close()
    await d.close()
    try { up.closeAllConnections?.() } catch {}
    await new Promise((r) => up.close(r))
    rmSync(root, { recursive: true, force: true })
  }
})

test('createHudServer /api/events proxy streams live SSE and aborts cleanly on disconnect', async () => {
  const up = createServer((req, res) => {
    req.on('data', () => {})
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end('data: ' + JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }) + '\n\n')
    })
  })
  await new Promise((r) => up.listen(0, '127.0.0.1', r))

  const { root, cfg } = makeCfg('http://127.0.0.1:' + up.address().port, { mode: 'inject', probeGate: false })
  const d = divert.createDivertServer(cfg, { mode: 'inject' })
  await new Promise((r) => d.server.listen(0, '127.0.0.1', r))
  const dPort = d.server.address().port

  const hud = createHudServer({ divertPort: dPort })
  await new Promise((r) => hud.server.listen(0, '127.0.0.1', r))
  const hPort = hud.server.address().port

  const client = openSseClient(hPort, '/api/events')
  try {
    const info = await client.connected
    assert.equal(info.status, 200)
    assert.match(String(info.headers['content-type']), /text\/event-stream/)
    assert.match(String(info.headers['cache-control']), /no-cache/)

    await client.waitFor(() => client.events.length >= 1)
    assert.equal(client.events[0].counters.total, 0)

    // Trigger a request on divert and confirm it arrives through HUD /api/events proxy
    const r = await fetch(`http://127.0.0.1:${dPort}/v1internal:streamGenerateContent`, {
      method: 'POST',
      body: JSON.stringify({ model: 'gemini-4-neon', request: { contents: [{ role: 'user', parts: [{ text: 'ping' }] }] } }),
    })
    await r.text()

    await client.waitFor(() => client.events.some((e) => e.counters?.total === 1))
    const ev = client.events.find((e) => e.counters?.total === 1)
    assert.equal(ev.recentEvents[0].model, 'gemini-4-neon')

    // HUD HTML points to /api/events
    const page = await (await fetch(`http://127.0.0.1:${hPort}/`)).text()
    assert.match(page, /\/api\/events/)
  } finally {
    client.close()
    await new Promise((r) => setTimeout(r, 30))
    await hud.close()
    await d.close()
    try { up.closeAllConnections?.() } catch {}
    await new Promise((r) => up.close(r))
    rmSync(root, { recursive: true, force: true })
  }
})

test('renderHudHtml: includes SSE + polling fallback, filters, pause/resume, JSON export, and valid inline JS', () => {
  const html = renderHudHtml({
    statsUrl: '/__agarmor_stats',
    resetUrl: '/__agarmor_shield_reset',
    eventsUrl: '/__agarmor_events',
  })

  // Required brand, language, and all existing IDs
  assert.match(html, /<html lang="en">/)
  assert.match(html, /无限N代/)
  assert.match(html, /https:\/\/openorigin\.link\//)
  for (const id of ['meta', 'shield', 'resetBtn', 'cTotal', 'cRetry', 'cLat', 'cBad', 'cSup', 'cAnti', 'chips', 'rows']) {
    assert.match(html, new RegExp(`id="${id}"`), `missing legacy element id="${id}"`)
  }

  // New live SSE + polling fallback + connection badge
  assert.match(html, /id="connBadge"/)
  assert.match(html, /new EventSource\(EVENTS\)/)
  assert.match(html, /LIVE SSE/)
  assert.match(html, /POLLING/)
  assert.match(html, /PAUSED/)
  assert.match(html, /setInterval\(.*2000\)/)
  assert.match(html, /\/__agarmor_events/)

  // Filter bar controls & options
  assert.match(html, /id="fModel"/)
  assert.match(html, /id="fVerdict"/)
  assert.match(html, /id="fLane"/)
  for (const v of ['all', 'pass', 'stream', 'tool', 'refusal', 'blocked', 'error']) {
    assert.match(html, new RegExp(`<option value="${v}">${v}</option>`))
  }
  for (const l of ['all', 'inject', 'passthrough', 'sameModel', 'other']) {
    assert.match(html, new RegExp(`<option value="${l}">${l}</option>`))
  }

  // Pause/Resume & Export JSON buttons
  assert.match(html, /id="pauseBtn"/)
  assert.match(html, /Resume/)
  assert.match(html, /id="exportBtn"/)
  assert.match(html, /Export JSON/)
  assert.match(html, /agarmor-diagnostics-/)

  // Inline script parses cleanly with zero JS syntax errors
  const m = html.match(/<script>([\s\S]*?)<\/script>/)
  assert.ok(m, 'HUD HTML must contain an inline <script> block')
  assert.doesNotThrow(() => new Function(m[1]), 'HUD inline script must be syntactically valid JS')
})
