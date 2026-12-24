import { spawn } from 'node:child_process'
import { rmSync, mkdirSync, appendFileSync, readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { EXIT } from '../util/args.mjs'
import { log, localStamp } from '../util/log.mjs'
import { atomicWrite, readJson } from '../util/fs.mjs'
import { startDivert } from '../layers/divert.mjs'
import { status as ideStatus } from '../layers/ide.mjs'
import { listening, probeHttp } from '../probe/alive.mjs'
import { ROOT } from '../util/paths.mjs'
import { IS_WIN, IS_MAC, IS_LINUX } from '../util/platform.mjs'
import {
  SYSTEMD_SERVICE_NAME,
  LAUNCHD_LABEL,
  isPidAlive,
  findListeningPid,
  listNodeCmdlines,
  getProcessCmdline,
  findProcessesByPattern,
  terminatePids,
  isOwnerForRoot as procIsOwnerForRoot,
  systemdUnitStatus,
  stopSystemdUnit,
  launchdStatus,
  stopLaunchdUnit,
} from '../util/proc.mjs'

const DIVERT_CMD_RE = /agarmor\.mjs["']?\s+divert\s+(?:run|watchdog)\b/i

const pidFile = (cfg) => join(cfg.stateDir, 'divert.pid')
const legacyLinuxPidFile = (cfg) => join(cfg.stateDir, 'linux-divert.pid')
const wdPidFile = (cfg) => join(cfg.stateDir, 'watchdog.pid')

/** Read unified `state/divert.pid` metadata (with fallback to legacy `state/linux-divert.pid`). */
export function readPidMeta(cfg) {
  const data = readJson(pidFile(cfg), null)
  if (data && typeof data === 'object') {
    return {
      pid: Number(data.pid) || 0,
      port: Number(data.port) || 0,
      manager: typeof data.manager === 'string' ? data.manager : null,
      startedAt: typeof data.startedAt === 'string'
        ? data.startedAt
        : (typeof data.at === 'number' ? new Date(data.at).toISOString() : null),
    }
  }
  const legacyPath = legacyLinuxPidFile(cfg)
  if (existsSync(legacyPath)) {
    try {
      const legacyPid = Number(readFileSync(legacyPath, 'utf8').trim()) || 0
      if (legacyPid) return { pid: legacyPid, port: 0, manager: 'nohup', startedAt: null }
    } catch {}
  }
  return { pid: 0, port: 0, manager: null, startedAt: null }
}

/** Write unified `state/divert.pid` metadata `{ pid, port, manager, startedAt }`. */
export function writePidMeta(cfg, { pid, port, manager = 'direct', startedAt = new Date().toISOString() }) {
  const payload = {
    pid: Number(pid) || 0,
    port: Number(port) || 0,
    manager,
    startedAt,
  }
  atomicWrite(pidFile(cfg), JSON.stringify(payload))
  return payload
}

const readPid = (cfg) => readPidMeta(cfg).pid
const readWdPid = (cfg) => Number(readJson(wdPidFile(cfg), {})?.pid || 0)

function readLegacyLinuxPid(cfg) {
  const p = legacyLinuxPidFile(cfg)
  if (!existsSync(p)) return 0
  try { return Number(readFileSync(p, 'utf8').trim()) || 0 } catch { return 0 }
}

function ensureWatchdog(cfg) {
  if (IS_MAC || IS_LINUX) return // Managed by launchd on macOS and systemd --user / nohup on Linux
  const old = readWdPid(cfg)
  if (isPidAlive(old)) return
  const child = spawn(process.execPath, [join(ROOT, 'bin', 'agarmor.mjs'), 'divert', 'watchdog'], {
    detached: true, stdio: 'ignore', cwd: ROOT, windowsHide: true,
  })
  child.unref()
}

/**
 * Determine whether the configured port is currently held by this installation's own divert proxy
 * so re-running install does not drift to a new port while app.asar still points to the old one.
 */
export async function ownDivertOn(cfg, port = Number(cfg.divert?.port || 0)) {
  if (!port || !listening(port).listening) return { ours: false, port }
  if (!isPidAlive(readPid(cfg))) return { ours: false, port }
  const http = await probeHttp(`http://127.0.0.1:${port}/__agarmor_alive`)
  return { ours: http.ok, port }
}

function stragglers() {
  if (IS_WIN) {
    return findProcessesByPattern(DIVERT_CMD_RE, {
      rootFilter: ROOT,
      excludeSelf: true,
      cmdlines: listNodeCmdlines(),
      isWin: true,
    })
  }
  return findProcessesByPattern(DIVERT_CMD_RE, {
    rootFilter: ROOT,
    excludeSelf: true,
    isWin: false,
  })
}

/** Verify a running divert process command line belongs to this installation ROOT. */
export function isOwnerForRoot(ownerCmd, root = ROOT, opts = {}) {
  return procIsOwnerForRoot(ownerCmd, root, opts)
}

export const waitGone = async (pids, ms = 3000, killWaitMs = 1000) => {
  const { remaining } = await terminatePids(pids, { timeoutMs: ms, forceMs: killWaitMs })
  return remaining
}

/** Detect active service manager for status reporting. */
export function resolveActiveManager(cfg, pidMeta = readPidMeta(cfg), isListening = false) {
  if (IS_LINUX) {
    const unit = systemdUnitStatus(SYSTEMD_SERVICE_NAME)
    if (unit.active) return { manager: 'systemd', label: 'systemd --user', unitPid: unit.pid }
    if (pidMeta.manager && (isPidAlive(pidMeta.pid) || isListening)) {
      return { manager: pidMeta.manager, label: pidMeta.manager === 'systemd' ? 'systemd --user' : pidMeta.manager, unitPid: 0 }
    }
    return { manager: isListening ? 'direct' : null, label: isListening ? 'direct' : null, unitPid: 0 }
  }
  if (IS_MAC) {
    const ld = launchdStatus(LAUNCHD_LABEL)
    if (ld.active || (ld.loaded && isListening)) return { manager: 'launchd', label: 'launchd', unitPid: ld.pid }
    if (pidMeta.manager && (isPidAlive(pidMeta.pid) || isListening)) {
      return { manager: pidMeta.manager, label: pidMeta.manager, unitPid: 0 }
    }
    return { manager: isListening ? 'direct' : null, label: isListening ? 'direct' : null, unitPid: 0 }
  }
  if (isPidAlive(readWdPid(cfg))) return { manager: 'watchdog', label: 'watchdog', unitPid: 0 }
  if (pidMeta.manager && (isPidAlive(pidMeta.pid) || isListening)) {
    return { manager: pidMeta.manager, label: pidMeta.manager, unitPid: 0 }
  }
  return { manager: isListening ? 'direct' : null, label: isListening ? 'direct' : null, unitPid: 0 }
}

/** Stop the divert proxy (shared by `divert stop` and `uninstall`): service unit + pid files + stragglers + watchdog. */
export async function stopDivert(cfg) {
  let stoppedService = false
  if (IS_LINUX) {
    const unit = systemdUnitStatus(SYSTEMD_SERVICE_NAME)
    if (unit.active) {
      const res = stopSystemdUnit(SYSTEMD_SERVICE_NAME)
      if (res.stopped) stoppedService = true
    }
  } else if (IS_MAC) {
    const ld = launchdStatus(LAUNCHD_LABEL)
    if (ld.loaded || ld.active) {
      const res = stopLaunchdUnit(LAUNCHD_LABEL)
      if (res.stopped) stoppedService = true
    }
  }

  const pid = readPid(cfg)
  const legacyPid = readLegacyLinuxPid(cfg)
  const wd = readWdPid(cfg)
  const all = [...new Set([pid, legacyPid, wd, ...stragglers()])].filter(isPidAlive)

  if (!all.length) {
    rmSync(pidFile(cfg), { force: true })
    rmSync(legacyLinuxPidFile(cfg), { force: true })
    rmSync(wdPidFile(cfg), { force: true })
    return stoppedService
  }

  const stillAlive = await waitGone(all)
  if (!pid || !stillAlive.includes(pid)) rmSync(pidFile(cfg), { force: true })
  if (!legacyPid || !stillAlive.includes(legacyPid)) rmSync(legacyLinuxPidFile(cfg), { force: true })
  if (!wd || !stillAlive.includes(wd)) rmSync(wdPidFile(cfg), { force: true })
  if (stillAlive.length) {
    log.warn('divert stop: process(es) still alive after SIGKILL: ' + stillAlive.join(', '))
  }
  return true
}

export async function run(cfg, { flags, opts, rest }) {
  const sub = rest[0] || 'status'

  if (sub === 'run') {
    // Keep the resident proxy alive even if an individual network stream throws.
    process.on('uncaughtException', (e) => { try { log.error('divert uncaughtException: ' + (e?.stack || e)) } catch {} })
    process.on('unhandledRejection', (e) => { try { log.error('divert unhandledRejection: ' + (e?.stack || e)) } catch {} })
    startDivert(cfg, { mode: opts.mode || cfg.divert.mode, port: Number(opts.port || cfg.divert.port) })
    return new Promise(() => {})
  }

  if (sub === 'start') {
    const port = Number(opts.port || cfg.divert.port)
    if (listening(port).listening) {
      // Verify the listener belongs to this installation ROOT rather than an old extracted copy.
      const http = await probeHttp(`http://127.0.0.1:${port}/__agarmor_alive`)
      const pidMeta = readPidMeta(cfg)
      const pid = pidMeta.pid
      const samePort = !pidMeta.port || Number(pidMeta.port) === port
      const portPid = findListeningPid(port)
      const targetPid = (IS_MAC || IS_LINUX) ? (portPid || pid) : (pid || portPid)
      const owner = targetPid ? getProcessCmdline(targetPid) : ''
      const mine = ((IS_MAC || IS_LINUX) ? Boolean(targetPid) : Boolean(pid && samePort))
        && isPidAlive(targetPid)
        && isOwnerForRoot(owner, ROOT)
      if (http.ok && mine) {
        if (flags.watchdog) ensureWatchdog(cfg)
        log.ok(`divert already running on :${port} (skipping duplicate start)`)
        return EXIT.OK
      }
      if (http.ok && !mine) {
        log.warn(`port ${port} is held by a divert proxy from another directory -> replacing with this installation`)
        const toKill = [portPid, ...stragglers()].filter((p) => p && p !== process.pid && p !== pid)
        if (toKill.length) await terminatePids(toKill)
        await stopDivert(cfg)
        await new Promise((r) => setTimeout(r, 900))
      }
      if (!http.ok) {
        log.warn(`port ${port} is occupied by a non-agarmor process (health check failed)`)
        return EXIT.SKIP
      }
    }
    const args = [join(ROOT, 'bin', 'agarmor.mjs'), 'divert', 'run', '--port=' + port]
    if (opts.mode) args.push('--mode=' + opts.mode)
    const child = spawn(process.execPath, args, { detached: true, stdio: 'ignore', cwd: ROOT, windowsHide: true })
    child.unref()
    const manager = (IS_WIN && flags.watchdog) ? 'watchdog' : 'direct'
    writePidMeta(cfg, { pid: child.pid, port, manager, startedAt: new Date().toISOString() })
    await new Promise((r) => setTimeout(r, 700))
    const ok = (await probeHttp(`http://127.0.0.1:${port}/__agarmor_alive`)).ok
    if (ok && flags.watchdog) ensureWatchdog(cfg)
    log[ok ? 'ok' : 'error'](ok ? `divert started on :${port}` : `divert failed health check on :${port}`)
    return ok ? EXIT.OK : EXIT.ACTION
  }

  if (sub === 'watchdog') {
    const old = readWdPid(cfg)
    if (old && old !== process.pid && isPidAlive(old)) {
      log.info('watchdog already running pid=' + old)
      return EXIT.OK
    }
    atomicWrite(wdPidFile(cfg), JSON.stringify({ pid: process.pid, at: Date.now(), startedAt: new Date().toISOString() }))
    const intervalMs = Math.max(5000, Number(opts.interval || 15000))
    const logPath = join(cfg.logDir, 'watchdog.log')
    try { mkdirSync(cfg.logDir, { recursive: true }) } catch {}
    const wdLog = (m) => { try { appendFileSync(logPath, `${localStamp()} ${m}\n`) } catch {} }
    wdLog('WATCHDOG start interval=' + intervalMs + 'ms')

    const tick = async () => {
      try {
        const st = ideStatus(cfg)
        if (!st.local) return // Do not restart proxy once app.asar has been restored
        const port = Number(cfg.divert?.port || 50100)
        // Pure HTTP probe: zero child processes and zero netstat calls (prevents Windows console flashing)
        const up = (await probeHttp(`http://127.0.0.1:${port}/__agarmor_alive`)).ok
        if (up) return
        wdLog(`WATCHDOG proxy down on :${port}, restarting...`)
        const child = spawn(process.execPath, [join(ROOT, 'bin', 'agarmor.mjs'), 'divert', 'start'], {
          detached: true, stdio: 'ignore', cwd: ROOT, windowsHide: true,
        })
        child.unref()
      } catch (e) {
        wdLog('WATCHDOG err: ' + (e?.message || e))
      }
    }
    const timer = setInterval(tick, intervalMs)
    for (const sig of ['SIGINT', 'SIGTERM']) {
      process.on(sig, () => {
        clearInterval(timer)
        try { rmSync(wdPidFile(cfg), { force: true }) } catch {}
        process.exit(0)
      })
    }
    return new Promise(() => {})
  }

  if (sub === 'stop') {
    await stopDivert(cfg)
    log.ok('divert stopped')
    return EXIT.OK
  }

  if (sub === 'status') {
    const port = cfg.divert.port
    const l = listening(port)
    const pidMeta = readPidMeta(cfg)
    const mgr = resolveActiveManager(cfg, pidMeta, l.listening)
    const pid = pidMeta.pid || mgr.unitPid || (l.listening ? findListeningPid(port) : 0)
    const http = l.listening ? await probeHttp(`http://127.0.0.1:${port}/__agarmor_alive`) : { ok: false }
    if (flags.json) {
      console.log(JSON.stringify({
        port,
        listening: l.listening,
        pid,
        manager: mgr.manager,
        startedAt: pidMeta.startedAt,
        http,
      }, null, 2))
      return l.listening ? EXIT.OK : EXIT.ACTION
    }
    const mgrSuffix = mgr.label ? `  manager=${mgr.label}` : ''
    log.raw(`divert ${l.listening ? 'LISTENING :' + port : 'down'}  pid=${pid || '-'}  alive=${http.ok}${mgrSuffix}`)
    if (!l.listening) log.raw('Start with: agarmor divert start')
    return l.listening ? EXIT.OK : EXIT.ACTION
  }

  log.error('divert <start|stop|status|run|watchdog>')
  return EXIT.FATAL
}
