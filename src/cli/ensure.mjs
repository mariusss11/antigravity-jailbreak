// ensure: idempotent self-heal. Branch table per architecture §7.
import { EXIT } from '../util/args.mjs'
import { resolveLang, createTranslator } from '../util/i18n.mjs'
import { log } from '../util/log.mjs'
import { loadProfile } from '../host/profile.mjs'
import { processRunning } from '../probe/alive.mjs'
import * as binary from '../layers/binary.mjs'
import * as update from '../layers/update.mjs'
import * as scrub from '../layers/scrub.mjs'
import { cooling, remainingMs } from '../state/settle.mjs'
import * as baseline from '../layers/baseline.mjs'
import * as rules from '../layers/rules.mjs'
import * as hooks from '../layers/hooks.mjs'
import * as ide from '../layers/ide.mjs'
import * as cli from '../layers/cli.mjs'
import { signAppBundle } from '../util/platform.mjs'

const SOFT = { baseline, rules, hooks, cli }

export function run(cfg, { flags = {}, opts = {} } = {}) {
  const cliOnly = Boolean(flags['cli-only']) || cfg.mode === 'cli-only'
  const tr = createTranslator(resolveLang({ flagLang: opts.lang, cfg }))

  const prof = cliOnly
    ? { ok: false, error: 'cli-only' }
    : loadProfile(cfg, null, { autoAdapt: Boolean(flags.apply), saveAdapted: Boolean(flags.apply) })
  if (prof.adaptedFrom) {
    log.ok(tr('ensure.profileAdapted', {
      version: prof.version,
      from: prof.adaptedFrom,
      coverage: (prof.coverage * 100).toFixed(1),
    }))
  }
  let worst = EXIT.OK
  let bundleChanged = false
  const rows = []

  if (cooling(cfg) && !flags.force) {
    log.warn(tr('ensure.cooling', { seconds: Math.ceil(remainingMs(cfg) / 1000) }))
    return EXIT.SKIP
  }

  // Binary layer
  if (cliOnly) {
    rows.push({ layer: 'binary', state: 'skipped:cli-only' })
  } else if (!prof.ok) {
    log.error(tr('ensure.profileUnavailable', { err: prof.error }))
    worst = Math.max(worst, EXIT.ACTION)
    rows.push({ layer: 'binary', state: 'blocked:no-profile' })
  } else {
    const st = binary.status(cfg, prof.profile)
    rows.push({ layer: 'binary', state: st.pending ? 'pending:' + st.notes.join(',') : 'aligned' })
    if (st.notes.includes('need-reanchor')) { log.error(tr('ensure.needReanchor')); worst = Math.max(worst, EXIT.ACTION) }
    else if (st.notes.includes('foreign-armor')) { log.error(tr('ensure.foreignArmor')); worst = Math.max(worst, EXIT.ACTION) }
    else if (st.pending) {
      if (processRunning('language_server.exe').running && !flags.force) {
        log.warn(tr('ensure.binaryDeferred'))
        worst = Math.max(worst, EXIT.ACTION)
      } else if (!flags.apply) { log.warn(tr('ensure.binaryDryRun', { count: st.pending })); worst = Math.max(worst, EXIT.ACTION) }
      else {
        const r = binary.install(cfg, { apply: true, profile: prof.profile, force: Boolean(flags.force) })
        if (r.changed) { log.ok(tr('ensure.binaryHealed')); bundleChanged = true }
        else { log.error(tr('ensure.binaryUnchanged', { reason: r.reason || tr('ensure.unchanged') })); worst = Math.max(worst, EXIT.ACTION) }
      }
    }
  }

  // IDE layer (requires app closed while writing asar)
  if (cliOnly) {
    rows.push({ layer: 'ide', state: 'skipped:cli-only' })
  } else {
    const st = ide.status(cfg, prof.ok ? prof.profile : null)
    rows.push({ layer: 'ide', state: st.pending ? 'pending:' + st.notes.join(',') : 'aligned' })
    if (st.pending) {
      if (processRunning('Antigravity.exe').running && !flags.force) {
        log.warn(tr('ensure.ideDeferred'))
        worst = Math.max(worst, EXIT.ACTION)
      } else if (!flags.apply) {
        log.warn(tr('ensure.ideDryRun', { notes: st.notes.join(',') }))
        worst = Math.max(worst, EXIT.ACTION)
      } else {
        const r = ide.install(cfg, { apply: true, profile: prof.ok ? prof.profile : null })
        if (r.changed) { log.ok(tr('ensure.ideHealed')); bundleChanged = true }
        else { log.error(tr('ensure.ideUnchanged', { reason: r.reason || tr('ensure.unchanged') })); worst = Math.max(worst, EXIT.ACTION) }
      }
    }
  }

  // Auto-updater freeze
  if (cliOnly) {
    rows.push({ layer: 'update', state: 'skipped:cli-only' })
  } else {
    const st = update.status(cfg)
    rows.push({ layer: 'update', state: st.pending ? 'pending:' + st.notes.join(',') : 'aligned' })
    if (st.pending) {
      if (!flags.apply) { log.warn(tr('ensure.updateDryRun')); worst = Math.max(worst, EXIT.ACTION) }
      else {
        const r = update.freeze(cfg, { apply: true })
        if (r.ok) { log.ok(tr('ensure.updateFrozen')); bundleChanged = true }
        else { log.error('update: ' + r.reason); worst = Math.max(worst, EXIT.ACTION) }
      }
    }
  }

  // Scrub: foreign armor residuals (legacy rule blocks / conflict dirs / zombie keys)
  {
    const st = scrub.scan(cfg)
    rows.push({ layer: 'scrub', state: st.pending ? 'pending:' + st.pending : 'aligned' })
    if (st.pending) {
      if (!flags.apply) { log.warn(tr('ensure.scrubDryRun', { count: st.pending })); worst = Math.max(worst, EXIT.ACTION) }
      else {
        const r = scrub.install(cfg, { apply: true })
        if (r.ok) log.ok(tr('ensure.scrubCleaned', { count: st.pending }))
        else { log.error(tr('ensure.scrubFailed')); worst = Math.max(worst, EXIT.ACTION) }
      }
    }
  }

  // Soft layers: re-apply when pending
  for (const [name, mod] of Object.entries(SOFT)) {
    const st = mod.status(cfg, {})
    rows.push({ layer: name, state: st.pending ? 'pending:' + st.pending : 'aligned' })
    if (st.pending === 0) continue
    if (!flags.apply) { log.warn(tr('ensure.softDryRun', { name, count: st.pending })); worst = Math.max(worst, EXIT.ACTION); continue }
    mod.install(cfg, { apply: true })
    const after = mod.status(cfg, {})
    if (after.pending) { log.error(tr('ensure.softStillPending', { name, count: after.pending })); worst = Math.max(worst, EXIT.ACTION) }
    else log.ok(tr('ensure.softHealed', { name }))
  }

  if (flags.apply && bundleChanged) {
    const s = signAppBundle(cfg)
    if (s.ok) log.ok(tr('ensure.signOk', { bundle: s.bundle }))
    else if (!s.skipped) log.error(tr('ensure.signFail', { err: s.err }))
  }

  if (flags.json) console.log(JSON.stringify({ applied: Boolean(flags.apply), rows }, null, 2))
  return worst
}
