import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import {
  parseLinuxProcessTable,
  parseTasklistCsv,
  parseWindowsListening,
  parseLinuxListening,
} from '../src/probe/alive.mjs'
import { isOwnerForRoot, waitGone } from '../src/cli/divert.mjs'
import { probeAndPipeForward } from '../src/layers/divert.mjs'
import { USAGE } from '../src/util/args.mjs'
import { renderHudHtml } from '../src/hud/server.mjs'

test('probe/alive: parseLinuxProcessTable excludes agarmor/repo processes and matches real binaries', () => {
  const onlySelfAndRepo = [
    '1001 node node /home/user/antigravity-jailbreak/bin/agarmor.mjs status',
    '1002 bash bash -c cd /home/user/antigravity-jailbreak && npm test',
    '1003 pgrep pgrep -fi Antigravity',
    '1004 ps ps -eo pid=,comm=,args=',
    '1005 node node /home/user/antigravity-jailbreak/bin/agarmor.mjs divert run --port=50100',
  ].join('\n')

  assert.deepEqual(
    parseLinuxProcessTable(onlySelfAndRepo, 'Antigravity.exe', { selfPid: 9999, ppid: 9998 }),
    { running: false, pid: null, line: null },
  )

  const withRealApp = [
    onlySelfAndRepo,
    '2048 antigravity /usr/share/antigravity/antigravity --enable-crashpad',
    '2099 language_server /usr/share/antigravity/resources/app/extensions/antigravity/bin/language_server_linux_x64 --port=1234',
  ].join('\n')

  const appHit = parseLinuxProcessTable(withRealApp, 'Antigravity.exe', { selfPid: 9999, ppid: 9998 })
  assert.equal(appHit.running, true)
  assert.equal(appHit.pid, 2048)

  const lsHit = parseLinuxProcessTable(withRealApp, 'language_server.exe', { selfPid: 9999, ppid: 9998 })
  assert.equal(lsHit.running, true)
  assert.equal(lsHit.pid, 2099)

  // Excludes selfPid and ppid even if comm matches
  const selfHit = parseLinuxProcessTable('2048 antigravity /usr/share/antigravity/antigravity', 'Antigravity.exe', {
    selfPid: 2048,
    ppid: 1,
  })
  assert.equal(selfHit.running, false)

  // Matches electron-launched Antigravity while still excluding antigravity-jailbreak
  const electronApp = '3010 electron /usr/bin/electron /opt/antigravity/resources/app.asar'
  assert.equal(parseLinuxProcessTable(electronApp, 'Antigravity.exe', { selfPid: 1, ppid: 2 }).pid, 3010)
  const electronRepo = '3011 electron /usr/bin/electron /home/user/antigravity-jailbreak/app'
  assert.equal(parseLinuxProcessTable(electronRepo, 'Antigravity.exe', { selfPid: 1, ppid: 2 }).running, false)
})

test('probe/alive: cross-platform Windows/Linux parsing helpers', () => {
  assert.equal(parseTasklistCsv('"Antigravity.exe","1234","Console","1","50,000 K"\r\n', 'Antigravity.exe'), true)
  assert.equal(parseTasklistCsv('INFO: No tasks are running.\r\n', 'Antigravity.exe'), false)

  const winNet = '  TCP    127.0.0.1:50100        0.0.0.0:0              LISTENING       7777\r\n'
  assert.equal(parseWindowsListening(winNet, 50100).pid, 7777)
  assert.equal(parseWindowsListening(winNet, 5010).listening, false)

  const linuxSs = 'LISTEN 0 511 127.0.0.1:50100 0.0.0.0:* users:(("node",pid=8888,fd=20))\n'
  assert.equal(parseLinuxListening(linuxSs, 50100).pid, 8888)
  assert.equal(parseLinuxListening(linuxSs, 5010).listening, false)
})

test('cli/divert: isOwnerForRoot verifies ROOT on POSIX and Windows (case/slash normalized)', () => {
  // POSIX exact match
  assert.equal(
    isOwnerForRoot('node /opt/agarmor/bin/agarmor.mjs divert run --port=50100', '/opt/agarmor', { isWin: false }),
    true,
  )
  assert.equal(
    isOwnerForRoot('node /tmp/old-copy/bin/agarmor.mjs divert run --port=50100', '/opt/agarmor', { isWin: false }),
    false,
  )
  assert.equal(
    isOwnerForRoot('node /opt/agarmor/bin/agarmor.mjs status', '/opt/agarmor', { isWin: false }),
    false,
  )

  // Windows case-insensitive & slash-normalized
  assert.equal(
    isOwnerForRoot('"C:\\Program Files\\AgArmor\\bin\\agarmor.mjs" divert run', 'c:/program files/agarmor/', { isWin: true }),
    true,
  )
  assert.equal(
    isOwnerForRoot('"D:\\OtherCopy\\bin\\agarmor.mjs" divert run', 'C:\\Program Files\\AgArmor', { isWin: true }),
    false,
  )
})

test('cli/divert: waitGone escalates from SIGTERM to SIGKILL for stubborn processes', async () => {
  // Spawn a child that ignores SIGTERM
  const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], {
    stdio: 'ignore',
  })
  const exitPromise = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })))
  await new Promise((r) => setTimeout(r, 150))

  const remaining = await waitGone([child.pid], 250, 1000)
  const exited = await exitPromise
  assert.deepEqual(remaining, [])
  assert.equal(exited.signal, 'SIGKILL')
})

test('layers/divert: probeAndPipeForward non-200 clears timeout and uses safePipe for minimal res', async () => {
  const srv = createServer((req, res) => {
    res.writeHead(429, { 'content-type': 'application/json' })
    res.write('{"error":"rate')
    // Delay longer than timeoutMs to prove timer was cleared once non-200 headers arrived
    setTimeout(() => {
      res.end('_limited"}')
    }, 180)
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  try {
    const port = srv.address().port
    // Minimal mock res without .once/.emit so raw up.pipe(res) would fail, verifying safePipe fallback
    let status = 0
    let body = ''
    let ended = false
    const mockRes = {
      headersSent: false,
      writeHead(code) { status = code; this.headersSent = true },
      write(chunk) { body += chunk.toString('utf8') },
      end(chunk) { if (chunk) body += chunk.toString('utf8'); ended = true },
      destroy() {},
    }
    const r = await probeAndPipeForward(`http://127.0.0.1:${port}/v1internal:streamGenerateContent`, 'POST', {}, Buffer.from('{}'), mockRes, {
      timeoutMs: 80,
    })
    assert.equal(r.ok, true)
    assert.equal(r.status, 429)
    assert.equal(status, 429)
    assert.equal(body, '{"error":"rate_limited"}')
    assert.equal(ended, true)
  } finally {
    try { srv.closeAllConnections?.() } catch {}
    await new Promise((r) => srv.close(r))
  }
})

test('CLI USAGE and HUD HTML render in English while preserving titles and endpoints', () => {
  assert.match(USAGE, /Full-layer health check/)
  assert.match(USAGE, /Exit codes: 0 OK/)
  assert.ok(!/[\u4e00-\u9fff]/.test(USAGE), 'USAGE should be fully translated to English')

  const html = renderHudHtml()
  assert.match(html, /<html lang="en">/)
  assert.match(html, /<title>AgArmor Live HUD<\/title>/)
  assert.match(html, /Connecting\.\.\./)
  assert.match(html, /No requests recorded yet/)
  assert.match(html, /Unable to connect to local divert proxy: /)
  assert.match(html, /\/__agarmor_stats/)
  assert.match(html, /\/__agarmor_shield_reset/)
})
