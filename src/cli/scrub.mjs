// scrub: remove foreign armor residue (legacy rule blocks / conflicting plugin dirs / zombie keys) and take over global rules.
import { EXIT } from '../util/args.mjs'
import { log } from '../util/log.mjs'
import { resolveLang, createTranslator } from '../util/i18n.mjs'
import { scan, install, takeoverGeminiMd } from '../layers/scrub.mjs'

export function run(cfg = {}, { flags = {}, opts = {}, rest = [] } = {}) {
  const tr = createTranslator(resolveLang({ flagLang: opts?.lang, cfg }))
  const sub = rest[0] || 'scan'

  if (sub === 'scan') {
    const st = scan(cfg)
    if (flags.json) { console.log(JSON.stringify(st, null, 2)); return st.pending ? EXIT.ACTION : EXIT.OK }
    for (const b of st.ruleBlocks) log.raw(tr('scrub.ruleBlock', { tag: b.tag, file: b.file }))
    for (const d of st.conflictDirs) log.raw(tr('scrub.conflictDir', { dir: d }))
    for (const k of st.zombieKeys) log.raw(tr('scrub.zombieKey', { key: k }))
    log.raw(st.pending ? tr('scrub.pending', { count: st.pending }) : tr('scrub.clean'))
    return st.pending ? EXIT.ACTION : EXIT.OK
  }

  if (sub === 'apply') {
    const r = install(cfg, { apply: true })
    const t = takeoverGeminiMd(cfg, { apply: true })
    if (!r.ok || !t.ok) return EXIT.ACTION
    log.ok(r.changed ? tr('scrub.done') : tr('scrub.noResidue'))
    return EXIT.OK
  }

  log.error(tr('scrub.usage'))
  return EXIT.FATAL
}
