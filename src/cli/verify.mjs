import { readFileSync, existsSync } from 'node:fs'
import { loadProfile } from '../host/profile.mjs'
import { verifyBinary } from '../host/verify.mjs'
import { planEdits } from '../host/anchors.mjs'
import { EXIT } from '../util/args.mjs'
import { resolveLang, createTranslator } from '../util/i18n.mjs'
import { log } from '../util/log.mjs'

const HOOK_DEAD_WHY_KEYS = new Set(['timeout', 'silent', 'bad-json'])

export async function run(cfg, { flags = {}, opts = {} } = {}) {
  const layer = opts.layer || null
  const liteOnly = Boolean(flags.lite || flags.native)
  const cliOnly = Boolean(flags['cli-only']) || cfg.mode === 'cli-only'
  const skipDesktop = cliOnly && layer !== 'binary' && layer !== 'ide'
  const tr = createTranslator(resolveLang({ flagLang: opts.lang, cfg }))

  const prof = loadProfile(cfg)
  if (!prof.ok && !liteOnly && !skipDesktop && layer !== 'hooks' && layer !== 'agent' && layer !== 'rules' && layer !== 'baseline') {
    log.error(tr('verify.profileUnavailable', { err: prof.error }))
    return EXIT.FATAL
  }
  const out = { version: prof.ok ? prof.version : null, layers: {} }

  if (!liteOnly && !skipDesktop && (!layer || layer === 'binary')) {
    const planned = cfg.binaryPath && existsSync(cfg.binaryPath)
      ? planEdits(readFileSync(cfg.binaryPath), prof.profile)
      : { edits: [], total: 0 }
    out.layers.binary = verifyBinary(cfg, prof.profile, { planned })
  }

  if (!liteOnly && !skipDesktop && (!layer || layer === 'ide')) {
    const ide = await import('../layers/ide.mjs')
    const st = ide.status(cfg, prof.ok ? prof.profile : null)
    const wantBadge = cfg.badge?.enabled !== false
    const clean = st.pending === 0 && Boolean(st.local) && st.unpacked > 0 && st.hasOrig && (!wantBadge || st.badged)
    out.layers.ide = { clean, ...st }
  }
  if (liteOnly || (skipDesktop && !layer) || layer === 'baseline') {
    const baseline = await import('../layers/baseline.mjs')
    const st = baseline.status(cfg)
    out.layers.baseline = { clean: st.pending === 0, ...st }
  }
  if (liteOnly || (skipDesktop && !layer) || layer === 'rules') {
    const rules = await import('../layers/rules.mjs')
    const st = rules.status(cfg)
    out.layers.rules = { clean: st.pending === 0, ...st }
  }
  if (flags.native || layer === 'agent') {
    const agent = await import('../layers/agent.mjs')
    const st = agent.status(cfg)
    out.layers.agent = { clean: st.pending === 0, ...st }
  }
  // Hooks: fail-open since 2.39, so execute them for real to verify liveness.
  if (!layer || layer === 'hooks') {
    const { hookLiveness, scriptDrift } = await import('../layers/hooks.mjs')
    const run = hookLiveness(cfg)
    const drift = scriptDrift(cfg).filter((d) => d.drift || d.missingDeploy).map((d) => d.file)
    const dead = run.filter((r) => !r.ok)
    out.layers.hooks = {
      clean: dead.length === 0 && drift.length === 0,
      ran: run.filter((r) => r.ok).length, total: run.length, drift, dead,
    }
  }
  // agy CLI: binary patch + divert environment variables.
  if (!liteOnly && (!layer || layer === 'cli')) {
    const cli = await import('../layers/cli.mjs')
    const r = cli.verify(cfg, prof.ok ? prof.profile : null)
    out.layers.cli = r
  }
  const okDone = Object.values(out.layers).every((l) => l.clean)
  if (flags.json) { console.log(JSON.stringify(out, null, 2)); return okDone ? EXIT.OK : EXIT.ACTION }

  for (const [name, r] of Object.entries(out.layers)) {
    const state = r.clean ? 'clean' : 'DIRTY'
    if (name === 'hooks') {
      console.log(tr('verify.hooksLine', { state, ran: r.ran, total: r.total, drift: r.drift.length }))
      for (const d of r.dead) {
        const whyKey = HOOK_DEAD_WHY_KEYS.has(d.why) ? `verify.hookDeadWhy.${d.why}` : 'verify.hookDeadWhy.fallback'
        const reason = tr(whyKey)
        console.log('   - ' + tr('verify.hookDeadPrefix') + reason + ': ' + d.file + (d.note ? ' — ' + d.note : ''))
      }
      for (const d of r.drift) console.log('   - ' + tr('verify.hookDrift', { file: d }))
      continue
    }
    if (name === 'ide') {
      console.log(tr('verify.ideLine', { state, local: r.local, badge: r.badged, unpacked: r.unpacked, orig: r.hasOrig }))
      for (const n of r.notes || []) console.log('   - ' + n)
      continue
    }
    if (name === 'cli') {
      const arm = (r.rows || []).filter((x) => x.clean && x.armored).length
      console.log(tr('verify.cliLine', { state, targets: r.targets, arm, env: r.env?.pending ? 'pending' : 'ok' }))
      if (r.reasons?.length) console.log('   - ' + r.reasons.slice(0, 4).join(' / '))
      for (const n of r.env?.notes || []) console.log('   - ' + n)
      continue
    }
    if (name === 'baseline' || name === 'rules' || name === 'agent') {
      console.log(`${name}: ${state}  ${(r.notes || []).join(', ')}`)
      continue
    }
    console.log(`${name}: ${state}  armored=${r.armored}  mustVanish=${r.mustVanish?.present}/${r.mustVanish?.total}  knownGone=${r.knownGone?.reappeared}/${r.knownGone?.total}`)
    for (const why of r.reasons || []) console.log('   - ' + why)
  }
  return okDone ? EXIT.OK : EXIT.ACTION
}
