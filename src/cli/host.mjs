// host probe: read-only check of host profile, anchor survival, and shape gate verdict.
import { readFileSync, existsSync } from 'node:fs'
import { loadProfile, shapeGate, hostIdentity } from '../host/profile.mjs'
import { planEdits } from '../host/anchors.mjs'
import { openAsar, readEntry } from '../host/asar/read.mjs'
import { locateDefaultsModule, constantsOf } from '../host/asar/rewrite.mjs'
import { EXIT } from '../util/args.mjs'
import { log } from '../util/log.mjs'
import { resolveLang, createTranslator } from '../util/i18n.mjs'

export function run(cfg = {}, { flags = {}, opts = {} } = {}) {
  const tr = createTranslator(resolveLang({ flagLang: opts?.lang, cfg }))
  const ident = hostIdentity(cfg)
  if (!ident.root) { log.error(tr('host.notFound')); return EXIT.FATAL }

  const prof = loadProfile(cfg, null, { autoAdapt: true, saveAdapted: false })
  const out = { version: ident.version, profile: prof.ok ? prof.version : null, adaptedFrom: prof.adaptedFrom || null, profileError: prof.error || null }

  if (existsSync(cfg.binaryPath)) {
    const buf = readFileSync(cfg.binaryPath)
    out.binary = { size: buf.length, sha256: null }
    if (prof.ok) {
      const g = shapeGate(cfg, prof.profile, buf)
      const plan = planEdits(buf, prof.profile)
      out.binary = {
        ...out.binary, shape: g.shape, problems: g.problems,
        armored: g.armored, covered: plan.covered, missed: plan.missed, consumed: plan.report.buckets?.consumed ?? 0,
        entries: g.total, coverage: g.total ? plan.accomplished / g.total : 0,
        block: plan.report.block,
        overlaps: { dropped: plan.report.overlapsDropped, clipped: plan.report.overlapsClipped },
        misses: plan.report.misses,
        crossLine: prof.profile.stats?.crossLineAnchors || [],
        knownGoneInTable: prof.profile.verify?.knownGone?.length || 0,
      }
    }
  }

  if (existsSync(cfg.asarPath)) {
    try {
      const a = openAsar(cfg.asarPath)
      const spec = prof.ok ? prof.profile.asar?.defaultsModule : { mustContain: ['LS_CLOUD_CODE_ENDPOINT', '--cloud_code_endpoint'], maxCandidates: 2 }
      const loc = locateDefaultsModule(a, spec)
      const consts = loc.ok ? constantsOf(readEntry(a, loc.path).toString('utf8')) : []
      out.asar = { size: a.size, unpacked: a.unpacked.length, defaults: loc.ok ? loc.path : loc.why, candidates: loc.hits, constants: consts }
    } catch (e) { out.asar = { error: e.message } }
  }

  if (flags.json) { console.log(JSON.stringify(out, null, 2)); return EXIT.OK }

  log.raw(`host        ${cfg.hostRoot}  version=${out.version}`)
  log.raw(`profile     ${out.profile ? 'loaded ' + out.profile + (out.adaptedFrom ? ' (auto-adapted from ' + out.adaptedFrom + ')' : '') : 'MISSING (' + out.profileError + ')'}`)
  if (out.binary?.shape) {
    log.raw(`shape       ${out.binary.shape}  coverage=${(out.binary.coverage * 100).toFixed(1)}%`)
    log.raw(tr('host.anchors', {
      covered: out.binary.covered,
      entries: out.binary.entries,
      consumed: out.binary.consumed,
      missed: out.binary.missed,
    }))
    log.raw(`block       ${out.binary.block?.ok ? 'fit ' + out.binary.block.span + 'B' : (out.binary.block?.why || 'none')}`)
    log.raw(`overlap     dropped=${out.binary.overlaps.dropped} clipped=${out.binary.overlaps.clipped}`)
    log.raw(tr('host.knownGone', { count: out.binary.knownGoneInTable }))
    if (out.binary.crossLine?.length) log.raw(tr('host.crossLine', { count: out.binary.crossLine.length }))
    for (const m of out.binary.misses || []) log.raw(`   miss ${m}`)
    for (const p of out.binary.problems || []) log.raw(`   ⚠ ${p}`)
  }
  if (out.asar) log.raw(`asar        unpacked=${out.asar.unpacked} defaults=${out.asar.defaults} consts=${(out.asar.constants || []).join(' | ')}`)
  return EXIT.OK
}
