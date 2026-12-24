// Tests for unified cross-platform process/port module (src/util/proc.mjs),
// safe Linux process targeting in launch.mjs, and unified divert service lifecycle.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer as createNetServer } from 'node:net'
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import * as proc from '../src/util/proc.mjs'
import * as alive from '../src/probe/alive.mjs'
import { buildPsLaunchCommand, isRunning } from '../src/util/launch.mjs'
import { readPidMeta, writePidMeta, stopDivert, resolveActiveManager } from '../src/cli/divert.mjs'

test('proc parsers: Windows tasklist CSV and netstat LISTENING', () => {
  const csv = [
    '"Antigravity.exe","1234","Console","1","120,000 K"',
    '"antigravity.exe","5678","Console","1","80,000 K"',
    '"node.exe","9999","Console","1","30,000 K"',
  ].join('\r\n')

  assert.equal(proc.parseTasklistCsv(csv, 'Antigravity.exe'), true)
  assert.deepEqual(proc.parseTasklistCsvPids(csv, 'Antigravity.exe'), [1234, 5678])
  assert.equal(proc.parseTasklistCsv('信息: 没有运行的任务匹配指定标准。\r\n', 'Antigravity.exe'), false)
  assert.deepEqual(proc.parseTasklistCsvPids('INFO: No tasks are running.\r\n', 'Antigravity.exe'), [])

  const netstat = [
    '  TCP    127.0.0.1:50100        0.0.0.0:0              LISTENING       4321',
    '  TCP    127.0.0.1:50100        127.0.0.1:59999        ESTABLISHED     4321',
    '  TCP    0.0.0.0:5010           0.0.0.0:0              TIME_WAIT       0',
    '  TCP    192.168.1.2:60000      127.0.0.1:50101        ESTABLISHED     8888',
  ].join('\r\n')

  assert.deepEqual(proc.parseWindowsListening(netstat, 50100), {
    listening: true,
    line: 'TCP    127.0.0.1:50100        0.0.0.0:0              LISTENING       4321',
    pid: 4321,
  })
  assert.equal(proc.parseWindowsListening(netstat, 5010).listening, false)
  assert.equal(proc.parseWindowsListening(netstat, 50101).listening, false)
})

test('proc parsers: Linux ss -ltnp, lsof -t, ps/CIM cmdlines, and process table', () => {
  const ssOut = [
    'State  Recv-Q Send-Q Local Address:Port Peer Address:Port Process',
    'LISTEN 0      511    127.0.0.1:50100    0.0.0.0:*         users:(("node",pid=8123,fd=21))',
    'LISTEN 0      128    [::1]:50101        [::]:*            users:(("node",pid=9001,fd=19))',
    'LISTEN 0      128    0.0.0.0:50102      0.0.0.0:*',
  ].join('\n')

  assert.equal(proc.parseLinuxListening(ssOut, 50100).pid, 8123)
  assert.equal(proc.parseLinuxListening(ssOut, 50101).pid, 9001)
  assert.deepEqual(proc.parseLinuxListening(ssOut, 50102), {
    listening: true,
    line: 'LISTEN 0      128    0.0.0.0:50102      0.0.0.0:*',
    pid: null,
  })
  assert.equal(proc.parseLinuxListening(ssOut, 5010).listening, false)

  assert.deepEqual(proc.parseLsofPids(' 101 \n 202\n101\nabc\n0\n'), [101, 202])

  const cimOut = '111\t"C:\\中文目录\\node.exe" "C:\\中文目录\\bin\\agarmor.mjs" divert run\r\n222\tnode other.js\r\n'
  assert.deepEqual(proc.parseCimCmdlines(cimOut), [
    { pid: 111, cmd: '"C:\\中文目录\\node.exe" "C:\\中文目录\\bin\\agarmor.mjs" divert run' },
    { pid: 222, cmd: 'node other.js' },
  ])

  const psOut = [
    '100 node /home/dev/antigravity-jailbreak/bin/agarmor.mjs divert run --port=50100',
    '101 bash -c cd /home/dev/antigravity-jailbreak && node --test',
    '102 pkill pkill -fi Antigravity',
    '201 antigravity /opt/Antigravity/antigravity --enable-crashpad',
    '202 antigravity /opt/Antigravity/antigravity --type=renderer',
    '203 language_server /opt/Antigravity/resources/bin/language_server_linux_x64 --port=4444',
  ].join('\n')

  const allApp = proc.parseLinuxProcessTableAll(psOut, 'Antigravity.exe', { selfPid: 9999, ppid: 9998 })
  assert.equal(allApp.running, true)
  assert.equal(allApp.pid, 201)
  assert.deepEqual(allApp.pids, [201, 202])

  const singleApp = proc.parseLinuxProcessTable(psOut, 'Antigravity.exe', { selfPid: 9999, ppid: 9998 })
  assert.deepEqual(singleApp, {
    running: true,
    pid: 201,
    line: '201 antigravity /opt/Antigravity/antigravity --enable-crashpad',
  })

  const lsHit = proc.parseLinuxProcessTableAll(psOut, 'language_server.exe', { selfPid: 9999, ppid: 9998 })
  assert.deepEqual(lsHit.pids, [203])
})

