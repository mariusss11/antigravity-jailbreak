// update: freeze or unfreeze the host auto-updater.
import { EXIT } from '../util/args.mjs'
import { log } from '../util/log.mjs'
import { resolveLang, createTranslator } from '../util/i18n.mjs'
import { status, freeze, unfreeze } from '../layers/update.mjs'

export function run(cfg = {}, { flags = {}, opts = {}, rest = [] } = {}) {
  const tr = createTranslator(resolveLang({ flagLang: opts?.lang, cfg }))
  const sub = rest[0] || 'status'

  if (sub === 'status') {
    const st = status(cfg)
    if (flags.json) { console.log(JSON.stringify(st, null, 2)); return st.pending ? EXIT.ACTION : EXIT.OK }
    const state = st.frozen === null ? tr('update.stateUnknown') : st.frozen ? tr('update.stateFrozen') : tr('update.stateUnfrozen')
    const pristine = st.hasPristine ? tr('update.yes') : tr('update.no')
    log.raw(tr('update.statusLine', { state, pristine }))
    for (const n of st.notes) log.raw('  - ' + n)
    return st.pending ? EXIT.ACTION : EXIT.OK
  }

  if (sub === 'freeze') {
    const r = freeze(cfg, { apply: flags.apply, withHosts: Boolean(flags['with-hosts']), withAcl: Boolean(flags['with-acl']) })
    if (!r.ok) { log.error(tr('update.freezeFail', { reason: r.reason })); return EXIT.ACTION }
    if (!flags.apply) { log.warn(tr('update.dryRun')); return EXIT.ACTION }
    log.ok(tr('update.frozen'))
    return EXIT.OK
  }

  if (sub === 'unfreeze') {
    const r = unfreeze(cfg, { apply: flags.apply })
    if (!r.ok) { log.error(tr('update.unfreezeFail', { reason: r.reason })); return EXIT.ACTION }
    if (!flags.apply) { log.warn(tr('update.dryRun')); return EXIT.ACTION }
    log.ok(tr('update.unfrozen'))
    return EXIT.OK
  }

  log.error(tr('update.usage'))
  return EXIT.FATAL
}
