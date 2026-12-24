import { collectStatus, statusLines } from '../report/status.mjs'
import { EXIT } from '../util/args.mjs'
import { resolveLang } from '../util/i18n.mjs'

export function run(cfg, { flags = {}, opts = {} } = {}) {
  const cliOnly = Boolean(flags['cli-only']) || cfg.mode === 'cli-only'
  const lang = resolveLang({ flagLang: opts.lang, cfg })
  const s = collectStatus(cfg, { cliOnly })
  if (flags.json) { console.log(JSON.stringify(s, null, 2)); return s.reds.length ? EXIT.ACTION : EXIT.OK }
  for (const line of statusLines(s, { lang })) console.log(line)
  return s.reds.length ? EXIT.ACTION : EXIT.OK
}
