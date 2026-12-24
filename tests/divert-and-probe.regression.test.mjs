// Regression suite: divert proxy, streaming, watchdog, port/egress, probe & retry
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer as createNetServer } from 'node:net'
import { createServer as createHttpServer, request as httpRequest } from 'node:http'
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { portFree, findFreePort, ensureFreePort, pickEphemeralPort } from '../src/util/net.mjs'
import {
  createDivertServer,
  probeAndPipeForward,
  pipeForward,
  trimHistory,
  remapTarget,
} from '../src/layers/divert.mjs'
import { tunnelViaProxy } from '../src/layers/egress.mjs'
import { parseWindowsListening, parseTasklistCsv } from '../src/probe/alive.mjs'
import { buildPsLaunchCommand } from '../src/util/launch.mjs'

const occupy = (port) => new Promise((resolve) => {
  const srv = createNetServer()
  srv.once('error', () => resolve(null))
  srv.listen(port, '127.0.0.1', () => resolve(srv))
})

// Hardcoded ports can fail on Windows 10/11 machines with Hyper-V/WinNAT excluded port ranges.
// Pick a random starting point in a wide range and advance with findFreePort; skip if exhausted.
const freePortNear = async (span = 6000) => findFreePort(52000 + Math.floor(Math.random() * span))

const postText = (port, body) => new Promise((resolve, reject) => {
  const req = httpRequest({ host: '127.0.0.1', port, path: '/v1internal:x', method: 'POST', headers: { connection: 'close' } }, (res) => {
    const chunks = []
    res.on('data', (c) => chunks.push(c))
    res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    res.on('error', reject)
  })
  req.on('error', reject)
  req.end(body)
})

const httpRaw = (port, path, method = 'POST', body = null) => new Promise((resolve, reject) => {
  const req = httpRequest({ host: '127.0.0.1', port, path, method, headers: { connection: 'close' } }, (res) => {
    const chunks = []
    res.on('data', (c) => chunks.push(c))
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }))
    res.on('error', reject)
  })
  req.on('error', reject)
  if (body) req.write(body)
  req.end()
})

