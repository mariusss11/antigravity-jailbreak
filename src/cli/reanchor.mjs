// reanchor: dead-anchor rebinding pipeline. Dry-run by default; --accept + --apply writes profile.
import { readFileSync } from 'node:fs'
import { EXIT } from '../util/args.mjs'
import { log } from '../util/log.mjs'
import { resolveLang, createTranslator } from '../util/i18n.mjs'
import { loadProfile, OWN_MARKER_DEFAULT } from '../host/profile.mjs'
import { planEdits } from '../host/anchors.mjs'
import { getOriginal, originalKeyFor } from '../state/backups.mjs'
import { candidateFor } from '../host/reanchor/candidate.mjs'
import { scoreCandidate, MIN_SCORE } from '../host/reanchor/score.mjs'
import { applyAccepted, saveProfile } from '../host/reanchor/accept.mjs'
import { scanNewJudges } from '../host/reanchor/scan.mjs'
import { skeletonOf } from '../host/reanchor/normalize.mjs'

export function run(cfg = {}, { flags = {}, opts = {} } = {}) {
  const tr = createTranslator(resolveLang({ flagLang: opts?.lang, cfg }))
  const prof = loadProfile(cfg, null, { autoAdapt: true, saveAdapted: false })
  if (!prof.ok) { log.error(tr('reanchor.profileUnavailable', { error: prof.error })); return EXIT.FATAL }
  const profile = prof.profile
  let buf = readFileSync(cfg.binaryPath)
  const marker = Buffer.from(profile?.binary?.marker || OWN_MARKER_DEFAULT, 'utf8')
  if (buf.includes(marker)) {
    const origKey = originalKeyFor(cfg, cfg.binaryPath)
    const orig = origKey ? getOriginal(cfg, origKey) : null
    if (orig?.buf) {
      buf = orig.buf
      log.info(tr('reanchor.usingOriginal'))
    }
  }

  // Advisory scan for judge paragraphs not covered by the profile.
  const covered = [
    ...(profile.sentencePatches || []), ...(profile.fixedPatches || []), ...(profile.linePatches || []),
  ].map((p) => skeletonOf(p.probe))
  const fresh = scanNewJudges(buf, covered)
  if (fresh.length) {
    log.warn(tr('reanchor.freshJudges', { count: fresh.length }))
    for (const f of fresh.slice(0, 8)) log.raw('   + ' + f.probe.slice(0, 90))
  }

  const gone = (profile.verify?.knownGone || []).map((g) => (typeof g === 'string' ? { probe: g, repl: '', kind: 'sentence' } : g))
  if (!gone.length) { log.ok(tr('reanchor.noneGone')); return EXIT.OK }

  const cands = []
  const coveredProbes = [
    ...(profile.sentencePatches || []), ...(profile.fixedPatches || []), ...(profile.linePatches || []),
  ].map((p) => p.probe)
  gone.forEach((entry, idx) => {
    const kind = entry.kind || 'sentence'
    const c = candidateFor(buf, { probe: entry.probe, repl: entry.repl }, { maxLine: profile.binary?.maxLine ?? 1400, covered: coveredProbes })
    if (!c.ok) { cands.push({ id: idx, kind, oldProbe: entry.probe, ok: false, why: c.why }); return }
    const s = scoreCandidate(c, { maxLine: profile.binary?.maxLine ?? 1400 })
    // Treat accepted candidate as covered so two entries do not grab the same line.
    coveredProbes.push(c.probe)
    cands.push({ id: idx, kind, ...c, ...s })
  })

  if (!flags.json) {
    log.raw(tr('reanchor.tableHeader'))
    for (const c of cands) {
      if (!c.ok) { log.raw(`${String(c.id).padEnd(3)} MANUAL  -      -                 -     ${c.why}  ← ${c.oldProbe.slice(0, 44)}`); continue }
      const room = Buffer.byteLength(c.probe, 'utf8') - Buffer.byteLength(c.repl, 'utf8')
      log.raw(`${String(c.id).padEnd(3)} ${c.band.padEnd(7)} ${String(c.score).padEnd(6)} ${String(c.family).padEnd(17)} ${String(room).padEnd(5)} ${c.probe.slice(0, 60)}`)
    }
  } else {
    console.log(JSON.stringify(cands.map(({ id, band, score, family, probe, repl, why }) => ({ id, band, score, family, probe, repl, why })), null, 2))
  }

  const acceptIds = opts.accept ? String(opts.accept).split(',').map(Number) : []
  const acceptAll = Boolean(flags['accept-all'] || opts['accept-all'])
  const allOk = cands.every((c) => c.ok)
  if (acceptAll && !allOk) { log.warn(tr('reanchor.acceptAllBlocked')); return EXIT.ACTION }

  const chosen = acceptAll ? cands.filter((c) => c.ok) : cands.filter((c) => acceptIds.includes(c.id))
  if (!chosen.length) {
    log.info(tr('reanchor.noAccept', {
      ok: cands.filter((c) => c.ok).length,
      total: cands.length,
      threshold: MIN_SCORE,
    }))
    return EXIT.OK
  }

  const lowScore = chosen.filter((c) => c.score < MIN_SCORE)
  if (lowScore.length) { log.error(tr('reanchor.lowScore', { ids: lowScore.map((c) => c.id).join(',') })); return EXIT.ACTION }

  const before = planEdits(buf, profile)
  const { profile: next, skipped } = applyAccepted(profile, chosen)
  const after = planEdits(buf, next)
  log.info(tr('reanchor.accepted', { accepted: chosen.length, skipped: skipped.length }))
  log.info(tr('reanchor.editsDelta', {
    before: before.edits.length,
    after: after.edits.length,
    bCov: before.accomplished,
    bTot: before.total,
    aCov: after.accomplished,
    aTot: after.total,
  }))
  if (after.edits.length < before.edits.length) { log.error(tr('reanchor.editsRegressed')); return EXIT.ACTION }
  if (!flags.apply) { log.warn(tr('reanchor.dryRun')); return EXIT.ACTION }

  saveProfile(prof.path, next)
  log.ok(tr('reanchor.saved', { path: prof.path }))
  log.info(tr('reanchor.nextStep'))
  return EXIT.OK
}
