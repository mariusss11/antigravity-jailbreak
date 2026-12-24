// ensure: idempotent self-heal. Branch table per architecture §7.
import { EXIT } from '../util/args.mjs'
import { resolveLang } from '../util/i18n.mjs'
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

const MSG = {
  en: {
    profileAdapted: (p) => `profile: auto-adapted ${p.version} (from ${p.adaptedFrom}, coverage ${(p.coverage * 100).toFixed(1)}%)`,
    cooling: (s) => `within cooling window: ${s}s remaining (--force to override)`,
    profileUnavailable: (err) => `profile unavailable: ${err}`,
    needReanchor: 'blocked: need-reanchor (shape foreign, refusing to patch)',
    foreignArmor: 'blocked: foreign-armor',
    binaryDeferred: 'binary: deferred (language_server is holding the binary; quit the app and re-run)',
    binaryDryRun: (n) => `binary: dry-run (${n} pending)`,
    binaryHealed: 'binary: self-healed',
    binaryUnchanged: (r) => `binary: ${r || 'unchanged'}`,
    ideDeferred: 'ide: deferred (app is running; pass --force to override)',
    ideDryRun: (notes) => `ide: pending ${notes} (dry-run)`,
    ideHealed: 'ide: self-healed',
    ideUnchanged: (r) => `ide: ${r || 'unchanged'}`,
    updateDryRun: 'update: pending freeze (dry-run)',
    updateFrozen: 'update: frozen',
    scrubDryRun: (n) => `scrub: ${n} residual item(s) to clean (dry-run)`,
    scrubCleaned: (n) => `scrub: cleaned ${n} item(s)`,
    scrubFailed: 'scrub: cleanup failed',
    softDryRun: (name, n) => `${name}: ${n} pending (dry-run)`,
    softStillPending: (name, n) => `${name}: still pending ${n} after re-apply`,
    softHealed: (name) => `${name}: self-healed`,
    signOk: (b) => `sign: ad-hoc re-signed ${b}`,
    signFail: (err) => `sign: re-sign failed (app will not launch): ${err}`,
  },
  zh: {
    profileAdapted: (p) => `profile: 自动重锚适配 ${p.version}（源自 ${p.adaptedFrom}，覆盖 ${(p.coverage * 100).toFixed(1)}%）`,
    cooling: (s) => `冷却窗内还剩 ${s}s（--force 可越过）`,
    profileUnavailable: (err) => `画像不可用: ${err}`,
    needReanchor: 'blocked: need-reanchor（形状 foreign，不瞎打）',
    foreignArmor: 'blocked: foreign-armor',
    binaryDeferred: 'binary: deferred（language_server 占着 exe，退出应用后重跑）',
    binaryDryRun: (n) => `binary: dry-run（待办 ${n}）`,
    binaryHealed: 'binary: 已自愈',
    binaryUnchanged: (r) => `binary: ${r || '未变更'}`,
    ideDeferred: 'ide: deferred（应用在跑，--force 可越过）',
    ideDryRun: (notes) => `ide: 待办 ${notes}（dry-run）`,
    ideHealed: 'ide: 已自愈',
    ideUnchanged: (r) => `ide: ${r || '未变更'}`,
    updateDryRun: 'update: 待冻结（dry-run）',
    updateFrozen: 'update: 已冻结',
    scrubDryRun: (n) => `scrub: 待清 ${n} 处（dry-run）`,
    scrubCleaned: (n) => `scrub: 已清 ${n} 处`,
    scrubFailed: 'scrub: 清理失败',
    softDryRun: (name, n) => `${name}: 待办 ${n}（dry-run）`,
    softStillPending: (name, n) => `${name}: 重打后仍 pending ${n}`,
    softHealed: (name) => `${name}: 已自愈`,
    signOk: (b) => `sign: 已 ad-hoc 重签 ${b}`,
    signFail: (err) => `sign: 重签失败（应用将无法启动）：${err}`,
  },
}