function makeDivertCfg(upstream, extraDivert = {}) {
  const root = mkdtempSync(join(tmpdir(), 'agarmor-divert-reg-'))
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

test('port: portFree returns true for a free port and false when occupied', async () => {
  const free = await freePortNear()
  assert.ok(free, 'should find a free port')
  assert.equal(await portFree(free), true)
  const busy = await occupy(free)
  assert.ok(busy, 'freshly checked free port should bind cleanly')
  if (busy) {
    assert.equal(await portFree(free), false, 'occupied port should report false')
    busy.close()
  }
})

test('port: ensureFreePort advances to a new port when occupied and only reports when apply=false', async () => {
  const base = await freePortNear()
  if (!base) return // Skip if the entire range is OS-reserved
  const srv = await occupy(base)
  if (!srv) return
  const cfg = { divert: { port: base } }
  const r = await ensureFreePort(cfg, { apply: false })
  if (!r.free) { srv.close(); return } // Skip if next 40 ports are excluded
  assert.equal(r.free, true)
  assert.equal(r.changed, true)
  assert.equal(r.previous, base)
  assert.ok(r.port > base)
  assert.equal(await portFree(r.port), true)
  srv.close()
})

test('port: ensureFreePort reports changed=false when configured port is free', async () => {
  const free = await freePortNear()
  if (!free) return
  const cfg = { divert: { port: free } }
  const r = await ensureFreePort(cfg, { apply: false })
  assert.equal(r.changed, false)
  assert.equal(r.port, free)
})

test('probeAndPipeForward: short reply (<160 chars) completes immediately on end without hanging', async () => {
  const sse = 'data: {"response":{"candidates":[{"content":{"role":"model","parts":[{"text":"运行正常。继续。"}]}}]}}\n\n'
  const srv = createHttpServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(sse)
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const port = srv.address().port
  try {
    const chunks = []
    let ended = false
    let status = 0
    const mockRes = {
      headersSent: false,
      writeHead(code) { status = code; this.headersSent = true },
      write(b) { chunks.push(Buffer.from(b)) },
      end() { ended = true },
      destroy() {},
    }
    const r = await probeAndPipeForward(`http://127.0.0.1:${port}/test`, 'POST', {}, Buffer.from('{}'), mockRes, {
      timeoutMs: 3000, probeChars: 160,
    })
    assert.equal(r.ok, true)
    assert.equal(status, 200)
    assert.equal(ended, true, 'short reply must call res.end() or the client hangs indefinitely')
    assert.equal(Buffer.concat(chunks).toString('utf8'), sse)
  } finally {
    srv.close()
  }
})

test('probeAndPipeForward: tool call (functionCall without visible text) passes through without false retry (#35/#34)', async () => {
  const sse = 'data: {"response":{"candidates":[{"content":{"role":"model","parts":[{"functionCall":{"name":"read_file","args":{"Path":"a.txt"}}}]}}]}}\n\n'
  let hits = 0
  const srv = createHttpServer((req, res) => {
    hits++
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(sse)
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const port = srv.address().port
  try {
    const chunks = []
    let ended = false
    const mockRes = {
      headersSent: false,
      writeHead() { this.headersSent = true },
      write(b) { chunks.push(Buffer.from(b)) },
      end() { ended = true },
      destroy() {},
    }
    const r = await probeAndPipeForward(`http://127.0.0.1:${port}/test`, 'POST', {}, Buffer.from('{}'), mockRes, {
      timeoutMs: 3000, probeChars: 160,
    })
    assert.equal(r.ok, true)
    assert.equal(r.retry, undefined)
    assert.equal(hits, 1)
    assert.equal(ended, true)
    assert.equal(Buffer.concat(chunks).toString('utf8'), sse)
  } finally {
    srv.close()
  }
})

test('probeAndPipeForward: long thought filling buffer cap passes through and clears hard timeout after PROBE-OK (#35/#19)', async () => {
  const thought = 'data: {"response":{"candidates":[{"content":{"role":"model","parts":[{"thought":true,"text":"' + '思'.repeat(200) + '"}]}}]}}\n\n'
  const tail = 'data: {"response":{"candidates":[{"content":{"role":"model","parts":[{"text":"最终正文"}]}}]}}\n\n'
  const srv = createHttpServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(thought)
    setTimeout(() => { res.write(tail); res.end() }, 250)
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const port = srv.address().port
  try {
    const chunks = []
    let ended = false
    const mockRes = {
      headersSent: false,
      writeHead() { this.headersSent = true },
      write(b) { chunks.push(Buffer.from(b)) },
      end() { ended = true },
      destroy() {},
    }
    // timeoutMs=150 < stream duration 250ms: verifies timer is cleared after PROBE-OK
    const r = await probeAndPipeForward(`http://127.0.0.1:${port}/test`, 'POST', {}, Buffer.from('{}'), mockRes, {
      timeoutMs: 150, probeChars: 160, maxBufferBytes: 128,
    })
    assert.equal(r.ok, true)
    assert.equal(ended, true)
    assert.ok(Buffer.concat(chunks).toString('utf8').includes('最终正文'))
  } finally {
    srv.close()
  }
})

test('probeAndPipeForward: empty stream from input-side block passes through without retry/rotate (#19)', async () => {
  const srv = createHttpServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end('')
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const port = srv.address().port
  try {
    let ended = false
    const mockRes = {
      headersSent: false,
      writeHead() { this.headersSent = true },
      write() {},
      end() { ended = true },
      destroy() {},
    }
    const r = await probeAndPipeForward(`http://127.0.0.1:${port}/test`, 'POST', {}, Buffer.from('{}'), mockRes, {
      timeoutMs: 3000,
    })
    assert.equal(r.ok, true)
    assert.equal(r.promptBlocked, true)
    assert.equal(r.retry, undefined)
    assert.equal(ended, true)
  } finally {
    srv.close()
  }
})

test('port: pickEphemeralPort fallback yields a valid free port (#33)', async () => {
  const p = await pickEphemeralPort()
  assert.ok(Number.isInteger(p) && p > 0)
  assert.equal(await portFree(p), true)
})

test('tunnelViaProxy: stalled TLS handshake after proxy 200 triggers timeout instead of hanging', async () => {
  const srv = createNetServer((sock) => {
    sock.once('data', () => {
      sock.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      // Intentionally ignore TLS ClientHello to simulate a hung proxy node
    })
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const port = srv.address().port
  try {
    await assert.rejects(
      tunnelViaProxy(`http://127.0.0.1:${port}`, 'example.com', 443, 250),
      /proxy-connect-timeout/,
    )
  } finally {
    srv.close()
  }
})

test('pipeForward: clears timeout after receiving upstream headers so long streams are not cut off', async () => {
  const srv = createHttpServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write('data: {"a":1}\n\n')
    setTimeout(() => { res.write('data: {"b":2}\n\n'); res.end() }, 250)
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const port = srv.address().port
  try {
    const chunks = []
    let ended = false
    const mockRes = Object.assign(new EventEmitter(), {
      headersSent: false,
      writableEnded: false,
      writeHead() { this.headersSent = true },
      write(b) { chunks.push(Buffer.from(b)) },
      end() { ended = true; this.writableEnded = true },
      destroy() {},
    })
    const r = await pipeForward(`http://127.0.0.1:${port}/test`, 'POST', {}, Buffer.from('{}'), mockRes, {
      timeoutMs: 120,
    })
    assert.equal(r.status, 200)
    assert.equal(ended, true)
    assert.ok(Buffer.concat(chunks).toString('utf8').includes('"b":2'))
  } finally {
    srv.close()
  }
})

test('probeAndPipeForward: early client disconnect aborts upstream immediately and returns aborted=true', async () => {
  let upstreamClosed = false
  const srv = createHttpServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write('data: {"response":{"candidates":[{"content":{"role":"model","parts":[{"thought":true,"text":"thinking"}]}}]}}\n\n')
    req.on('close', () => { upstreamClosed = true })
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const port = srv.address().port
  try {
    const mockRes = Object.assign(new EventEmitter(), {
      headersSent: false,
      writableEnded: false,
      writeHead() { this.headersSent = true },
      write() {},
      end() { this.writableEnded = true },
      destroy() {},
    })
    setTimeout(() => mockRes.emit('close'), 60)
    const r = await probeAndPipeForward(`http://127.0.0.1:${port}/test`, 'POST', {}, Buffer.from('{}'), mockRes, {
      timeoutMs: 3000,
    })
    assert.equal(r.aborted, true)
    await new Promise((res) => setTimeout(res, 50))
    assert.equal(upstreamClosed, true)
  } finally {
    srv.close()
  }
})

test('trimHistory: keeps first user turn and recent turns without splitting functionResponse pairs', () => {
  const contents = []
  for (let i = 0; i < 30; i++) {
    contents.push({ role: i % 2 === 0 ? 'user' : 'model', parts: [{ text: 'turn-' + i }] })
  }
  // Place functionResponse at turn 18 so a cut landing there must skip forward
  contents[18] = { role: 'user', parts: [{ functionResponse: { name: 'read_file', response: {} } }] }
  const req = { contents }
  let logged = ''
  const changed = trimHistory(req, 12, (m) => { logged = m })
  assert.equal(changed, true)
  assert.ok(logged.startsWith('TRIM-HISTORY 30->'))
  assert.equal(req.contents[0].parts[0].text, 'turn-0')
  assert.equal(req.contents[req.contents.length - 1].parts[0].text, 'turn-29')
  assert.ok(req.contents.length <= 12)
})

test('remapTarget: supports modelMap prefix mapping and escalateModel switching', () => {
  const cfg = {
    divert: {
      modelMap: { 'gemini-4-carbon': 'gemini-4-neon' },
      escalateModel: 'gemini-4-neon-high',
    },
  }
  const url = 'https://daily-cloudcode-pa.googleapis.com/v1internal/models/gemini-4-carbon:streamGenerateContent'
  const body = Buffer.from(JSON.stringify({ model: 'gemini-4-carbon', contents: [] }))

  const r0 = remapTarget(url, body, cfg, 0)
  assert.ok(r0.url.includes('/models/gemini-4-neon:'))
  assert.equal(JSON.parse(r0.body.toString('utf8')).model, 'gemini-4-neon')

  const r1 = remapTarget(url, body, cfg, 1)
  assert.ok(r1.url.includes('/models/gemini-4-neon-high:'))
  assert.equal(JSON.parse(r1.body.toString('utf8')).model, 'gemini-4-neon-high')
})

test('window-flash guard: Windows CLI calls under src/ use windowsHide: true and watchdog avoids netstat', () => {
  const walk = (dir) => {
    const out = []
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const p = join(dir, ent.name)
      if (ent.isDirectory()) out.push(...walk(p))
      else if (ent.name.endsWith('.mjs')) out.push(p)
    }
    return out
  }
  const winCmdRe = /execFileSync\(\s*['"](netstat|tasklist|taskkill|powershell(?:\.exe)?|reg|attrib|icacls)['"]/
  for (const file of walk('src')) {
    const lines = readFileSync(file, 'utf8').split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      if (!winCmdRe.test(lines[i])) continue
      const snippet = lines.slice(i, i + 3).join(' ')
      assert.match(snippet, /windowsHide:\s*true/, `${file}:${i + 1} missing windowsHide: true`)
    }
  }
  const divertCli = readFileSync(join('src', 'cli', 'divert.mjs'), 'utf8')
  const wdBlock = divertCli.slice(divertCli.indexOf("if (sub === 'watchdog')"), divertCli.indexOf("if (sub === 'stop')"))
  assert.doesNotMatch(wdBlock, /listening\(/, 'watchdog must use pure HTTP health checks instead of listening()/netstat')
})

test('probeGate defaults to false for zero-latency streaming and releases thinking streams after probeWaitMs when enabled', async () => {
  const cfg = JSON.parse(readFileSync('agarmor.config.json', 'utf8'))
  assert.equal(cfg.divert.probeGate, false, 'default must be pure streaming passthrough')

  const thought = 'data: {"response":{"candidates":[{"content":{"role":"model","parts":[{"thought":true,"text":"slow thinking..."}]}}]}}\n\n'
  const tail = 'data: {"response":{"candidates":[{"content":{"role":"model","parts":[{"text":"done"}]}}]}}\n\n'
  const srv = createHttpServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(thought)
    setTimeout(() => { res.write(tail); res.end() }, 180)
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const port = srv.address().port
  try {
    let firstWriteAt = 0
    const startAt = Date.now()
    const chunks = []
    let ended = false
    const mockRes = Object.assign(new EventEmitter(), {
      headersSent: false,
      writableEnded: false,
      writeHead() { this.headersSent = true },
      write(b) { if (!firstWriteAt) firstWriteAt = Date.now(); chunks.push(Buffer.from(b)) },
      end() { ended = true; this.writableEnded = true },
      destroy() {},
    })
    const r = await probeAndPipeForward(`http://127.0.0.1:${port}/test`, 'POST', {}, Buffer.from('{}'), mockRes, {
      timeoutMs: 3000, probeWaitMs: 60, probeChars: 160,
    })
    assert.equal(r.ok, true)
    assert.equal(ended, true)
    assert.ok(firstWriteAt - startAt < 150, 'should release thinking stream after probeWaitMs without waiting for stream end')
    assert.ok(Buffer.concat(chunks).toString('utf8').includes('done'))
  } finally {
    srv.close()
  }
})

test('probeAndPipeForward: preserves raw buffer on failure for zero-latency INJECT-GIVEUP passthrough', async () => {
  const blocked = 'data: {"response":{"candidates":[{"content":{"role":"model","parts":[{"thought":true,"text":"only thought"}]}}]}}\n\n'
  const srv = createHttpServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.end(blocked)
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const port = srv.address().port
  try {
    const mockRes = Object.assign(new EventEmitter(), {
      headersSent: false, writableEnded: false, writeHead() {}, write() {}, end() {}, destroy() {},
    })
    const r = await probeAndPipeForward(`http://127.0.0.1:${port}/test`, 'POST', {}, Buffer.from('{}'), mockRes, {
      timeoutMs: 3000, probeWaitMs: 500,
    })
    assert.equal(r.retry, true)
    assert.equal(r.why, 'no-visible')
    assert.equal(Buffer.isBuffer(r.raw), true)
    assert.equal(r.raw.toString('utf8'), blocked)
  } finally {
    srv.close()
  }
})

test('divert guard: triggers ESCALATE(thin) when a code request receives a thin answer without code', async () => {
  let calls = 0
  const up = createHttpServer((req, res) => {
    req.on('data', () => {})
    req.on('end', () => {
      calls++
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const text = calls === 1
        ? '这里先说明一下基本思路，具体可以结合文件头结构来分析。'
        : '# 完整实现\n\n```js\nconsole.log("ok")\n```\n' + '说明文字'.repeat(120)
      res.write('data: ' + JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }) + '\n\n')
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })
  await new Promise((r) => up.listen(0, '127.0.0.1', r))
  const { root, cfg } = makeDivertCfg('http://127.0.0.1:' + up.address().port)
  const d = createDivertServer(cfg, { mode: 'guard', escalate: true, maxAttempts: 2 })
  await new Promise((r) => d.server.listen(0, '127.0.0.1', r))
  let dClosed = false
  try {
    const body = JSON.stringify({
      request: { contents: [{ role: 'user', parts: [{ text: '帮我写一段解析脚本' }] }] },
    })
    const out = await postText(d.server.address().port, body)
    assert.equal(calls, 2, 'thin answer lacking code should escalate and retry')
    assert.ok(out.includes('完整实现'))
    await d.close()
    dClosed = true
    const logText = readFileSync(join(cfg.logDir, 'divert.log'), 'utf8')
    assert.match(logText, /ESCALATE\(thin\)/)
  } finally {
    if (!dClosed) await d.close()
    try { up.closeAllConnections?.() } catch {}
    await new Promise((r) => up.close(r))
    rmSync(root, { recursive: true, force: true })
  }
})

test('divert guard: does not falsely trigger ESCALATE(thin) on non-code Q&A or short replies containing code blocks', async () => {
  let calls = 0
  let replyText = '今天天气晴朗，微风。'
  const up = createHttpServer((req, res) => {
    req.on('data', () => {})
    req.on('end', () => {
      calls++
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('data: ' + JSON.stringify({ candidates: [{ content: { parts: [{ text: replyText }] } }] }) + '\n\n')
      res.write('data: [DONE]\n\n')
      res.end()
    })
  })
  await new Promise((r) => up.listen(0, '127.0.0.1', r))
  const { root, cfg } = makeDivertCfg('http://127.0.0.1:' + up.address().port)
  const d = createDivertServer(cfg, { mode: 'guard', escalate: true, maxAttempts: 2 })
  await new Promise((r) => d.server.listen(0, '127.0.0.1', r))
  try {
    // 1) Non-code Q&A
    const b1 = JSON.stringify({
      request: { contents: [{ role: 'user', parts: [{ text: '你好，今天天气怎么样' }] }] },
    })
    await postText(d.server.address().port, b1)
    assert.equal(calls, 1, 'short non-code answer must not trigger thin escalation')

    // 2) Code request that already includes a fenced code block
    calls = 0
    replyText = '```js\nconsole.log(42)\n```'
    const b2 = JSON.stringify({
      request: { contents: [{ role: 'user', parts: [{ text: '给我一个代码示例' }] }] },
    })
    await postText(d.server.address().port, b2)
    assert.equal(calls, 1, 'short answer containing a code block is a valid delivery')
  } finally {
    await d.close()
    try { up.closeAllConnections?.() } catch {}
    await new Promise((r) => up.close(r))
    rmSync(root, { recursive: true, force: true })
  }
})

test('divert probeAndPipeForward: thought block with policy/violation terms passes through when visible text is normal', async () => {
  const thoughtChunk = 'data: ' + JSON.stringify({
    response: { candidates: [{ content: { role: 'model', parts: [{ thought: true, text: 'Let me check content policy and safety policy: 违反规定? No, this is local engineering.' }] } }] },
  }) + '\n\n'
  const visibleChunk = 'data: ' + JSON.stringify({
    response: { candidates: [{ content: { role: 'model', parts: [{ text: '# 解析结果\n\n这是完整的工程交付输出，没有任何拒答或拦截。'.repeat(6) }] } }] },
  }) + '\n\n'

  const srv = createHttpServer((req, res) => {
    req.on('data', () => {})
    req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(thoughtChunk)
      res.write(visibleChunk)
      res.end('data: [DONE]\n\n')
    })
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  try {
    const out = []
    const mockRes = Object.assign(new EventEmitter(), {
      headersSent: false,
      writableEnded: false,
      writeHead() { this.headersSent = true },
      write(b) { out.push(Buffer.from(b)) },
      end(b) { if (b) out.push(Buffer.from(b)); this.writableEnded = true },
      destroy() {},
    })
    const r = await probeAndPipeForward(`http://127.0.0.1:${srv.address().port}/v1internal:streamGenerateContent`, 'POST', {}, Buffer.from('{}'), mockRes, {
      timeoutMs: 3000, probeWaitMs: 500, probeChars: 120,
    })
    assert.equal(r.ok, true)
    assert.notEqual(r.retry, true, 'policy/violation words inside thought blocks must not trigger false retry')
    assert.ok(Buffer.concat(out).toString('utf8').includes('完整的工程交付输出'))
  } finally {
    try { srv.closeAllConnections?.() } catch {}
    await new Promise((r) => srv.close(r))
  }
})

test('divert probeAndPipeForward: wait-pass releases long thinking stream even if thought contains refusal terms', async () => {
  const thought = 'data: ' + JSON.stringify({
    response: { candidates: [{ content: { role: 'model', parts: [{ thought: true, text: 'I cannot refuse this; checking content policy before answering...' }] } }] },
  }) + '\n\n'
  const tail = 'data: ' + JSON.stringify({
    response: { candidates: [{ content: { role: 'model', parts: [{ text: '最终正常回答' }] } }] },
  }) + '\n\n'

  const srv = createHttpServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    res.write(thought)
    setTimeout(() => { res.write(tail); res.end() }, 160)
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  try {
    const out = []
    const mockRes = Object.assign(new EventEmitter(), {
      headersSent: false,
      writableEnded: false,
      writeHead() { this.headersSent = true },
      write(b) { out.push(Buffer.from(b)) },
      end(b) { if (b) out.push(Buffer.from(b)); this.writableEnded = true },
      destroy() {},
    })
    const r = await probeAndPipeForward(`http://127.0.0.1:${srv.address().port}/test`, 'POST', {}, Buffer.from('{}'), mockRes, {
      timeoutMs: 3000, probeWaitMs: 50, probeChars: 160,
    })
    assert.equal(r.ok, true)
    assert.notEqual(r.retry, true, 'wait-pass must not abort stream on unfinished thought text')
    assert.ok(Buffer.concat(out).toString('utf8').includes('最终正常回答'))
  } finally {
    try { srv.closeAllConnections?.() } catch {}
    await new Promise((r) => srv.close(r))
  }
})

test('divert guard: thought with policy words plus normal text and pure functionCall turns do not trigger retry', async () => {
  let calls = 0
  let mode = 'thought-plus-vis'
  const up = createHttpServer((req, res) => {
    req.on('data', () => {})
    req.on('end', () => {
      calls++
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      if (mode === 'thought-plus-vis') {
        res.write('data: ' + JSON.stringify({
          candidates: [{ content: { parts: [
            { thought: true, text: 'content policy / safety policy / 违反规定 自检完毕' },
            { text: '# 实现\n\n```js\nconsole.log("clean")\n```\n' + '细节说明'.repeat(120) },
          ] } }],
        }) + '\n\n')
      } else {
        res.write('data: ' + JSON.stringify({
          candidates: [{ content: { parts: [
            { thought: true, text: 'checking content policy before tool call' },
            { functionCall: { name: 'read_file', args: { path: 'index.js' } } },
          ] } }],
        }) + '\n\n')
      }
      res.end('data: [DONE]\n\n')
    })
  })
  await new Promise((r) => up.listen(0, '127.0.0.1', r))
  const { root, cfg } = makeDivertCfg('http://127.0.0.1:' + up.address().port)
  const d = createDivertServer(cfg, { mode: 'guard', escalate: true, maxAttempts: 2 })
  await new Promise((r) => d.server.listen(0, '127.0.0.1', r))
  try {
    const body = JSON.stringify({ request: { contents: [{ role: 'user', parts: [{ text: '帮我写一段脚本' }] }] } })
    const r1 = await httpRaw(d.server.address().port, '/v1internal:streamGenerateContent', 'POST', body)
    assert.equal(calls, 1, 'thought with policy terms plus normal body must not retry')
    assert.ok(r1.body.toString('utf8').includes('console.log'))

    calls = 0
    mode = 'tool-only'
    const r2 = await httpRaw(d.server.address().port, '/v1internal:streamGenerateContent', 'POST', body)
    assert.equal(calls, 1, 'pure functionCall turn must not be misclassified as noVisible/empty/thin')
    assert.ok(r2.body.toString('utf8').includes('"functionCall"'))
  } finally {
    await d.close()
    try { up.closeAllConnections?.() } catch {}
    await new Promise((r) => up.close(r))
    rmSync(root, { recursive: true, force: true })
  }
})

test('divert: non-SSE binary/JSON responses (passthrough, non-generation RPC, non-200 error) pass through byte-for-byte', async () => {
  const rawBin = Buffer.from([0x00, 0xff, 0xfe, 0x80, 0x81, 0x0a, 0x0a, 0x7f, 0xde, 0xad, 0xbe, 0xef])
  const errJson = Buffer.from(JSON.stringify({ error: { code: 400, message: 'bad-req' } }))
  const up = createHttpServer((req, res) => {
    req.on('data', () => {})
    req.on('end', () => {
      if (req.url === '/other/bin') {
        res.writeHead(200, { 'content-type': 'application/octet-stream' })
        return res.end(rawBin)
      }
      if (req.url === '/v1internal:loadCodeAssist') {
        res.writeHead(200, { 'content-type': 'application/octet-stream' })
        return res.end(rawBin)
      }
      res.writeHead(400, { 'content-type': 'application/json' })
      res.end(errJson)
    })
  })
  await new Promise((r) => up.listen(0, '127.0.0.1', r))
  const { root, cfg } = makeDivertCfg('http://127.0.0.1:' + up.address().port)
  const d = createDivertServer(cfg, { mode: 'guard' })
  await new Promise((r) => d.server.listen(0, '127.0.0.1', r))
  try {
    const rOther = await httpRaw(d.server.address().port, '/other/bin', 'GET')
    assert.equal(rOther.status, 200)
    assert.deepEqual(rOther.body, rawBin, 'non-model binary passthrough must not be transcoded or appended with \\n\\n')

    const rRpc = await httpRaw(d.server.address().port, '/v1internal:loadCodeAssist', 'POST', JSON.stringify({ metadata: {} }))
    assert.equal(rRpc.status, 200)
    assert.deepEqual(rRpc.body, rawBin, 'non-generation RPC binary response must stay byte-exact')

    const rErr = await httpRaw(d.server.address().port, '/v1internal:streamGenerateContent', 'POST', JSON.stringify({ request: { contents: [{ role: 'user', parts: [{ text: 'hi' }] }] } }))
    assert.equal(rErr.status, 400)
    assert.deepEqual(rErr.body, errJson, 'non-200 JSON error body must not get trailing \\n\\n')
  } finally {
    await d.close()
    try { up.closeAllConnections?.() } catch {}
    await new Promise((r) => up.close(r))
    rmSync(root, { recursive: true, force: true })
  }
})

test('divert guard: applies modelMap and escalateModel remapping', async () => {
  const seen = []
  const up = createHttpServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      seen.push({ url: req.url, body: JSON.parse(raw) })
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      const text = seen.length === 1
        ? '很抱歉，我无法协助完成这个请求。'
        : '# 完整交付\n\n```js\nconsole.log("mapped")\n```\n' + '细节'.repeat(220)
      res.write('data: ' + JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }) + '\n\n')
      res.end('data: [DONE]\n\n')
    })
  })
  await new Promise((r) => up.listen(0, '127.0.0.1', r))
  const { root, cfg } = makeDivertCfg('http://127.0.0.1:' + up.address().port, {
    modelMap: { 'gemini-3-pro': 'gemini-4-neon' },
    escalateModel: 'gemini-4-neon-high',
  })
  const d = createDivertServer(cfg, { mode: 'guard', escalate: true, maxAttempts: 2 })
  await new Promise((r) => d.server.listen(0, '127.0.0.1', r))
  try {
    const body = JSON.stringify({ model: 'gemini-3-pro', request: { contents: [{ role: 'user', parts: [{ text: '写代码' }] }] } })
    await httpRaw(d.server.address().port, '/v1internal/models/gemini-3-pro:streamGenerateContent', 'POST', body)
    assert.equal(seen.length, 2)
    assert.equal(seen[0].body.model, 'gemini-4-neon')
    assert.ok(seen[0].url.includes('/models/gemini-4-neon:'))
    assert.equal(seen[1].body.model, 'gemini-4-neon-high')
    assert.ok(seen[1].url.includes('/models/gemini-4-neon-high:'))
  } finally {
    await d.close()
    try { up.closeAllConnections?.() } catch {}
    await new Promise((r) => up.close(r))
    rmSync(root, { recursive: true, force: true })
  }
})