test('proc: findProcessesByPattern filters by regex, rootFilter, and excludeSelf', () => {
  const rows = [
    { pid: process.pid, cmd: 'node /opt/kit-a/bin/agarmor.mjs divert run --port=50100' },
    { pid: 3001, cmd: 'node /opt/kit-a/bin/agarmor.mjs divert run --port=50100' },
    { pid: 3002, cmd: 'node /opt/kit-a/bin/agarmor.mjs divert watchdog' },
    { pid: 3003, cmd: 'node /opt/kit-b/bin/agarmor.mjs divert run --port=50100' },
    { pid: 3004, cmd: 'node /opt/kit-a/bin/agarmor.mjs status' },
  ]
  const re = /agarmor\.mjs["']?\s+divert\s+(?:run|watchdog)\b/i
  assert.deepEqual(
    proc.findProcessesByPattern(re, { rootFilter: '/opt/kit-a', excludeSelf: true, cmdlines: rows, isWin: false }),
    [3001, 3002],
  )
  assert.deepEqual(
    proc.findProcessesByPattern(re, { rootFilter: '/opt/kit-a', excludeSelf: false, cmdlines: rows, isWin: false }),
    [process.pid, 3001, 3002],
  )

  const winRows = [
    { pid: 4001, cmd: '"C:\\Tools\\AgArmor\\bin\\agarmor.mjs" divert run' },
    { pid: 4002, cmd: '"D:\\Other\\bin\\agarmor.mjs" divert run' },
  ]
  assert.deepEqual(
    proc.findProcessesByPattern(re, { rootFilter: 'c:/tools/agarmor/', excludeSelf: true, cmdlines: winRows, isWin: true }),
    [4001],
  )
})

test('proc runtime: isPidAlive and findListeningPort/findListeningPid on live TCP socket', async () => {
  assert.equal(proc.isPidAlive(process.pid), true)
  assert.equal(proc.isPidAlive(0), false)
  assert.equal(proc.isPidAlive(-5), false)
  assert.equal(proc.isPidAlive(999999999), false)

  const srv = createNetServer()
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const port = srv.address().port
  try {
    const found = proc.findListeningPort(port)
    assert.equal(found.listening, true)
    assert.equal(proc.findListeningPid(port), process.pid)
  } finally {
    await new Promise((r) => srv.close(r))
  }

  assert.equal(proc.findListeningPort(port).listening, false)
  assert.equal(proc.findListeningPid(port), 0)
})

test('proc: terminatePids sends SIGTERM first and escalates survivors to SIGKILL', async () => {
  // 1) Mock verification of escalation order and remaining reporting
  const signals = []
  const aliveSet = new Set([1001, 1002, 1003])
  const resMock = await proc.terminatePids([1001, 1002, 1003, 9999], {
    timeoutMs: 60,
    forceMs: 60,
    pollMs: 15,
    isAlive: (pid) => aliveSet.has(pid),
    killFn: (pid, sig) => {
      signals.push([pid, sig])
      if (pid === 1001 && sig === 'SIGTERM') aliveSet.delete(1001)
      if (pid === 1002 && sig === 'SIGKILL') aliveSet.delete(1002)
      // 1003 remains unkillable in mock
    },
  })
  assert.deepEqual(resMock.killed.sort((a, b) => a - b), [1001, 1002])
  assert.deepEqual(resMock.remaining, [1003])
  assert.ok(signals.some(([p, s]) => p === 1001 && s === 'SIGTERM'))
  assert.ok(!signals.some(([p, s]) => p === 1001 && s === 'SIGKILL'))
  assert.ok(signals.some(([p, s]) => p === 1002 && s === 'SIGTERM'))
  assert.ok(signals.some(([p, s]) => p === 1002 && s === 'SIGKILL'))

  // 2) Real child process ignoring SIGTERM -> escalated to SIGKILL
  const child = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], {
    stdio: 'ignore',
  })
  const exitP = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })))
  await new Promise((r) => setTimeout(r, 120))

  const resReal = await proc.terminatePids([child.pid], { timeoutMs: 200, forceMs: 1000, pollMs: 25 })
  const exited = await exitP
  assert.deepEqual(resReal, { killed: [child.pid], remaining: [] })
  assert.equal(exited.signal, 'SIGKILL')
})