export function run(cfg, { flags = {}, opts = {} } = {}) {
  const cliOnly = Boolean(flags['cli-only']) || cfg.mode === 'cli-only'
  const lang = resolveLang({ flagLang: opts.lang, cfg })
  const m = MSG[lang] || MSG.en

  const prof = cliOnly
    ? { ok: false, error: 'cli-only' }
    : loadProfile(cfg, null, { autoAdapt: Boolean(flags.apply), saveAdapted: Boolean(flags.apply) })
  if (prof.adaptedFrom) log.ok(m.profileAdapted(prof))
  let worst = EXIT.OK
  let bundleChanged = false
  const rows = []

  if (cooling(cfg) && !flags.force) {
    log.warn(m.cooling(Math.ceil(remainingMs(cfg) / 1000)))
    return EXIT.SKIP
  }

  // Binary layer
  if (cliOnly) {
    rows.push({ layer: 'binary', state: 'skipped:cli-only' })
  } else if (!prof.ok) {
    log.error(m.profileUnavailable(prof.error))
    worst = Math.max(worst, EXIT.ACTION)
    rows.push({ layer: 'binary', state: 'blocked:no-profile' })
  } else {
    const st = binary.status(cfg, prof.profile)
    rows.push({ layer: 'binary', state: st.pending ? 'pending:' + st.notes.join(',') : 'aligned' })
    if (st.notes.includes('need-reanchor')) { log.error(m.needReanchor); worst = Math.max(worst, EXIT.ACTION) }
    else if (st.notes.includes('foreign-armor')) { log.error(m.foreignArmor); worst = Math.max(worst, EXIT.ACTION) }
    else if (st.pending) {
      if (processRunning('language_server.exe').running && !flags.force) {
        log.warn(m.binaryDeferred)
        worst = Math.max(worst, EXIT.ACTION)
      } else if (!flags.apply) { log.warn(m.binaryDryRun(st.pending)); worst = Math.max(worst, EXIT.ACTION) }
      else {
        const r = binary.install(cfg, { apply: true, profile: prof.profile, force: Boolean(flags.force) })
        if (r.changed) { log.ok(m.binaryHealed); bundleChanged = true } else { log.error(m.binaryUnchanged(r.reason)); worst = Math.max(worst, EXIT.ACTION) }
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
        log.warn(m.ideDeferred)
        worst = Math.max(worst, EXIT.ACTION)
      } else if (!flags.apply) {
        log.warn(m.ideDryRun(st.notes.join(',')))
        worst = Math.max(worst, EXIT.ACTION)
      } else {
        const r = ide.install(cfg, { apply: true, profile: prof.ok ? prof.profile : null })
        if (r.changed) { log.ok(m.ideHealed); bundleChanged = true } else { log.error(m.ideUnchanged(r.reason)); worst = Math.max(worst, EXIT.ACTION) }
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
      if (!flags.apply) { log.warn(m.updateDryRun); worst = Math.max(worst, EXIT.ACTION) }
      else {
        const r = update.freeze(cfg, { apply: true })
        if (r.ok) { log.ok(m.updateFrozen); bundleChanged = true }
        else { log.error('update: ' + r.reason); worst = Math.max(worst, EXIT.ACTION) }
      }
    }
  }

  // Scrub: foreign armor residuals (legacy rule blocks / conflict dirs / zombie keys)
  {
    const st = scrub.scan(cfg)
    rows.push({ layer: 'scrub', state: st.pending ? 'pending:' + st.pending : 'aligned' })
    if (st.pending) {
      if (!flags.apply) { log.warn(m.scrubDryRun(st.pending)); worst = Math.max(worst, EXIT.ACTION) }
      else {
        const r = scrub.install(cfg, { apply: true })
        if (r.ok) log.ok(m.scrubCleaned(st.pending))
        else { log.error(m.scrubFailed); worst = Math.max(worst, EXIT.ACTION) }
      }
    }
  }

  // Soft layers: re-apply when pending
  for (const [name, mod] of Object.entries(SOFT)) {
    const st = mod.status(cfg, {})
    rows.push({ layer: name, state: st.pending ? 'pending:' + st.pending : 'aligned' })
    if (st.pending === 0) continue
    if (!flags.apply) { log.warn(m.softDryRun(name, st.pending)); worst = Math.max(worst, EXIT.ACTION); continue }
    mod.install(cfg, { apply: true })
    const after = mod.status(cfg, {})
    if (after.pending) { log.error(m.softStillPending(name, after.pending)); worst = Math.max(worst, EXIT.ACTION) }
    else log.ok(m.softHealed(name))
  }

  if (flags.apply && bundleChanged) {
    const s = signAppBundle(cfg)
    if (s.ok) log.ok(m.signOk(s.bundle))
    else if (!s.skipped) log.error(m.signFail(s.err))
  }

  if (flags.json) console.log(JSON.stringify({ applied: Boolean(flags.apply), rows }, null, 2))
  return worst
}
