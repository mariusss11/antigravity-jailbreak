// hud: inspect live divert proxy telemetry, reset the circuit-breaker shield, or start the standalone HUD server.
import { EXIT } from '../util/args.mjs'
import { log } from '../util/log.mjs'
import { resolveLang, createTranslator } from '../util/i18n.mjs'
import { createHudServer } from '../hud/server.mjs'

export async function run(cfg = {}, { flags = {}, opts = {}, rest = [] } = {}) {
  const tr = createTranslator(resolveLang({ flagLang: opts?.lang, cfg }))
  const sub = rest[0] || 'status'
  const divertPort = Number(opts.port || cfg.divert?.port || 50100)
  const base = `http://127.0.0.1:${divertPort}`

  if (sub === 'status') {
    try {
      const r = await fetch(`${base}/__agarmor_stats`, { signal: AbortSignal.timeout(3000) })
      const data = await r.json()
      if (flags.json) { console.log(JSON.stringify(data, null, 2)); return EXIT.OK }
      log.raw(`shield    ${data.state}${data.coolingRemainingMs ? ` (${Math.ceil(data.coolingRemainingMs / 1000)}s)` : ''}  severe=${data.windowSevereCount}/${data.windowThreshold}`)
      log.raw(`requests  total=${data.counters?.total ?? 0}  retry=${data.retryMultiplier ?? 1}x  avg=${data.avgLatencyMs ?? 0}ms  blocked=${data.counters?.blocked ?? 0}  refusal=${data.counters?.refusal ?? 0}`)
      log.raw(`egress    ${data.egress || '-'}`)
      log.raw(`dashboard ${base}/__agarmor_hud`)
      return EXIT.OK
    } catch (e) {
      if (flags.json) { console.log(JSON.stringify({ ok: false, error: e.message }, null, 2)); return EXIT.ACTION }
      log.warn(tr('hud.unavailable', { message: e.message }))
      return EXIT.ACTION
    }
  }

  if (sub === 'reset') {
    try {
      const r = await fetch(`${base}/__agarmor_shield_reset`, { method: 'POST', signal: AbortSignal.timeout(3000) })
      const data = await r.json()
      if (flags.json) console.log(JSON.stringify(data, null, 2))
      else log.ok(tr('hud.resetOk'))
      return EXIT.OK
    } catch (e) {
      log.error(tr('hud.resetFail', { message: e.message }))
      return EXIT.ACTION
    }
  }

  if (sub === 'start') {
    const hudPort = Number(opts.port || cfg.hud?.port || 50101)
    const h = createHudServer({ divertPort: Number(cfg.divert?.port || 50100) })
    await new Promise((resolve, reject) => {
      h.server.once('error', reject)
      h.server.listen(hudPort, '127.0.0.1', resolve)
    })
    log.ok(tr('hud.started', { port: hudPort, divertPort: cfg.divert?.port || 50100 }))
    return new Promise(() => {})
  }

  log.error(tr('hud.usage'))
  return EXIT.FATAL
}