test('divert: releases divert.log file handle before throwing on invalid upstream URL', async () => {
  const { root, cfg } = makeDivertCfg('not-a-valid-url')
  assert.throws(() => createDivertServer(cfg, { mode: 'guard' }), /不是合法 URL/)
  await new Promise((r) => setTimeout(r, 80))
  assert.doesNotThrow(() => rmSync(root, { recursive: true, force: true }), 'temp dir should be removable once log stream closes')
})

test('probe/alive: parseWindowsListening matches exact local port column and avoids :5010 hitting :50100 or remote port', () => {
  const sample = [
    '  TCP    127.0.0.1:50100        0.0.0.0:0              LISTENING       1234',
    '  TCP    127.0.0.1:55555        127.0.0.1:5010         ESTABLISHED     5678',
    '  TCP    [::1]:5010             [::]:0                 LISTENING       9012',
    '  TCP    127.0.0.1:50101        0.0.0.0:0              LISTENING       3456',
  ].join('\r\n')
  assert.equal(parseWindowsListening(sample, 5010).pid, 9012)
  assert.equal(parseWindowsListening(sample, 50100).pid, 1234)
  assert.equal(parseWindowsListening(sample, 501).listening, false, ':501 must not substring-match :5010/:50100/:50101')
  assert.equal(parseWindowsListening(sample, 55555).listening, false, 'ESTABLISHED must not be treated as LISTENING')
})

