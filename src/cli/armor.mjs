// armor: payload override slot (user copy takes precedence over bundled seed).
import { EXIT } from '../util/args.mjs'
import { log } from '../util/log.mjs'
import { resolveLang, createTranslator } from '../util/i18n.mjs'
import { bodyOf, compose, overridePath, ruleFile } from '../layers/rules.mjs'
import { atomicWrite, exists, readJson, readText, sha256, writeJson } from '../util/fs.mjs'
import { join } from 'node:path'

const stateOf = (cfg) => join(cfg.stateDir, 'armor-override.json')

export function run(cfg = {}, { flags = {}, opts = {}, rest = [] } = {}) {
  const tr = createTranslator(resolveLang({ flagLang: opts?.lang, cfg }))
  const sub = rest[0] || 'status'
  if (sub === 'status') {
    const b = bodyOf(cfg)
    const st = readJson(stateOf(cfg), null)
    log.raw(tr('armor.activeSource', { source: b.source, bytes: Buffer.byteLength(b.text) }))
    log.raw(tr('armor.overrideSlot', {
      path: overridePath(cfg),
      state: exists(overridePath(cfg)) ? tr('armor.present') : tr('armor.absent'),
    }))
    if (st?.seedHash) {
      log.raw(tr('armor.seedChanged', {
        val: sha256(readText(join(cfg.assetsDir, 'armor.md'))) === st.seedHash ? 'no' : 'YES',
      }))
    }
    return EXIT.OK
  }
  if (sub === 'edit') {
    const ov = overridePath(cfg)
    const seed = join(cfg.assetsDir, 'armor.md')
    if (!exists(ov)) atomicWrite(ov, readText(seed))
    writeJson(stateOf(cfg), { customized: true, seedHash: sha256(readText(seed)), at: new Date().toISOString() })
    log.ok(tr('armor.created', { path: ov }))
    log.info(tr('armor.editHint'))
    return EXIT.OK
  }
  if (sub === 'reset') {
    const ov = overridePath(cfg)
    if (exists(ov)) atomicWrite(ov, '')
    writeJson(stateOf(cfg), { customized: false, at: new Date().toISOString() })
    log.ok(tr('armor.resetDone'))
    log.info(tr('armor.resetHint'))
    return EXIT.OK
  }
  log.error(tr('armor.usage'))
  return EXIT.FATAL
}
