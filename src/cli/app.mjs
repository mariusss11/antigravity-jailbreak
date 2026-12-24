// app: start/stop/restart the host application (uses WMI on Windows so detached GUI survives).
import { EXIT } from '../util/args.mjs'
import { log } from '../util/log.mjs'
import { resolveLang, createTranslator } from '../util/i18n.mjs'
import { isRunning, killApp, launchApp } from '../util/launch.mjs'
import { join, dirname } from 'node:path'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { status as ideStatus, rollback as ideRollback } from '../layers/ide.mjs'
import { listening } from '../probe/alive.mjs'
import { IS_MAC, IS_LINUX, appBundleOf } from '../util/platform.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const BIN = join(HERE, '..', '..', 'bin', 'agarmor.mjs')

/** Ensure the local divert proxy is alive whenever app.asar points to localhost. */
async function ensureDivertAlive(cfg, tr) {
  const st = ideStatus(cfg)
  if (!st.local) return { ok: true, note: tr('app.asarNotDiverted') }
  const port = cfg.divert?.port ?? 50100
  const alive = () => Boolean(listening(port).listening)
  if (alive()) return { ok: true, note: tr('app.proxyRunning') }

  log.warn(tr('app.proxyDownWarn', { port }))
  try {
    const child = spawn(process.execPath, [BIN, 'divert', 'start'], {
      cwd: join(HERE, '..', '..'), detached: true, stdio: 'ignore', windowsHide: true,
    })
    child.unref()
  } catch (e) {
    log.error(tr('app.proxyStartFail', { message: e.message }))
  }
  for (let i = 0; i < 24; i++) {
    await new Promise((r) => setTimeout(r, 250))
    if (alive()) return { ok: true, note: tr('app.proxyAutoStarted') }
  }
  return { ok: false, note: tr('app.proxyUnrecoverable') }
}

export async function run(cfg = {}, { flags = {}, opts = {}, rest = [] } = {}) {
  const tr = createTranslator(resolveLang({ flagLang: opts?.lang, cfg }))
  const sub = rest[0] || 'status'
  // macOS uses .app bundle (open -a), Linux prefers antigravity/Antigravity, Windows uses exe.
  const exe = IS_MAC
    ? appBundleOf(cfg.hostRoot || '')
    : IS_LINUX
      ? (existsSync(join(cfg.hostRoot || '', 'antigravity'))
          ? join(cfg.hostRoot || '', 'antigravity')
          : join(cfg.hostRoot || '', 'Antigravity'))
      : join(cfg.hostRoot || '', 'Antigravity.exe')

  if (sub === 'status') {
    log.raw('app ' + (isRunning() ? tr('app.statusRunning') : tr('app.statusStopped')))
    return EXIT.OK
  }
  if (sub === 'stop') {
    killApp()
    log.ok(tr('app.stopped'))
    return EXIT.OK
  }
  if (sub === 'start' || sub === 'restart') {
    // Restart when CDP is requested and the existing single-instance process has no CDP port open.
    const wantsCdp = Boolean(opts.cdp)
    const cdpAlive = wantsCdp && Boolean(listening(Number(opts.cdp)).listening)
    if (isRunning() && (sub === 'restart' || (wantsCdp && !cdpAlive))) {
      killApp()
      await new Promise((r) => setTimeout(r, 2500))
    }

    // Consistency gate: prefer rolling back asar over launching with a broken local endpoint.
    const g = await ensureDivertAlive(cfg, tr)
    if (!g.ok) {
      log.warn(tr('app.rollbackAsarWarn'))
      try {
        const r = ideRollback(cfg)
        log.warn(tr('app.rollbackAsarResult', { result: r.restored ? 'ok' : (r.reason || 'failed') }))
      } catch (e) { log.error(tr('app.rollbackAsarFail', { message: e.message })) }
    } else {
      log.info(g.note)
    }

    const args = opts.cdp ? ['--remote-debugging-port=' + opts.cdp] : []
    const r = launchApp(exe, args)
    log.ok(opts.cdp ? tr('app.startedCdp', { pid: r.pid, cdp: opts.cdp }) : tr('app.started', { pid: r.pid }))
    return EXIT.OK
  }
  log.error(tr('app.usage'))
  return EXIT.FATAL
}
