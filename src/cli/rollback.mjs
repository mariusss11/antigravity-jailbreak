// rollback: single-layer restore (content-addressed originals preferred).
import { EXIT } from '../util/args.mjs'
import { log } from '../util/log.mjs'
import { resolveLang, createTranslator } from '../util/i18n.mjs'
import * as baseline from '../layers/baseline.mjs'
import * as rules from '../layers/rules.mjs'
import * as agent from '../layers/agent.mjs'
import * as hooks from '../layers/hooks.mjs'
import * as ide from '../layers/ide.mjs'
import * as binary from '../layers/binary.mjs'
import * as cli from '../layers/cli.mjs'
import * as update from '../layers/update.mjs'
import { loadProfile } from '../host/profile.mjs'
import { signAppBundle } from '../util/platform.mjs'

export async function run(cfg = {}, { opts = {} } = {}) {
  const tr = createTranslator(resolveLang({ flagLang: opts?.lang, cfg }))
  const layers = String(opts.layer || '').split(',').map((s) => s.trim()).filter(Boolean)
  if (!layers.length) { log.error(tr('rollback.needLayer')); return EXIT.FATAL }
  let worst = EXIT.OK
  for (const name of layers) {
    if (name === 'baseline') {
      const r = baseline.rollback(cfg)
      log[r.restored ? 'ok' : 'warn'](`baseline: ${r.restored ? tr('rollback.restored') : r.reason}`)
      if (!r.restored) worst = Math.max(worst, EXIT.ACTION)
    } else if (name === 'rules') {
      const r = rules.rollback(cfg)
      log[r.restored ? 'ok' : 'warn'](`rules: ${r.restored ? tr('rollback.restored') : r.reason}`)
      if (!r.restored) worst = Math.max(worst, EXIT.ACTION)
    } else if (name === 'agent') {
      const r = agent.rollback(cfg)
      log[r.restored ? 'ok' : 'warn'](`agent: ${r.restored ? tr('rollback.restored') : r.reason}`)
      if (!r.restored && r.reason !== 'no-backup, removed' && r.reason !== 'nothing') worst = Math.max(worst, EXIT.ACTION)
    } else if (name === 'hooks') {
      const out = hooks.rollback(cfg)
      log.ok(tr('rollback.hooksCount', { count: out.length }))
    } else if (name === 'ide') {
      const r = ide.rollback(cfg)
      log[r.restored ? 'ok' : 'warn'](`ide: ${r.restored ? tr('rollback.ideRestored') : r.reason}`)
      if (!r.restored) worst = Math.max(worst, EXIT.ACTION)
      else log.warn(tr('rollback.restartRequired', { layer: 'ide' }))
    } else if (name === 'cli') {
      const prof = await loadProfile(cfg)
      const r = cli.rollback(cfg, prof.ok ? prof.profile : null)
      const n = r.targets.filter((x) => x.restored).length
      log.ok(tr('rollback.cliSummary', { targets: r.targets.length, restored: n, env: r.env.length }))
      if (r.targets.some((x) => x.restored === false)) worst = Math.max(worst, EXIT.ACTION)
    } else if (name === 'update') {
      const r = update.unfreeze(cfg, { apply: true })
      log[r.ok ? 'ok' : 'warn'](`update: ${r.ok ? tr('rollback.updateRestored') : r.reason}`)
      if (!r.ok) worst = Math.max(worst, EXIT.ACTION)
    } else if (name === 'binary') {
      const prof = await loadProfile(cfg)
      const r = binary.rollback(cfg, prof.ok ? prof.profile : null)
      log[r.restored ? 'ok' : 'warn'](`binary: ${r.restored ? tr('rollback.binaryRestored') : r.reason}`)
      if (!r.restored) worst = Math.max(worst, EXIT.ACTION)
      else log.warn(tr('rollback.restartRequired', { layer: 'binary' }))
    } else { log.error(tr('rollback.unknownLayer', { layer: name })); worst = Math.max(worst, EXIT.FATAL) }
  }
  if (layers.includes('ide') || layers.includes('binary') || layers.includes('update')) {
    const s = signAppBundle(cfg)
    if (s.ok) log.ok(tr('rollback.signOk', { bundle: s.bundle }))
    else if (!s.skipped) log.error(tr('rollback.signFail', { err: s.err }))
  }
  return worst
}
