// 探活：落盘 exe/asar 之后必须能证明宿主还活着、且 LS 连的是 divert
import { execFileSync } from 'node:child_process'
import { IS_MAC, IS_LINUX, shortName } from '../util/platform.mjs'

/** 按 /FO CSV /NH 解析 Windows tasklist，避免中/繁/日文系统下 "no tasks" 本地化文本误判 */
export function parseTasklistCsv(out, name) {
  const prefix = '"' + String(name || '').toLowerCase() + '",'
  return String(out || '').split(/\r?\n/).some((l) => l.trim().toLowerCase().startsWith(prefix))
}

/** 精确匹配 netstat TCP LISTENING 的本地地址端口列，避免 :5010 子串误命中 :50100 或外端地址 */
export function parseWindowsListening(out, port) {
  const suffix = ':' + Number(port)
  for (const raw of String(out || '').split(/\r?\n/)) {
    const cols = raw.trim().split(/\s+/)
    if (cols.length < 4) continue
    if (!/^TCP$/i.test(cols[0])) continue
    if (!/^LISTENING$/i.test(cols[3])) continue
    if (cols[1].endsWith(suffix)) return { listening: true, line: raw.trim(), pid: Number(cols[4]) || null }
  }
  return { listening: false, line: null, pid: null }
}

/** 解析 Linux `ss -ltnp` 输出，精确匹配本地端口并提取 pid */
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

/** Parse Linux `ps -eo pid=,comm=,args=` output without matching agarmor itself or shell wrappers in this repo. */
export function parseLinuxProcessTable(out, name, { selfPid = process.pid, ppid = process.ppid } = {}) {
  const target = shortName(name).toLowerCase()
  if (!target) return { running: false, pid: null, line: null }
  const wrappers = new Set(['node', 'sh', 'bash', 'zsh', 'dash', 'npm', 'npx', 'ps', 'pgrep', 'grep', 'rg'])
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
    // Exclude agarmor CLI / divert / test runners and shell wrappers operating inside this repo
    if (wrappers.has(comm)) {
      if (/\bagarmor(?:\.mjs)?\b/.test(argsLower) || /(?:^|[/\\\s"'])antigravity-jailbreak(?:[/\\\s"']|$)/.test(argsLower)) continue
      if (comm === 'ps' || comm === 'pgrep' || comm === 'grep' || comm === 'rg') continue
    }
    // Extract executable basename from argv[0]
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
      return { running: true, pid, line }
    }
  }
  return { running: false, pid: null, line: null }
}

export function processRunning(name) {
  if (IS_MAC || IS_LINUX) {
    const short = shortName(name)
    try {
      const out = execFileSync('pgrep', ['-x', short], { encoding: 'utf8', timeout: 10000 }).trim()
      if (out) return { running: true, raw: out.split(/\s+/)[0] || '' }
    } catch {}
    if (IS_LINUX) {
      try {
        const out = execFileSync('ps', ['-eo', 'pid=,comm=,args='], { encoding: 'utf8', timeout: 10000 })
        const hit = parseLinuxProcessTable(out, name)
        return { running: hit.running, raw: hit.pid ? String(hit.pid) : '' }
      } catch (e) { return { running: false, error: e.message } }
    }
    return { running: false, raw: '' }
  }
  try {
    const out = execFileSync('tasklist', ['/FI', `IMAGENAME eq ${name}`, '/FO', 'CSV', '/NH'], { encoding: 'utf8', windowsHide: true })
    return { running: parseTasklistCsv(out, name), raw: out.split(/\r?\n/)[0] || '' }
  } catch (e) { return { running: false, error: e.message } }
}

export function listening(port) {
  if (IS_MAC) {
    try {
      const out = execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8', timeout: 10000 }).trim()
      const pid = out.split(/\s+/).filter(Boolean)[0] || null
      return { listening: Boolean(pid), line: pid ? `pid ${pid}` : null }
    } catch (e) { return { listening: false, error: e.message } }
  }
  if (IS_LINUX) {
    try {
      const out = execFileSync('ss', ['-ltnp'], { encoding: 'utf8', timeout: 10000 })
      const hit = parseLinuxListening(out, port)
      return { listening: hit.listening, line: hit.line }
    } catch {
      try {
        const out = execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t'], { encoding: 'utf8', timeout: 10000 }).trim()
        const pid = out.split(/\s+/).filter(Boolean)[0] || null
        return { listening: Boolean(pid), line: pid ? `pid ${pid}` : null }
      } catch (e) { return { listening: false, error: e.message } }
    }
  }
  try {
    const out = execFileSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8', windowsHide: true })
    const hit = parseWindowsListening(out, port)
    return { listening: hit.listening, line: hit.line }
  } catch (e) { return { listening: false, error: e.message } }
}

/** 一条最小请求：能拿到 200 或 401（鉴权错）都说明通道在 */
export async function probeHttp(url, { timeoutMs = 8000 } = {}) {
  const ac = new AbortController()
  const t = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const res = await fetch(url, { method: 'GET', signal: ac.signal })
    return { ok: res.status < 500, status: res.status }
  } catch (e) { return { ok: false, error: e.message } } finally { clearTimeout(t) }
}

export async function aliveReport(cfg) {
  const app = processRunning('Antigravity.exe')
  const ls = processRunning('language_server.exe')
  const divert = listening(cfg.divert?.port ?? 50100)
  const http = divert.listening ? await probeHttp(`http://127.0.0.1:${cfg.divert?.port ?? 50100}/__agarmor_alive`) : { ok: false }
  const reasons = []
  if (!app.running) reasons.push('app-not-running')
  if (!ls.running) reasons.push('ls-not-running')
  if (!divert.listening) reasons.push('divert-not-listening')
  return { app, ls, divert, http, reasons, ok: reasons.length === 0 }
}
