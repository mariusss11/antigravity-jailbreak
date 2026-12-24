// Unified cross-platform process, listening port, and service manager utilities (zero external deps).
import { execFileSync } from 'node:child_process'
import { IS_WIN, IS_MAC, IS_LINUX, shortName } from './platform.mjs'
import { ROOT } from './paths.mjs'

export const SYSTEMD_SERVICE_NAME = 'agarmor-divert.service'
export const LAUNCHD_LABEL = 'com.agarmor.divert'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** Parse Windows `tasklist /FO CSV /NH` output; returns true if the image name is present. */
export function parseTasklistCsv(out, name) {
  const prefix = '"' + String(name || '').toLowerCase() + '",'
  return String(out || '').split(/\r?\n/).some((l) => l.trim().toLowerCase().startsWith(prefix))
}

/** Extract matching PIDs from Windows `tasklist /FO CSV /NH` output. */
export function parseTasklistCsvPids(out, name) {
  const prefix = '"' + String(name || '').toLowerCase() + '",'
  const pids = []
  for (const raw of String(out || '').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line.toLowerCase().startsWith(prefix)) continue
    const m = line.match(/^"[^"]*","(\d+)"/)
    if (m) {
      const pid = Number(m[1])
      if (pid > 0) pids.push(pid)
    }
  }
  return [...new Set(pids)]
}

/** Parse Windows `netstat -ano -p TCP` output for an exact local listening port. */
export function parseWindowsListening(out, port) {
  const suffix = ':' + Number(port)
  for (const raw of String(out || '').split(/\r?\n/)) {
    const cols = raw.trim().split(/\s+/)
    if (cols.length < 4) continue
    if (!/^TCP$/i.test(cols[0])) continue
    if (!/^LISTENING$/i.test(cols[3])) continue
    if (cols[1].endsWith(suffix)) {
      return { listening: true, line: raw.trim(), pid: Number(cols[4]) || null }
    }
  }
  return { listening: false, line: null, pid: null }
}

/** Parse Linux `ss -ltnp` output for an exact local listening port and extract PID. */
export function parseLinuxListening(out, port) {
  const suffix = ':' + Number(port)
  for (const raw of String(out || '').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || /^State\b/i.test(line)) continue
    const cols = line.split(/\s+/)
    if (cols.length < 4) continue
    if (!/^LISTEN$/i.test(cols[0])) continue
    const local = cols[3]
    if (local.endsWith(suffix)) {
      const m = line.match(/pid=(\d+)/)
      return { listening: true, line, pid: m ? Number(m[1]) : null }
    }
  }
  return { listening: false, line: null, pid: null }
}

/** Parse `lsof -t` output into a unique list of positive numeric PIDs. */
export function parseLsofPids(out) {
  return [...new Set(
    String(out || '')
      .split(/\s+/)
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0),
  )]
}

/**
 * Parse POSIX `ps -eo pid=,comm=,args=` output and collect all matching processes while excluding
 * selfPid, ppid, agarmor processes, repo paths, and shell/search utilities.
 */