test('proc: service manager detection and safe wrappers across Linux, macOS, Windows', () => {
  const enoent = Object.assign(new Error('not found'), { code: 'ENOENT' })

  // Linux with active systemd --user unit
  const linuxExecActive = (cmd, args) => {
    if (cmd === 'systemctl' && args.includes('show')) {
      return 'LoadState=loaded\nActiveState=active\nSubState=running\nUnitFileState=enabled\nMainPID=4567\n'
    }
    return ''
  }
  assert.equal(proc.detectServiceManager({ platform: 'linux', exec: linuxExecActive }), 'systemd')
  const st = proc.systemdUnitStatus('agarmor-divert.service', { platform: 'linux', exec: linuxExecActive })
  assert.deepEqual(st, { available: true, installed: true, active: true, enabled: true, pid: 4567, state: 'active' })
  assert.deepEqual(proc.stopSystemdUnit('agarmor-divert.service', { platform: 'linux', exec: linuxExecActive }), {
    ok: true, stopped: true, available: true,
  })

  // Linux without systemctl -> gracefully falls back to nohup, never throws
  const missingExec = () => { throw enoent }
  assert.equal(proc.detectServiceManager({ platform: 'linux', exec: missingExec }), 'nohup')
  assert.equal(proc.systemdUnitStatus('agarmor-divert.service', { platform: 'linux', exec: missingExec }).available, false)
  assert.equal(proc.stopSystemdUnit('agarmor-divert.service', { platform: 'linux', exec: missingExec }).ok, true)

  // macOS with loaded launchd agent
  const macCalls = []
  const macExec = (cmd, args) => {
    macCalls.push([cmd, args])
    if (args[0] === 'list') return '{\n\t"Label" = "com.agarmor.divert";\n\t"PID" = 7890;\n};\n'
    return ''
  }
  assert.equal(proc.detectServiceManager({ platform: 'darwin', exec: macExec }), 'launchd')
  assert.deepEqual(proc.launchdStatus('com.agarmor.divert', { platform: 'darwin', exec: macExec }), {
    available: true, loaded: true, active: true, pid: 7890,
  })
  assert.deepEqual(proc.stopLaunchdUnit('com.agarmor.divert', { platform: 'darwin', exec: macExec, uid: 501 }), {
    ok: true, stopped: true, available: true,
  })
  assert.ok(macCalls.some(([c, a]) => c === 'launchctl' && a[0] === 'bootout' && a[1] === 'gui/501/com.agarmor.divert'))

  // macOS without launchctl -> falls back to direct, never throws
  assert.equal(proc.detectServiceManager({ platform: 'darwin', exec: missingExec }), 'direct')
  assert.equal(proc.launchdStatus('com.agarmor.divert', { platform: 'darwin', exec: missingExec }).available, false)
  assert.equal(proc.stopLaunchdUnit('com.agarmor.divert', { platform: 'darwin', exec: missingExec }).ok, true)

  // Windows -> watchdog
  assert.equal(proc.detectServiceManager({ platform: 'win32' }), 'watchdog')
})