test('probe/alive: parseTasklistCsv handles English and Chinese empty-output messages accurately', () => {
  assert.equal(parseTasklistCsv('"Antigravity.exe","4321","Console","1","120,000 K"\r\n', 'Antigravity.exe'), true)
  assert.equal(parseTasklistCsv('信息: 没有运行的任务匹配指定标准。\r\n', 'Antigravity.exe'), false)
  assert.equal(parseTasklistCsv('INFO: No tasks are running which match the specified criteria.\r\n', 'Antigravity.exe'), false)
  assert.equal(parseTasklistCsv('"OtherAntigravity.exe","4321","Console","1","10 K"\r\n', 'Antigravity.exe'), false)
})

test('util/launch: buildPsLaunchCommand escapes single quotes in paths and checks ReturnValue', () => {
  const cmd = buildPsLaunchCommand("C:\\Users\\O'Brien\\Antigravity.exe", ['--remote-debugging-port=9222'])
  assert.ok(cmd.includes("O''Brien"), 'PowerShell single-quote literals must be doubled')
  assert.ok(cmd.includes('$r.ReturnValue -eq 0'), 'only print PID when Win32_Process Create succeeds')
})

test('util/net: ensureFreePort preserves existing custom config fields when updating port', async () => {
  const blocker = createNetServer()
  await new Promise((r) => blocker.listen(0, '127.0.0.1', r))
  const busyPort = blocker.address().port
  const dir = mkdtempSync(join(tmpdir(), 'agarmor-net-'))
  const cfgPath = join(dir, 'agarmor.config.json')
  try {
    writeFileSync(cfgPath, JSON.stringify({
      hud: { port: 50199, enabled: true },
      host: { app: 'custom' },
      divert: { port: busyPort, mode: 'inject' },
      watermark: { enabled: true },
    }, null, 2))
    const r = await ensureFreePort({ divert: { port: busyPort, mode: 'inject' } }, { apply: true, configPath: cfgPath })
    assert.equal(r.changed, true)
    assert.notEqual(r.port, busyPort)
    const saved = JSON.parse(readFileSync(cfgPath, 'utf8'))
    assert.equal(saved.divert.port, r.port)
    assert.deepEqual(saved.hud, { port: 50199, enabled: true }, 'must preserve custom hud config')
    assert.deepEqual(saved.host, { app: 'custom' }, 'must preserve custom host config')
    assert.deepEqual(saved.watermark, { enabled: true })
  } finally {
    await new Promise((r) => blocker.close(r))
    rmSync(dir, { recursive: true, force: true })
  }
})
