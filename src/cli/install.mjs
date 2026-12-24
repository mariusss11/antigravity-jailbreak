// install: layered install (dry-run by default). Computes pending per layer; 0 is noop.
import { EXIT } from '../util/args.mjs'
import { log } from '../util/log.mjs'
import { resolveLang, createTranslator } from '../util/i18n.mjs'
import { loadProfile } from '../host/profile.mjs'
import { processRunning } from '../probe/alive.mjs'
import { ensureFreePort } from '../util/net.mjs'
import * as baseline from '../layers/baseline.mjs'
import * as rules from '../layers/rules.mjs'
import * as agent from '../layers/agent.mjs'
import * as hooks from '../layers/hooks.mjs'
import * as ide from '../layers/ide.mjs'
import * as binary from '../layers/binary.mjs'
import * as update from '../layers/update.mjs'
import * as cli from '../layers/cli.mjs'
import { signAppBundle } from '../util/platform.mjs'
import { readStamp, writeStamp } from '../state/stamp.mjs'
import { ownDivertOn } from './divert.mjs'

export const LAYERS = { baseline, rules, agent, hooks, ide, binary, cli, update }

export function parseLayers(opts = {}, flags = {}, tr = createTranslator('en')) {
  if (flags.native) return ['baseline', 'rules', 'agent', 'hooks']
  if (flags.lite) return ['baseline', 'rules', 'hooks']
  if (!opts.layer) return ['baseline', 'rules', 'hooks', 'ide', 'binary', 'cli', 'update']
  const want = String(opts.layer).split(',').map((s) => s.trim()).filter(Boolean)
  for (const w of want) {
    if (!LAYERS[w]) {
      throw new Error(tr('install.unknownLayer', { layer: w, available: Object.keys(LAYERS).join('/') }))
    }
  }
  return want
}

export function run(cfg = {}, { flags = {}, opts = {} } = {}) {
  const tr = createTranslator(resolveLang({ flagLang: opts?.lang, cfg }))
  const layers = parseLayers(opts, flags, tr)
  const workspaces = opts.workspaces ? String(opts.workspaces).split(',').filter(Boolean) : []
  const prof = loadProfile(cfg, null, { autoAdapt: Boolean(flags.apply), saveAdapted: Boolean(flags.apply) })
  if (prof.adaptedFrom) {
    log.ok(tr('install.autoAdapted', {
      version: prof.version,
      from: prof.adaptedFrom,
      coverage: (prof.coverage * 100).toFixed(1),
    }))
  }
  let pending = 0
  let worst = EXIT.OK
  const rows = []

  // Ensure the divert port is free before rewriting asar endpoints:
  // if another process holds the port, fall forward to a free port and persist it
  // so asar and the divert proxy use the same port.
  if (layers.includes('ide')) {
    return ensurePortThenInstall(cfg, { flags, opts, layers, workspaces, prof, pending, worst, rows, tr })
  }
  return installLayers(cfg, { flags, layers, workspaces, prof, pending, worst, rows, tr })
}

async function ensurePortThenInstall(cfg, ctx) {
  const { flags, tr } = ctx
  // Reuse our own running divert proxy instead of treating it as a conflict.
  const own = await ownDivertOn(cfg)
  if (own.ours) {
    log.info(tr('install.divertOwnRunning', { port: own.port }))
    return installLayers(cfg, ctx)
  }
  const r = await ensureFreePort(cfg, { apply: Boolean(flags.apply) })
  if (!r.free) {
    log.error(tr('install.divertNoFreePort', { error: r.error || 'no-free-port' }))
    ctx.worst = EXIT.ACTION
    return installLayers(cfg, ctx)
  }
  if (r.changed) {
    // Apply the new port immediately to subsequent layers in this run.
    cfg.divert = { ...(cfg.divert || {}), port: r.port }
    log.warn(tr('install.divertPortMoved', {
      previous: r.previous,
      port: r.port,
      suffix: flags.apply ? tr('install.divertPortSaved') : tr('install.divertPortDryRun'),
    }))
  } else {
    log.info(tr('install.divertPortFree', { port: r.port }))
  }
  return installLayers(cfg, ctx)
}

function installLayers(cfg, { flags, layers, workspaces, prof, pending, worst, rows, tr }) {
  let bundleChanged = false
  for (const name of layers) {
    const mod = LAYERS[name]
    const st = (name === 'ide' || name === 'binary')
      ? mod.status(cfg, prof.ok ? prof.profile : null)
      : mod.status(cfg, { workspaces })
    rows.push({ layer: name, pending: st.pending, notes: st.notes })
    pending += st.pending
    if (st.pending === 0) { log.info(tr('install.layerAligned', { layer: name })); continue }

    // App should be closed while writing exe/asar; --force overrides (still subject to OS file locks).
    const needsClosed = name === 'ide' || name === 'binary'
    if (needsClosed && processRunning('Antigravity.exe').running && !flags.force) {
      log.warn(tr('install.appRunningDeferred', { layer: name }))
      rows[rows.length - 1].deferred = true
      worst = Math.max(worst, EXIT.ACTION)
      continue
    }

    const r = name === 'update'
      ? mod.freeze(cfg, { apply: flags.apply, withHosts: Boolean(flags['with-hosts']) })
      : mod.install(cfg, {
        apply: flags.apply, workspaces,
        profile: prof.ok ? prof.profile : null,
        force: Boolean(flags.force),
        forceForeign: Boolean(flags['force-foreign']),
      })
    if (r?.reason) {
      rows[rows.length - 1].blocked = r.reason
      if (!['planned'].includes(r.reason)) worst = Math.max(worst, EXIT.ACTION)
    }
    // ide / binary / update modify files inside the .app bundle; re-sign on macOS.
    if (flags.apply && ['ide', 'binary', 'update'].includes(name) && (r?.changed || r?.ok)) bundleChanged = true
  }

  if (flags.apply && bundleChanged) {
    const s = signAppBundle(cfg)
    if (s.ok) log.ok(tr('install.signOk', { bundle: s.bundle }))
    else if (!s.skipped) log.error(tr('install.signFail', { err: s.err }))
  }

  if (flags.apply && worst === EXIT.OK) {
    const prevLayers = readStamp(cfg)?.layers || {}
    const nextLayers = { ...prevLayers }
    for (const name of layers) {
      if (!nextLayers[name]) nextLayers[name] = { aligned: true, version: prof.version || null }
    }
    writeStamp(cfg, { version: prof.version || null, layers: nextLayers })
  }

  if (flags.json) { console.log(JSON.stringify({ applied: Boolean(flags.apply), pending, rows }, null, 2)); return pending && !flags.apply ? EXIT.ACTION : worst }
  if (!pending) { log.ok(tr('install.allAligned')); return worst }
  if (!flags.apply) { log.warn(tr('install.pending', { count: pending })); return EXIT.ACTION }
  log.ok(tr('install.applied'))
  return worst
}