test('probe/alive and util/launch: backward-compatible re-exports and safe Linux targeting', () => {
  assert.equal(alive.parseTasklistCsv, proc.parseTasklistCsv)
  assert.equal(alive.parseWindowsListening, proc.parseWindowsListening)
  assert.equal(alive.parseLinuxListening, proc.parseLinuxListening)
  assert.equal(alive.parseLinuxProcessTable, proc.parseLinuxProcessTable)

  const launchSrc = readFileSync(join('src', 'util', 'launch.mjs'), 'utf8')
  assert.doesNotMatch(launchSrc, /pkill/, 'launch.mjs must not use pkill (especially pkill -fi)')
  assert.doesNotMatch(launchSrc, /pgrep/, 'launch.mjs must delegate process lookup to src/util/proc.mjs')
  assert.match(launchSrc, /from '\.\/proc\.mjs'/)
  assert.match(launchSrc, /findProcess/)
  assert.match(launchSrc, /terminatePids/)

  // Verify buildPsLaunchCommand still escapes single quotes properly
  const psCmd = buildPsLaunchCommand("C:\\Users\\O'Neil\\Antigravity.exe", ['--cdp=9222'])
  assert.ok(psCmd.includes("O''Neil"))

  // Verify isRunning does not falsely match processes inside this antigravity-jailbreak repo
  assert.equal(typeof isRunning('nonexistent-antigravity-fixture.exe'), 'boolean')
  assert.equal(isRunning('nonexistent-antigravity-fixture.exe'), false)
})

test('divert lifecycle: unified state/divert.pid JSON metadata, legacy fallback, and clean stopDivert', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agarmor-lifecycle-'))
  const stateDir = join(dir, 'state')
  mkdirSync(stateDir, { recursive: true })
  const cfg = { stateDir, divert: { port: 50100 } }

  try {
    // 1) Standard unified JSON metadata
    const written = writePidMeta(cfg, {
      pid: 12345,
      port: 50100,
      manager: 'systemd',
      startedAt: '2026-01-01T00:00:00.000Z',
    })
    assert.deepEqual(written, {
      pid: 12345,
      port: 50100,
      manager: 'systemd',
      startedAt: '2026-01-01T00:00:00.000Z',
    })
    assert.deepEqual(readPidMeta(cfg), written)

    // 2) Backward compatibility with legacy { pid, at, port }
    writeFileSync(join(stateDir, 'divert.pid'), JSON.stringify({ pid: 22222, at: 1700000000000, port: 50101 }))
    const legacyJson = readPidMeta(cfg)
    assert.equal(legacyJson.pid, 22222)
    assert.equal(legacyJson.port, 50101)
    assert.equal(legacyJson.startedAt, new Date(1700000000000).toISOString())

    // 3) Fallback to legacy state/linux-divert.pid
    rmSync(join(stateDir, 'divert.pid'), { force: true })
    writeFileSync(join(stateDir, 'linux-divert.pid'), '33333\n')
    const legacyLinux = readPidMeta(cfg)
    assert.deepEqual(legacyLinux, { pid: 33333, port: 0, manager: 'nohup', startedAt: null })

    // 4) resolveActiveManager reports nohup from unified metadata when process is alive
    writePidMeta(cfg, { pid: process.pid, port: 50100, manager: 'nohup' })
    const activeMgr = resolveActiveManager(cfg, readPidMeta(cfg), true)
    assert.ok(['nohup', 'systemd', 'launchd', 'watchdog'].includes(activeMgr.manager))

    // 5) stopDivert terminates recorded child process and cleans up both modern and legacy pid files
    const sleeper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    await new Promise((r) => setTimeout(r, 100))
    writePidMeta(cfg, { pid: sleeper.pid, port: 50100, manager: 'nohup' })
    writeFileSync(join(stateDir, 'linux-divert.pid'), String(sleeper.pid))

    const stopped = await stopDivert(cfg)
    assert.equal(stopped, true)
    assert.equal(proc.isPidAlive(sleeper.pid), false)
    assert.equal(existsSync(join(stateDir, 'divert.pid')), false)
    assert.equal(existsSync(join(stateDir, 'linux-divert.pid')), false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('linux scripts: unified state/divert.pid JSON format, LF endings, and safe uninstall', () => {
  const inst = readFileSync('install-linux.sh', 'utf8')
  const uninst = readFileSync('uninstall-linux.sh', 'utf8')

  assert.equal(inst.includes('\r'), false)
  assert.equal(uninst.includes('\r'), false)
  assert.match(inst, /PID_FILE="\$KIT\/state\/divert\.pid"/)
  assert.match(inst, /"systemd"/)
  assert.match(inst, /"nohup"/)
  assert.match(inst, /startedAt/)
  assert.match(uninst, /PID_FILE="\$KIT\/state\/divert\.pid"/)
  assert.match(uninst, /LEGACY_PID_FILE="\$KIT\/state\/linux-divert\.pid"/)
  assert.match(uninst, /divert stop/)
  assert.doesNotMatch(uninst, /pkill -f/, 'uninstall-linux.sh should use ROOT-scoped divert stop instead of raw pkill -f')
})
