// Liveness probing: verify host app, language server, and local divert proxy are alive.
import {
  parseTasklistCsv,
  parseWindowsListening,
  parseLinuxListening,
  parseLinuxProcessTable,
  findProcess,
  findListeningPort,
} from '../util/proc.mjs'

export {
  parseTasklistCsv,
  parseWindowsListening,
  parseLinuxListening,
  parseLinuxProcessTable,
}

export function processRunning(name) {
  const hit = findProcess(name)
  return hit.error
    ? { running: false, error: hit.error }
    : { running: hit.running, raw: hit.raw }
}

export function listening(port) {
  const hit = findListeningPort(port)
  return hit.error
    ? { listening: false, error: hit.error }
    : { listening: hit.listening, line: hit.line }
}

/** Minimal HTTP probe: any status < 500 (including 200 or 401) proves the channel is reachable. */
export async function probeHttp(url, { timeoutMs = 8000 } = {}) {
  const ac = new AbortController()
  const t = setTimeout(() => ac.abort(), timeoutMs)
  try {
    const res = await fetch(url, { method: 'GET', signal: ac.signal })
    return { ok: res.status < 500, status: res.status }
  } catch (e) {
    return { ok: false, error: e.message }
  } finally {
    clearTimeout(t)
  }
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
