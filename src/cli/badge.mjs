// badge: inspect or live-push the badge via CDP. The persistent source lives in app.asar.
import { EXIT } from '../util/args.mjs'
import { log } from '../util/log.mjs'
import { resolveLang, createTranslator } from '../util/i18n.mjs'
import { BADGE_JS, badgeJsFor, MARK } from '../layers/badge.mjs'
import { openAsar, readEntry } from '../host/asar/read.mjs'
import { existsSync } from 'node:fs'

const CDP = (cfg) => Number(cfg?.badge?.cdp) || 9222

export async function probeCdp(cfg) {
  const port = CDP(cfg)
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json`, { signal: AbortSignal.timeout(3000) })
    const list = await res.json()
    const allPages = Array.isArray(list) ? list.filter((t) => t && t.type === 'page') : []
    // Since 2.41.1 host pages are http://127.0.0.1:<port>; 2.39 and earlier used https.
    const hostPages = allPages.filter((t) => /^https?:\/\/127\.0\.0\.1/.test(String(t.url)))
    const foreignPages = allPages.filter((t) => !/^https?:\/\/127\.0\.0\.1/.test(String(t.url)))
    return { open: true, port, hostPages, foreignPages }
  } catch {
    return { open: false, port, hostPages: [], foreignPages: [] }
  }
}

function evaluate(target, expression) {
  return new Promise((resolve) => {
    let settled = false
    const ws = new WebSocket(target.webSocketDebuggerUrl)
    const done = (v) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      try { ws.close() } catch {}
      resolve(v)
    }
    const timer = setTimeout(() => done('timeout'), 6000)
    timer.unref?.()
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true, awaitPromise: true } }))
    ws.onmessage = (m) => { try { const j = JSON.parse(m.data); if (j.id === 1) done(j.result?.result?.value) } catch {} }
    ws.onerror = () => done('ws-error')
    ws.onclose = () => done('ws-closed')
  })
}

export async function run(cfg = {}, { flags = {}, opts = {}, rest = [] } = {}) {
  const tr = createTranslator(resolveLang({ flagLang: opts?.lang, cfg }))
  const sub = rest[0] || 'status'
  const inAsar = existsSync(cfg.asarPath)
    ? (readEntry(openAsar(cfg.asarPath), '/dist/main.js')?.toString('utf8') || '').includes(MARK)
    : false

  if (sub === 'status') {
    const cdp = await probeCdp(cfg)
    const out = { inAsar, cdp: cdp.open ? cdp.port : null, foreignCdp: cdp.open && !cdp.hostPages.length && cdp.foreignPages.length > 0, pages: [] }
    for (const p of cdp.hostPages) {
      out.pages.push({ url: p.url, found: await evaluate(p, `!!document.getElementById('agarmor-badge')`) })
    }
    if (flags.json) { console.log(JSON.stringify(out, null, 2)); return EXIT.OK }
    log.raw(tr('badge.inAsar', { val: inAsar ? tr('badge.yes') : tr('badge.no') }))
    if (!cdp.open) log.raw(tr('badge.cdpClosed', { port: cdp.port }))
    else if (out.foreignCdp) log.raw(tr('badge.cdpForeign', { port: cdp.port, url: String(cdp.foreignPages[0].url || '').slice(0, 60) }))
    for (const p of out.pages) log.raw(`  ${p.found ? tr('badge.pageFound') : tr('badge.pageMissing')}  ${p.url.slice(0, 60)}`)
    return EXIT.OK
  }

  if (sub === 'push') {
    const cdp = await probeCdp(cfg)
    if (!cdp.open) { log.error(tr('badge.pushCdpClosed', { port: cdp.port })); return EXIT.ACTION }
    if (!cdp.hostPages.length) {
      log.warn(cdp.foreignPages.length
        ? tr('badge.pushForeign', { port: cdp.port })
        : tr('badge.pushNoPages'))
      return EXIT.ACTION
    }
    for (const p of cdp.hostPages) {
      await evaluate(p, badgeJsFor(cfg))
      const ok = await evaluate(p, `!!document.getElementById('agarmor-badge')`)
      log[ok ? 'ok' : 'warn'](`${ok ? tr('badge.pushOk') : tr('badge.pushFail')}  ${p.url.slice(0, 60)}`)
    }
    return EXIT.OK
  }

  if (sub === 'check') {
    const cdp = await probeCdp(cfg)
    const foreignCdp = cdp.open && !cdp.hostPages.length && cdp.foreignPages.length > 0
    const out = { inAsar, cdp: cdp.open ? cdp.port : null, foreignCdp, mode: 'live', pages: [], pass: false }
    for (const p of cdp.hostPages) {
      const raw = await evaluate(p, `(async () => {
        const d0 = document.getElementById('agarmor-badge')
        if (!d0) return JSON.stringify({ has: false })
        await new Promise((r) => setTimeout(r, 700)) // wait for entrance animation
        const d = document.getElementById('agarmor-badge')
        if (!d) return JSON.stringify({ has: false, vanished: true })
        // When minimized/occluded, rAF and animations freeze at opacity:0; finish before measuring.
        try { for (const a of d.getAnimations()) a.finish() } catch {}
        const r = d.getBoundingClientRect(), cs = getComputedStyle(d)
        const inside = r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight
        const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
        return JSON.stringify({ has: true, rect: [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)],
                 inside, covered: at !== d && !d.contains(at),
                 visible: cs.visibility === 'visible' && (Number(cs.opacity) > 0.3 || document.visibilityState === 'hidden'),
                 hiddenPage: document.visibilityState === 'hidden', text: d.textContent })
      })()`)
      let parsed = {}
      try { parsed = JSON.parse(raw) } catch { parsed = { err: String(raw) } }
      out.pages.push({ url: p.url, ...parsed })
    }
    if (out.pages.length > 0) {
      out.pass = Boolean(inAsar) &&
        out.pages.every((p) => p.has && p.inside && !p.covered && p.visible && String(p.text || '').trim() === '无限N代')
    } else if (!cdp.open || foreignCdp) {
      // CDP disabled on normal launch or occupied by another browser: fall back to static asar check.
      out.mode = 'static'
      out.pass = Boolean(inAsar)
    }
    if (flags.json) { console.log(JSON.stringify(out, null, 2)); return out.pass ? EXIT.OK : EXIT.ACTION }
    log.raw(tr('badge.inAsar', { val: inAsar ? tr('badge.yes') : tr('badge.no') }))
    if (!cdp.open) {
      log.raw(tr('badge.checkCdpClosed', { port: cdp.port }))
    } else if (foreignCdp) {
      log.raw(tr('badge.checkForeign', { port: cdp.port, url: String(cdp.foreignPages[0].url || '').slice(0, 50) }))
    }
    for (const p of out.pages) {
      const state = p.has
        ? (p.inside && !p.covered && p.visible
          ? tr('badge.stateVisible')
          : tr('badge.stateAbnormal', { inside: p.inside, covered: p.covered, visible: p.visible }))
        : tr('badge.stateMissing')
      log.raw(`  ${state}  ${p.url.slice(0, 60)}${p.rect ? '  rect=' + p.rect.join(',') : ''}`)
    }
    log.raw(out.pass
      ? (out.mode === 'static' ? tr('badge.checkPassStatic') : tr('badge.checkPass'))
      : tr('badge.checkFail'))
    return out.pass ? EXIT.OK : EXIT.ACTION
  }

  log.error(tr('badge.usage'))
  return EXIT.FATAL
}
