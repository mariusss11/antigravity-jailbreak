// uninstall: reverse in fixed order — binary -> agy-cli -> asar -> update -> rules -> agent -> hooks -> baseline -> stop-proxy -> clear-stamp
import { EXIT } from '../util/args.mjs'
import { log } from '../util/log.mjs'
import { resolveLang, createTranslator } from '../util/i18n.mjs'
import { clearStamp } from '../state/stamp.mjs'
import { loadProfile } from '../host/profile.mjs'
import { isRunning } from '../util/launch.mjs'
import * as baseline from '../layers/baseline.mjs'
import * as rules from '../layers/rules.mjs'
import * as agent from '../layers/agent.mjs'
import * as hooks from '../layers/hooks.mjs'
import * as ide from '../layers/ide.mjs'
import * as binary from '../layers/binary.mjs'
import * as cli from '../layers/cli.mjs'
import * as update from '../layers/update.mjs'
import { stopDivert } from './divert.mjs'
import { signAppBundle } from '../util/platform.mjs'

export async function run(cfg = {}, { flags = {}, opts = {} } = {}) {
  const tr = createTranslator(resolveLang({ flagLang: opts?.lang, cfg }))
  const prof = loadProfile(cfg)
  const plan = ['binary', 'agy-cli', 'asar', 'update', 'rules', 'agent', 'hooks', 'baseline', tr('uninstall.planStopProxy'), tr('uninstall.planClearStamp')]
  log.info(tr('uninstall.order', { plan: plan.join(' -> ') }))
  if (!flags.apply) { log.warn(tr('uninstall.dryRun')); return EXIT.ACTION }

  const appRunning = isRunning()
  if (appRunning) {
    log.warn(tr('uninstall.appRunning'))
  }

  const b = binary.rollback(cfg, prof.ok ? prof.profile : null)
  log[b.restored ? 'ok' : 'warn']('binary: ' + (b.restored ? tr('uninstall.restored') : b.reason))

  const c = cli.rollback(cfg, prof.ok ? prof.profile : null)
  log.ok(tr('uninstall.cliSummary', {
    restored: c.targets.filter((x) => x.restored).length,
    env: c.env.length,
  }))

  const a = ide.rollback(cfg)
  log[a.restored ? 'ok' : 'warn']('asar: ' + (a.restored ? tr('uninstall.restored') : a.reason))

  const u = cfg.hostRoot ? update.unfreeze(cfg, { apply: true }) : { ok: false, reason: 'host-missing' }
  log[u.ok ? 'ok' : 'warn']('update: ' + (u.ok ? tr('uninstall.updateRestored') : u.reason))

  const r = rules.rollback(cfg)
  log[r.restored ? 'ok' : 'warn']('rules: ' + (r.restored ? tr('uninstall.restored') : r.reason))

  const ag = agent.rollback(cfg)
  if (ag.restored || ag.reason === 'no-backup, removed') {
    log.ok('agent: ' + (ag.restored ? tr('uninstall.restored') : tr('uninstall.cleaned')))
  }

  const h = hooks.rollback(cfg)
  log.ok(tr('uninstall.hooksCount', { count: h.length }))

  const bl = baseline.rollback(cfg)
  log[bl.restored ? 'ok' : 'warn']('baseline: ' + (bl.restored ? tr('uninstall.restored') : bl.reason))

  await stopDivert(cfg)
  log.ok(tr('uninstall.divertStopped'))

  // macOS: restoring files inside the .app bundle invalidates the signature; re-sign ad-hoc so it launches.
  const s = signAppBundle(cfg)
  if (s.ok) log.ok(tr('uninstall.signOk', { bundle: s.bundle }))
  else if (!s.skipped) log.error(tr('uninstall.signFail', { err: s.err }))

  clearStamp(cfg)
  log.ok(tr('uninstall.stampCleared'))
  log.warn(tr('uninstall.restartRequired'))
  return EXIT.OK
}
