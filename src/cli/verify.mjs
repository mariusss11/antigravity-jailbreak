import { readFileSync, existsSync } from 'node:fs'
import { loadProfile } from '../host/profile.mjs'
import { verifyBinary } from '../host/verify.mjs'
import { planEdits } from '../host/anchors.mjs'
import { EXIT } from '../util/args.mjs'
import { resolveLang } from '../util/i18n.mjs'
import { log } from '../util/log.mjs'

const MSG = {
  en: {
    profileUnavailable: (err) => `profile unavailable: ${err}`,
    hooksLine: (state, ran, total, drift) => `hooks: ${state}  runnable=${ran}/${total}  drift=${drift}`,
    hookDeadPrefix: 'hook ',
    hookDeadWhy: {
      timeout: 'timed out (silently bypassed since 2.39)',
      silent: 'produced no output (treated as deny on older versions)',
      'bad-json': 'emitted invalid JSON (dropped by protojson)',
      fallback: 'failed to run',
    },
    hookDrift: (file) => `deployed copy differs from source: ${file}`,
    ideLine: (state, r) => `ide: ${state}  local=${r.local}  badge=${r.badged}  unpacked=${r.unpacked}  orig=${r.hasOrig}`,
    cliLine: (state, targets, arm, env) => `cli(agy): ${state}  targets=${targets}  armored=${arm}  env=${env}`,
  },
  zh: {
    profileUnavailable: (err) => `画像不可用: ${err}`,
    hooksLine: (state, ran, total, drift) => `hooks: ${state}  可执行=${ran}/${total}  漂移=${drift}`,
    hookDeadPrefix: '钩子',
    hookDeadWhy: {
      timeout: '超时（2.39 起静默放行）',
      silent: '静默无输出（旧版按 deny 处理）',
      'bad-json': '输出非法 JSON（protojson 会整条丢弃）',
      fallback: '跑不起来',
    },
    hookDrift: (file) => `部署副本与源码不一致: ${file}`,
    ideLine: (state, r) => `ide: ${state}  local=${r.local}  badge=${r.badged}  unpacked=${r.unpacked}  原件=${r.hasOrig}`,
    cliLine: (state, targets, arm, env) => `cli(agy): ${state}  目标=${targets}  已装甲=${arm}  env=${env}`,
  },
}

export async function run(cfg, { flags = {}, opts = {} } = {}) {
  const layer = opts.layer || null
  const liteOnly = Boolean(flags.lite || flags.native)
  const cliOnly = Boolean(flags['cli-only']) || cfg.mode === 'cli-only'
  const skipDesktop = cliOnly && layer !== 'binary' && layer !== 'ide'
  const lang = resolveLang({ flagLang: opts.lang, cfg })
  const m = MSG[lang] || MSG.en

  const prof = loadProfile(cfg)
  if (!prof.ok && !liteOnly && !skipDesktop && layer !== 'hooks' && layer !== 'agent' && layer !== 'rules' && layer !== 'baseline') {
    log.error(m.profileUnavailable(prof.error))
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
      console.log(m.hooksLine(state, r.ran, r.total, r.drift.length))
      for (const d of r.dead) {
        const reason = m.hookDeadWhy[d.why] || m.hookDeadWhy.fallback
        console.log('   - ' + m.hookDeadPrefix + reason + ': ' + d.file + (d.note ? ' — ' + d.note : ''))
      }
      for (const d of r.drift) console.log('   - ' + m.hookDrift(d))
      continue
    }
    if (name === 'ide') {
      console.log(m.ideLine(state, r))
      for (const n of r.notes || []) console.log('   - ' + n)
      continue
    }
    if (name === 'cli') {
      const arm = (r.rows || []).filter((x) => x.clean && x.armored).length
      console.log(m.cliLine(state, r.targets, arm, r.env?.pending ? 'pending' : 'ok'))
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
