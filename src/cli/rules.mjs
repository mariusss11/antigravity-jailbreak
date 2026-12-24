import { EXIT } from '../util/args.mjs'
import { log } from '../util/log.mjs'
import { resolveLang, createTranslator } from '../util/i18n.mjs'
import { audit, ruleFile, MARKER } from '../layers/rules.mjs'
import { atomicWrite, exists, readText } from '../util/fs.mjs'

export function run(cfg = {}, { flags = {}, opts = {}, rest = [] } = {}) {
  const tr = createTranslator(resolveLang({ flagLang: opts?.lang, cfg }))
  const sub = rest[0] || 'audit'
  if (sub === 'audit') {
    const a = audit(cfg)
    if (flags.json) { console.log(JSON.stringify(a, null, 2)); return EXIT.OK }
    log.raw(JSON.stringify(a, null, 2))
    return EXIT.OK
  }
  if (sub === 'disarm') {
    const p = ruleFile(cfg)
    if (!exists(p)) { log.warn(tr('rules.missing')); return EXIT.ACTION }
    const t = readText(p)
    if (!t.startsWith(MARKER)) { log.warn(tr('rules.noMarker')); return EXIT.OK }
    log.info(tr('rules.disarmInfo', { path: p }))
    if (!flags.apply) { log.warn(tr('rules.dryRun')); return EXIT.ACTION }
    atomicWrite(p, '')
    log.ok(tr('rules.disarmed'))
    return EXIT.OK
  }
  log.error(tr('rules.usage'))
  return EXIT.FATAL
}
