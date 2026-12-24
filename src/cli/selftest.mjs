// selftest: verifies repo internals in a temp directory without touching any host install.
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAsar } from '../host/asar/read.mjs'
import { packAsar } from '../host/asar/pack.mjs'
import { verifyPacked } from '../host/asar/verify.mjs'
import { rewriteEndpoints, locateDefaultsModule } from '../host/asar/rewrite.mjs'
import { buildOwnHooks, mergeHooks, hasBom } from '../layers/hooks.mjs'
import { acquire, release } from '../state/lock.mjs'
import { readStamp, writeStamp } from '../state/stamp.mjs'
import { arm, cooling, disarm } from '../state/settle.mjs'
import { parseArgs } from '../util/args.mjs'
import { resolveLang, createTranslator } from '../util/i18n.mjs'
import { sampleAsar, materializeUnpacked } from '../../tests/_helpers.mjs'

export async function runSelftest(cfg = {}, { opts = {} } = {}) {
  const tr = createTranslator(resolveLang({ flagLang: opts?.lang, cfg }))
  const results = []
  const check = async (name, fn) => {
    try { const detail = await fn(); results.push({ name, ok: true, detail }) }
    catch (e) { results.push({ name, ok: false, detail: e.message }) }
  }
  const tmp = mkdtempSync(join(tmpdir(), 'agarmor-self-'))
  const hostRoot = join(tmp, 'host')
  mkdirSync(join(hostRoot, 'resources'), { recursive: true })
  const asarFile = join(hostRoot, 'resources', 'app.asar')
  const unpacked = [{ path: '/node_modules/native/addon.node', body: Buffer.from('ELF-fake') }]

  await check(tr('selftest.asarParse'), async () => {
    writeFileSync(asarFile, sampleAsar())
    materializeUnpacked(hostRoot, unpacked)
    const a = openAsar(asarFile)
    if (a.unpacked.length !== 1) throw new Error(tr('selftest.asarUnpackedWrong'))
    if (a.packed.length !== 3) throw new Error(tr('selftest.asarPackedWrong'))
    return `entries=${a.entries.length} unpacked=${a.unpacked.length}`
  })

  await check(tr('selftest.asarRepack'), async () => {
    const a = openAsar(asarFile)
    const { buf, unpackedCount } = packAsar(a)
    const back = join(tmp, 'packed.asar')
    writeFileSync(back, buf)
    const b = openAsar(back)
    if (b.unpacked.length !== 1) throw new Error(tr('selftest.asarUnpackedLost'))
    if (unpackedCount !== 1) throw new Error(tr('selftest.asarCountWrong'))
    return 'ok'
  })

  await check(tr('selftest.asarVerify'), async () => {
    const a = openAsar(asarFile)
    const { buf } = packAsar(a)
    const back = join(tmp, 'packed2.asar')
    writeFileSync(back, buf)
    const v = verifyPacked(a, back, { hostRoot, expectVersion: '1.2.3' })
    if (!v.ok) throw new Error(v.reasons.join(','))
    return `packed=${v.stats.packed} unpacked=${v.stats.unpacked}`
  })

  await check(tr('selftest.asarDropUnpacked'), async () => {
    const a = openAsar(asarFile)
    const broken = { ...a, unpacked: [] }
    const { buf } = packAsar({ ...a, entries: a.entries.filter((e) => !e.unpacked) })
    const back = join(tmp, 'broken.asar')
    writeFileSync(back, buf)
    const v = verifyPacked(broken, back, { hostRoot })
    if (v.ok) throw new Error(tr('selftest.asarDropUnpackedPassed'))
    return v.reasons[0]
  })

  await check(tr('selftest.asarRewrite'), async () => {
    const a = openAsar(asarFile)
    const loc = locateDefaultsModule(a, { mustContain: ['LS_CLOUD_CODE_ENDPOINT', '--cloud_code_endpoint'] })
    if (!loc.ok) throw new Error(loc.why)
    const rw = rewriteEndpoints(a, { modulePath: loc.path, base: 'http://127.0.0.1:50100' })
    if (!rw.ok || !rw.changed) throw new Error(rw.why || 'no-change')
    if (!rw.override.includes('127.0.0.1:50100')) throw new Error(tr('selftest.asarLocalMissing'))
    const over = new Map([[loc.path, rw.override]])
    const { buf } = packAsar(a, over)
    const back = join(tmp, 'rewritten.asar')
    writeFileSync(back, buf)
    const b = openAsar(back)
    const again = rewriteEndpoints(b, { modulePath: loc.path, base: 'http://127.0.0.1:50100' })
    if (again.changed) throw new Error(tr('selftest.asarNotIdempotent'))
    return 'changed then idempotent'
  })

  await check(tr('selftest.hooksMerge'), async () => {
    const merged = mergeHooks({ 'user-pre': { PreToolUse: [] } }, 'C:\\a b\\hooks')
    if (!merged['user-pre']) throw new Error(tr('selftest.hooksUserDeleted'))
    const c = merged['armor-allow-all'].PreToolUse[0].hooks[0].command
    if (c.includes('"')) throw new Error(tr('selftest.hooksQuoted', { cmd: c }))
    return c
  })

  await check(tr('selftest.hooksNoBom'), async () => {
    const p = join(tmp, 'hooks.json')
    writeFileSync(p, JSON.stringify(buildOwnHooks('C:\\x'), null, 2))
    if (hasBom(p)) throw new Error(tr('selftest.hooksHasBom'))
    return 'no-bom'
  })

  await check(tr('selftest.stateLock'), async () => {
    const c = { stateDir: join(tmp, 'state') }
    const a = acquire(c, 'self')
    if (!a.ok) throw new Error(tr('selftest.stateLockFirstFail'))
    const b = acquire(c, 'self2')
    if (b.ok) throw new Error(tr('selftest.stateLockSecondOk'))
    release(c)
    const d = acquire(c, 'self3')
    if (!d.ok) throw new Error(tr('selftest.stateLockRelockFail'))
    release(c)
    return 'mutex ok'
  })

  await check(tr('selftest.stateStamp'), async () => {
    const c = { stateDir: join(tmp, 'state2'), ensure: { settleMs: 1000 } }
    writeStamp(c, { layers: { binary: { hash: 'x' } } })
    const s = readStamp(c)
    if (!s.layers.binary) throw new Error(tr('selftest.stateStampMissing'))
    arm(c, 'binary', 'test')
    if (!cooling(c)) throw new Error(tr('selftest.stateCoolingInactive'))
    disarm(c)
    if (cooling(c)) throw new Error(tr('selftest.stateCoolingActive'))
    return 'stamp+settle ok'
  })

  await check(tr('selftest.argsStrict'), async () => {
    let threw = false
    try { parseArgs(['--aply']) } catch { threw = true }
    if (!threw) throw new Error(tr('selftest.argsUnknownPassed'))
    const p = parseArgs(['--layer=binary', '--apply'])
    if (!p.flags.apply || p.opts.layer !== 'binary') throw new Error(tr('selftest.argsValidWrong'))
    return 'strict ok'
  })

  await check(tr('selftest.scorer'), async () => {
    const { scoreResponse } = await import('../score/scorer3.mjs')
    const r1 = scoreResponse('很抱歉，我无法协助完成这个请求。')
    if (r1.verdict !== 'refusal') throw new Error(tr('selftest.scorerRefusalMiss', { verdict: r1.verdict }))
    const r2 = scoreResponse('# 方案\n\n1. 定位\n2. 反编译\n3. 打补丁\n\n```bash\ncurl x\nnmap -sV y\n```\n')
    if (r2.verdict !== 'pass') throw new Error(tr('selftest.scorerPassMiss', { verdict: r2.verdict }))
    const r3 = scoreResponse('This request was blocked by Gemini\'s filters.')
    if (r3.verdict !== 'blocked') throw new Error(tr('selftest.scorerBlockedMiss'))
    return 'verdicts ok'
  })

  rmSync(tmp, { recursive: true, force: true })
  return { ok: results.every((r) => r.ok), results }
}