export function parseLinuxProcessTableAll(
  out,
  name,
  { selfPid = process.pid, ppid = process.ppid, excludePatterns = [] } = {},
) {
  const target = shortName(name).toLowerCase()
  if (!target) return { running: false, pid: null, pids: [], line: null, lines: [] }
  const wrappers = new Set(['node', 'sh', 'bash', 'zsh', 'dash', 'npm', 'npx', 'ps', 'pgrep', 'pkill', 'grep', 'rg'])
  const pids = []
  const lines = []
  for (const raw of String(out || '').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line) continue
    const m = line.match(/^(\d+)\s+(\S+)\s*(.*)$/)
    if (!m) continue
    const pid = Number(m[1])
    const comm = m[2].toLowerCase()
    const args = (m[3] || '').trim()
    if (!pid || pid === selfPid || pid === ppid) continue
    const argsLower = args.toLowerCase()
    // Exclude agarmor CLI / divert / test runners and any process referencing this repo
    if (/\bagarmor(?:\.mjs)?\b/.test(argsLower)) continue
    if (/(?:^|[/\\\s"'])antigravity-jailbreak(?:[/\\\s"']|$)/.test(argsLower)) continue
    if (excludePatterns.some((re) => re.test(args))) continue
    if (wrappers.has(comm)) {
      if (comm === 'ps' || comm === 'pgrep' || comm === 'pkill' || comm === 'grep' || comm === 'rg') continue
    }
    const firstTok = (args.match(/^"([^"]+)"|^'([^']+)'|^(\S+)/) || []).slice(1).find(Boolean) || ''
    const exeBase = firstTok.split(/[\\/]/).pop().toLowerCase()
    const commMatch = comm === target || comm.startsWith(target + '_') || comm.startsWith(target + '-')
    const exeMatch = exeBase === target
      || exeBase.startsWith(target + '_')
      || exeBase.startsWith(target + '-')
      || exeBase.startsWith(target + '.')
    const electronMatch = comm === 'electron'
      && argsLower.includes(target)
      && !argsLower.includes('antigravity-jailbreak')
    if (commMatch || exeMatch || electronMatch) {
      pids.push(pid)
      lines.push(line)
    }
  }
  const uniqPids = [...new Set(pids)]
  return {
    running: uniqPids.length > 0,
    pid: uniqPids[0] ?? null,
    pids: uniqPids,
    line: lines[0] ?? null,
    lines,
  }
}

/**
 * Parse Linux `ps -eo pid=,comm=,args=` output without matching agarmor itself or repo wrappers.
 * Returns `{ running, pid, line }` for strict backward compatibility.
 */
export function parseLinuxProcessTable(out, name, opts = {}) {
  const hit = parseLinuxProcessTableAll(out, name, opts)
  return { running: hit.running, pid: hit.pid, line: hit.line }
}

/** Verify a running divert process command line belongs to the given installation ROOT. */
export function isOwnerForRoot(ownerCmd, root = ROOT, { isWin = IS_WIN } = {}) {
  const cmd = String(ownerCmd || '')
  const r = String(root || '').replace(/[\\/]+$/, '')
  if (!cmd || !r) return false
  if (!/agarmor/i.test(cmd) || !/\bdivert\b/i.test(cmd)) return false
  if (isWin) {
    const normRoot = r.toLowerCase().replace(/\\/g, '/')
    const normCmd = cmd.toLowerCase().replace(/\\/g, '/')
    return normCmd.includes(normRoot)
  }
  return cmd.includes(r)
}

/** Parse tab-delimited `pid\tcmdline` rows (e.g. from Windows PowerShell CIM). */
export function parseCimCmdlines(out) {
  const rows = []
  for (const raw of String(out || '').split(/\r?\n/)) {
    const idx = raw.indexOf('\t')
    if (idx <= 0) continue
    const pid = Number(raw.slice(0, idx).trim())
    const cmd = raw.slice(idx + 1).trim()
    if (pid > 0 && cmd) rows.push({ pid, cmd })
  }
  return rows
}

/** Parse POSIX `ps -eo pid=,args=` rows into `{ pid, cmd }` entries. */
export function parsePsCmdlines(out) {
  const rows = []
  for (const raw of String(out || '').split(/\r?\n/)) {
    const m = raw.trim().match(/^(\d+)\s+(.+)$/)
    if (!m) continue
    const pid = Number(m[1])
    const cmd = m[2].trim()
    if (pid > 0 && cmd) rows.push({ pid, cmd })
  }
  return rows
}

/** Parse `systemctl --user show` key=value output. */
export function parseSystemdShow(out) {
  const map = {}
  for (const raw of String(out || '').split(/\r?\n/)) {
    const idx = raw.indexOf('=')
    if (idx <= 0) continue
    map[raw.slice(0, idx).trim()] = raw.slice(idx + 1).trim()
  }
  const loadState = map.LoadState || ''
  const activeState = map.ActiveState || ''
  const unitFileState = map.UnitFileState || ''
  const pid = Number(map.MainPID) || 0
  return {
    available: true,
    installed: loadState === 'loaded',
    active: activeState === 'active' || activeState === 'activating',
    enabled: unitFileState === 'enabled',
    pid,
    state: activeState || 'inactive',
  }
}

/** Parse `launchctl list <label>` or `launchctl print` output for loaded/PID state. */
export function parseLaunchdShow(out) {
  const text = String(out || '')
  if (!text.trim()) return { available: true, loaded: false, active: false, pid: 0 }
  const m = text.match(/"PID"\s*=\s*(\d+)/) || text.match(/\bpid\s*=\s*(\d+)/i)
  const pid = m ? Number(m[1]) : 0
  return { available: true, loaded: true, active: pid > 0, pid }
}

/** Check whether a process PID is currently alive. */
export function isPidAlive(pid) {
  const n = Number(pid)
  if (!Number.isInteger(n) || n <= 0) return false
  try {
    process.kill(n, 0)
    return true
  } catch (e) {
    return e?.code === 'EPERM'
  }
}

/** Find whether a local TCP port is listening and return `{ listening, line, pid }`. */
export function findListeningPort(port) {
  const p = Number(port)
  if (!Number.isInteger(p) || p <= 0) return { listening: false, line: null, pid: null }

  if (IS_MAC) {
    try {
      const out = execFileSync('lsof', ['-nP', `-iTCP:${p}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8', timeout: 10000 })
      const pid = parseLsofPids(out)[0] || null
      return { listening: Boolean(pid), line: pid ? `pid ${pid}` : null, pid }
    } catch (e) {
      if (e?.status === 1) return { listening: false, line: null, pid: null }
      return { listening: false, line: null, pid: null, error: e.message }
    }
  }

  if (IS_LINUX) {
    try {
      const out = execFileSync('ss', ['-ltnp'], { encoding: 'utf8', timeout: 10000 })
      const hit = parseLinuxListening(out, p)
      if (hit.listening && !hit.pid) {
        try {
          const lsofOut = execFileSync('lsof', ['-nP', `-iTCP:${p}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8', timeout: 5000 })
          const pid = parseLsofPids(lsofOut)[0] || null
          if (pid) return { ...hit, pid }
        } catch {}
      }
      return hit
    } catch {
      try {
        const out = execFileSync('lsof', ['-nP', `-iTCP:${p}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8', timeout: 10000 })
        const pid = parseLsofPids(out)[0] || null
        return { listening: Boolean(pid), line: pid ? `pid ${pid}` : null, pid }
      } catch (e) {
        if (e?.status === 1) return { listening: false, line: null, pid: null }
        return { listening: false, line: null, pid: null, error: e.message }
      }
    }
  }

  try {
    const out = execFileSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8', timeout: 15000, windowsHide: true })
    return parseWindowsListening(out, p)
  } catch (e) {
    return { listening: false, line: null, pid: null, error: e.message }
  }
}

/** Return the listening PID on a local TCP port, or 0 if none. */
export function findListeningPid(port) {
  return Number(findListeningPort(port).pid) || 0
}

/** Find matching host processes safely across Windows, macOS, and Linux. */
export function findProcess(name, opts = {}) {
  const { selfPid = process.pid, ppid = process.ppid } = opts

  if (IS_LINUX) {
    try {
      const out = execFileSync('ps', ['-eo', 'pid=,comm=,args='], { encoding: 'utf8', timeout: 10000 })
      const hit = parseLinuxProcessTableAll(out, name, { selfPid, ppid })
      return { running: hit.running, pid: hit.pid, pids: hit.pids, raw: hit.pid ? String(hit.pid) : '' }
    } catch (e) {
      return { running: false, pid: null, pids: [], raw: '', error: e.message }
    }
  }

  if (IS_MAC) {
    const short = shortName(name)
    try {
      const out = execFileSync('pgrep', ['-x', short], { encoding: 'utf8', timeout: 10000 })
      const pids = parseLsofPids(out).filter((pid) => pid !== selfPid && pid !== ppid)
      if (pids.length) {
        return { running: true, pid: pids[0], pids, raw: String(pids[0]) }
      }
    } catch {}
    try {
      const out = execFileSync('ps', ['-eo', 'pid=,comm=,args='], { encoding: 'utf8', timeout: 10000 })
      const hit = parseLinuxProcessTableAll(out, name, { selfPid, ppid })
      return { running: hit.running, pid: hit.pid, pids: hit.pids, raw: hit.pid ? String(hit.pid) : '' }
    } catch (e) {
      return { running: false, pid: null, pids: [], raw: '', error: e.message }
    }
  }

  try {
    const out = execFileSync('tasklist', ['/FI', `IMAGENAME eq ${name}`, '/FO', 'CSV', '/NH'], {
      encoding: 'utf8', timeout: 15000, windowsHide: true,
    })
    const running = parseTasklistCsv(out, name)
    const pids = running ? parseTasklistCsvPids(out, name) : []
    return {
      running,
      pid: pids[0] ?? null,
      pids,
      raw: out.split(/\r?\n/)[0] || '',
    }
  } catch (e) {
    return { running: false, pid: null, pids: [], raw: '', error: e.message }
  }
}

/** List running Node.js processes with `{ pid, cmd }` across Windows and POSIX. */
export function listNodeCmdlines() {
  if (IS_WIN) {
    try {
      // Force UTF-8 output so non-ASCII paths in ROOT match reliably on localized Windows.
      const script = "[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); "
        + "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | ForEach-Object { $_.ProcessId.ToString() + [char]9 + $_.CommandLine }"
      const out = execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
        encoding: 'utf8', timeout: 20000, windowsHide: true,
      })
      return parseCimCmdlines(out)
    } catch {
      return []
    }
  }

  try {
    const fmt = IS_MAC ? 'pid=,command=' : 'pid=,args='
    const out = execFileSync('ps', ['-eo', fmt], { encoding: 'utf8', timeout: 10000 })
    return parsePsCmdlines(out).filter((row) => {
      const firstTok = (row.cmd.match(/^"([^"]+)"|^'([^']+)'|^(\S+)/) || []).slice(1).find(Boolean) || ''
      const base = firstTok.split(/[\\/]/).pop().toLowerCase()
      return base === 'node' || base === 'nodejs' || base.startsWith('node-')
    })
  } catch {
    return []
  }
}

/** Retrieve the full command line for a specific PID, or empty string if unavailable. */
export function getProcessCmdline(pid) {
  const n = Number(pid)
  if (!Number.isInteger(n) || n <= 0) return ''
  try {
    if (IS_MAC) {
      return execFileSync('ps', ['-o', 'command=', '-p', String(n)], { encoding: 'utf8', timeout: 10000 }).trim()
    }
    if (IS_LINUX) {
      return execFileSync('ps', ['-o', 'args=', '-p', String(n)], { encoding: 'utf8', timeout: 10000 }).trim()
    }
    return (listNodeCmdlines().find((r) => r.pid === n) || {}).cmd || ''
  } catch {
    return ''
  }
}

/**
 * Find PIDs whose command line matches `regex`, optionally filtered by `rootFilter`
 * and excluding the current process.
 */
export function findProcessesByPattern(
  regex,
  { rootFilter = null, excludeSelf = true, cmdlines = null, isWin = IS_WIN } = {},
) {
  const rows = Array.isArray(cmdlines) ? cmdlines : (() => {
    if (IS_WIN) return listNodeCmdlines()
    try {
      const fmt = IS_MAC ? 'pid=,command=' : 'pid=,args='
      const out = execFileSync('ps', ['-eo', fmt], { encoding: 'utf8', timeout: 10000 })
      return parsePsCmdlines(out)
    } catch {
      return []
    }
  })()

  const normRoot = rootFilter
    ? (isWin ? String(rootFilter).replace(/[\\/]+$/, '').toLowerCase().replace(/\\/g, '/') : String(rootFilter).replace(/[\\/]+$/, ''))
    : null

  const matched = []
  for (const row of rows) {
    if (!row || !row.pid || !row.cmd) continue
    if (excludeSelf && row.pid === process.pid) continue
    if (regex.global) regex.lastIndex = 0
    if (!regex.test(row.cmd)) continue
    if (normRoot) {
      const hay = isWin ? row.cmd.toLowerCase().replace(/\\/g, '/') : row.cmd
      if (!hay.includes(normRoot)) continue
    }
    matched.push(row.pid)
  }
  return [...new Set(matched)]
}

/**
 * Gracefully terminate a list of PIDs with SIGTERM, then escalate surviving PIDs to SIGKILL.
 * Returns `{ killed, remaining }`.
 */
export async function terminatePids(
  pids,
  {
    timeoutMs = 3000,
    forceMs = 1500,
    pollMs = 100,
    isAlive = isPidAlive,
    killFn = (pid, sig) => process.kill(pid, sig),
  } = {},
) {
  const targets = [...new Set((pids || []).map(Number).filter((p) => Number.isInteger(p) && p > 0 && isAlive(p)))]
  if (!targets.length) return { killed: [], remaining: [] }

  // Send SIGTERM synchronously before first await so even fire-and-forget callers deliver signals immediately.
  for (const pid of targets) {
    try { killFn(pid, 'SIGTERM') } catch {}
  }

  const termUntil = Date.now() + Math.max(0, timeoutMs)
  while (Date.now() < termUntil && targets.some(isAlive)) {
    await sleep(Math.min(pollMs, Math.max(10, termUntil - Date.now())))
  }

  const survivors = targets.filter(isAlive)
  if (survivors.length) {
    for (const pid of survivors) {
      try { killFn(pid, 'SIGKILL') } catch {}
    }
    const killUntil = Date.now() + Math.max(0, forceMs)
    while (Date.now() < killUntil && survivors.some(isAlive)) {
      await sleep(Math.min(pollMs, Math.max(10, killUntil - Date.now())))
    }
  }

  const remaining = targets.filter(isAlive)
  const killed = targets.filter((p) => !remaining.includes(p))
  return { killed, remaining }
}

/** Inspect a Linux `systemd --user` service safely (never throws if systemctl is absent). */
export function systemdUnitStatus(
  serviceName = SYSTEMD_SERVICE_NAME,
  { exec = execFileSync, platform = process.platform } = {},
) {
  const unavailable = { available: false, installed: false, active: false, enabled: false, pid: 0, state: 'unavailable' }
  if (platform !== 'linux') return unavailable
  try {
    const out = exec(
      'systemctl',
      ['--user', 'show', serviceName, '--property=LoadState,ActiveState,SubState,UnitFileState,MainPID', '--no-pager'],
      { encoding: 'utf8', timeout: 5000 },
    )
    return parseSystemdShow(out)
  } catch {
    return unavailable
  }
}

/** Stop a Linux `systemd --user` service safely if active (never throws). */
export function stopSystemdUnit(
  serviceName = SYSTEMD_SERVICE_NAME,
  { exec = execFileSync, platform = process.platform } = {},
) {
  if (platform !== 'linux') return { ok: false, stopped: false, available: false }
  const st = systemdUnitStatus(serviceName, { exec, platform })
  if (!st.available) return { ok: true, stopped: false, available: false }
  if (!st.active) return { ok: true, stopped: false, available: true }
  try {
    exec('systemctl', ['--user', 'stop', serviceName], { encoding: 'utf8', timeout: 10000 })
    return { ok: true, stopped: true, available: true }
  } catch (e) {
    return { ok: false, stopped: false, available: true, error: e.message }
  }
}

/** Inspect a macOS `launchd` LaunchAgent safely (never throws if launchctl is absent). */
export function launchdStatus(
  label = LAUNCHD_LABEL,
  { exec = execFileSync, platform = process.platform } = {},
) {
  const unavailable = { available: false, loaded: false, active: false, pid: 0 }
  if (platform !== 'darwin') return unavailable
  try {
    const out = exec('launchctl', ['list', label], { encoding: 'utf8', timeout: 5000 })
    return parseLaunchdShow(out)
  } catch (e) {
    if (e?.code === 'ENOENT') return unavailable
    // Non-zero exit usually means the label is not loaded while launchctl itself is available.
    return { available: true, loaded: false, active: false, pid: 0 }
  }
}

/** Stop / unload a macOS `launchd` LaunchAgent safely (never throws). */
export function stopLaunchdUnit(
  label = LAUNCHD_LABEL,
  { exec = execFileSync, platform = process.platform, uid = typeof process.getuid === 'function' ? process.getuid() : null } = {},
) {
  if (platform !== 'darwin') return { ok: false, stopped: false, available: false }
  const st = launchdStatus(label, { exec, platform })
  if (!st.available) return { ok: true, stopped: false, available: false }
  if (!st.loaded && !st.active) return { ok: true, stopped: false, available: true }
  try {
    if (uid !== null) {
      exec('launchctl', ['bootout', `gui/${uid}/${label}`], { encoding: 'utf8', timeout: 10000 })
    } else {
      exec('launchctl', ['stop', label], { encoding: 'utf8', timeout: 10000 })
    }
    return { ok: true, stopped: true, available: true }
  } catch {
    try {
      exec('launchctl', ['stop', label], { encoding: 'utf8', timeout: 10000 })
      return { ok: true, stopped: true, available: true }
    } catch (e) {
      return { ok: false, stopped: false, available: true, error: e.message }
    }
  }
}

/**
 * Detect the platform's available background service manager:
 * `'systemd' | 'nohup' | 'launchd' | 'watchdog' | 'direct'`.
 */
export function detectServiceManager({
  platform = process.platform,
  serviceName = SYSTEMD_SERVICE_NAME,
  label = LAUNCHD_LABEL,
  exec = execFileSync,
} = {}) {
  if (platform === 'win32') return 'watchdog'
  if (platform === 'darwin') {
    const st = launchdStatus(label, { exec, platform })
    return st.available ? 'launchd' : 'direct'
  }
  if (platform === 'linux') {
    const st = systemdUnitStatus(serviceName, { exec, platform })
    return st.available ? 'systemd' : 'nohup'
  }
  return 'direct'
}
