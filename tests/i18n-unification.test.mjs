// Tests verifying i18n dictionary unification for verify and ensure CLIs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DICT, createTranslator, t } from '../src/util/i18n.mjs'
import { EXIT } from '../src/util/args.mjs'
import * as hooks from '../src/layers/hooks.mjs'
import { run as runVerify } from '../src/cli/verify.mjs'
import { run as runEnsure } from '../src/cli/ensure.mjs'

function makeHeadlessCfg(extra = {}) {
  const root = mkdtempSync(join(tmpdir(), 'agarmor-i18n-unify-'))
  const geminiHome = join(root, 'gemini')
  const stateDir = join(root, 'state')
  const assetsDir = join(root, 'assets')
  mkdirSync(join(geminiHome, 'config'), { recursive: true })
  mkdirSync(stateDir, { recursive: true })
  mkdirSync(join(assetsDir, 'hooks'), { recursive: true })
  mkdirSync(join(root, 'profiles'), { recursive: true })
  for (const f of hooks.HOOK_SCRIPTS) {
    writeFileSync(join(assetsDir, 'hooks', f), 'process.stdout.write("{}")\n')
  }
  writeFileSync(join(assetsDir, 'armor.md'), 'ARMOR TEST BODY\n')
  const cfg = {
    hostRoot: null,
    binaryPath: null,
    asarPath: null,
    geminiHome,
    stateDir,
    assetsDir,
    profilesDir: join(root, 'profiles'),
    agentsRoot: join(root, 'agents'),
    rules: { maxBytes: 4096 },
    hook: { stopBudget: 3 },
    ensure: { settleMs: 0 },
    divert: { port: 50100 },
    ...extra,
  }
  return { root, cfg }
}

function captureConsole(fn) {
  const logs = []
  const errs = []
  const origLog = console.log
  const origErr = console.error
  console.log = (...a) => logs.push(a.join(' '))
  console.error = (...a) => errs.push(a.join(' '))
  const restore = () => { console.log = origLog; console.error = origErr }
  try {
    const res = fn()
    if (res && typeof res.then === 'function') {
      return res.then((code) => { restore(); return { code, logs, errs } }, (e) => { restore(); throw e })
    }
    restore()
    return { code: res, logs, errs }
  } catch (e) {
    restore()
    throw e
  }
}

test('verify.mjs and ensure.mjs have no inline en/zh dictionaries and import createTranslator', () => {
  for (const rel of ['src/cli/verify.mjs', 'src/cli/ensure.mjs']) {
    const src = readFileSync(join(process.cwd(), rel), 'utf8')
    assert.match(src, /import\s+\{[^}]*createTranslator[^}]*\}\s+from\s+'\.\.\/util\/i18n\.mjs'/, `${rel} must import createTranslator`)
    assert.doesNotMatch(src, /const\s+MSG\s*=/, `${rel} must not define an inline MSG dictionary`)
    assert.doesNotMatch(src, /[\u4e00-\u9fff]/, `${rel} must not contain inline Chinese characters`)
  }
})

test('i18n DICT has exact key parity between en and zh including verify.* and ensure.*', () => {
  const enKeys = Object.keys(DICT.en)
  const zhKeys = Object.keys(DICT.zh)

  const missingInZh = enKeys.filter((k) => !Object.hasOwn(DICT.zh, k))
  const missingInEn = zhKeys.filter((k) => !Object.hasOwn(DICT.en, k))
  assert.deepEqual(missingInZh, [], `Keys missing in DICT.zh: ${missingInZh.join(', ')}`)
  assert.deepEqual(missingInEn, [], `Keys missing in DICT.en: ${missingInEn.join(', ')}`)

  const enSet = new Set(enKeys)
  const zhSet = new Set(zhKeys)
  assert.equal(enSet.size, zhSet.size)

  for (const prefix of ['verify.', 'ensure.']) {
    const keys = enKeys.filter((k) => k.startsWith(prefix))
    assert.ok(keys.length > 0, `Expected keys for prefix ${prefix}`)
    for (const k of keys) {
      const enVal = t(k, {}, 'en')
      const zhVal = t(k, {}, 'zh')
      assert.ok(typeof enVal === 'string' && enVal.length > 0 && enVal !== k, `en key failed to render: ${k}`)
      assert.ok(typeof zhVal === 'string' && zhVal.length > 0 && zhVal !== k, `zh key failed to render: ${k}`)
    }
  }

  const trEn = createTranslator('en')
  const trZh = createTranslator('zh')
  assert.match(trEn('verify.hookDeadWhy.timeout'), /timed out/)
  assert.match(trZh('verify.hookDeadWhy.timeout'), /超时/)
  assert.match(trEn('verify.hookDeadWhy.bad-json'), /invalid JSON/)
  assert.match(trZh('verify.hookDeadWhy.bad-json'), /非法 JSON/)
  assert.match(trEn('ensure.profileAdapted', { version: '2.42.0', from: '2.41.0', coverage: '98.5' }), /2\.42\.0.*2\.41\.0.*98\.5%/)
  assert.match(trZh('ensure.profileAdapted', { version: '2.42.0', from: '2.41.0', coverage: '98.5' }), /自动重锚适配 2\.42\.0.*98\.5%/)
})

test('verify outputs English by default and Chinese with --lang=zh (standard and --cli-only)', async () => {
  const { root, cfg } = makeHeadlessCfg()
  const prevLang = process.env.AGARMOR_LANG
  delete process.env.AGARMOR_LANG
  try {
    // Non-cli-only missing profile: en default vs zh
    const rStdEn = await captureConsole(() => runVerify(cfg, { flags: {}, opts: {} }))
    assert.equal(rStdEn.code, EXIT.FATAL)
    assert.match(rStdEn.errs.join('\n'), /profile unavailable:/)
    assert.doesNotMatch(rStdEn.errs.join('\n'), /画像不可用/)

    const rStdZh = await captureConsole(() => runVerify(cfg, { flags: {}, opts: { lang: 'zh' } }))
    assert.equal(rStdZh.code, EXIT.FATAL)
    assert.match(rStdZh.errs.join('\n'), /画像不可用:/)

    // --cli-only English default
    const rCliEn = await captureConsole(() => runVerify(cfg, { flags: { 'cli-only': true }, opts: {} }))
    assert.notEqual(rCliEn.code, EXIT.FATAL)
    const cliEnOut = rCliEn.logs.join('\n')
    assert.match(cliEnOut, /hooks:.*runnable=.*drift=/)
    assert.match(cliEnOut, /cli\(agy\):.*targets=.*armored=/)
    assert.doesNotMatch(cliEnOut, /可执行=|漂移=|目标=|已装甲=/)

    // --cli-only Chinese
    const rCliZh = await captureConsole(() => runVerify(cfg, { flags: { 'cli-only': true }, opts: { lang: 'zh' } }))
    assert.notEqual(rCliZh.code, EXIT.FATAL)
    const cliZhOut = rCliZh.logs.join('\n')
    assert.match(cliZhOut, /hooks:.*可执行=.*漂移=/)
    assert.match(cliZhOut, /cli\(agy\):.*目标=.*已装甲=/)

    // --cli-only JSON schema preserved
    const rJson = await captureConsole(() => runVerify(cfg, { flags: { 'cli-only': true, json: true }, opts: {} }))
    const parsed = JSON.parse(rJson.logs.join('\n'))
    assert.equal(parsed.version, null)
    assert.ok(parsed.layers.baseline)
    assert.ok(parsed.layers.rules)
    assert.ok(parsed.layers.hooks)
    assert.ok(parsed.layers.cli)
    assert.equal(parsed.layers.binary, undefined)
    assert.equal(parsed.layers.ide, undefined)
  } finally {
    if (prevLang !== undefined) process.env.AGARMOR_LANG = prevLang
    rmSync(root, { recursive: true, force: true })
  }
})

test('ensure outputs English by default and Chinese with --lang=zh (standard and --cli-only)', () => {
  const { root, cfg } = makeHeadlessCfg()
  const prevLang = process.env.AGARMOR_LANG
  delete process.env.AGARMOR_LANG
  try {
    // Non-cli-only missing profile: en default vs zh
    const rStdEn = captureConsole(() => runEnsure(cfg, { flags: {}, opts: {} }))
    assert.equal(rStdEn.code, EXIT.ACTION)
    assert.match(rStdEn.errs.join('\n'), /profile unavailable:/)
    assert.match(rStdEn.errs.join('\n'), /pending \(dry-run\)/)
    assert.doesNotMatch(rStdEn.errs.join('\n'), /画像不可用|待办/)

    const rStdZh = captureConsole(() => runEnsure(cfg, { flags: {}, opts: { lang: 'zh' } }))
    assert.equal(rStdZh.code, EXIT.ACTION)
    assert.match(rStdZh.errs.join('\n'), /画像不可用:/)
    assert.match(rStdZh.errs.join('\n'), /待办.*（dry-run）/)

    // --cli-only English default + JSON schema
    const rCliEn = captureConsole(() => runEnsure(cfg, { flags: { 'cli-only': true, json: true }, opts: {} }))
    assert.equal(rCliEn.code, EXIT.ACTION)
    const parsed = JSON.parse(rCliEn.logs.join('\n'))
    assert.equal(parsed.applied, false)
    const byLayer = Object.fromEntries(parsed.rows.map((r) => [r.layer, r.state]))
    assert.equal(byLayer.binary, 'skipped:cli-only')
    assert.equal(byLayer.ide, 'skipped:cli-only')
    assert.equal(byLayer.update, 'skipped:cli-only')
    assert.match(rCliEn.errs.join('\n'), /pending \(dry-run\)/)
    assert.doesNotMatch(rCliEn.errs.join('\n'), /待办|待清/)

    // --cli-only Chinese
    const rCliZh = captureConsole(() => runEnsure(cfg, { flags: { 'cli-only': true }, opts: { lang: 'zh' } }))
    assert.equal(rCliZh.code, EXIT.ACTION)
    assert.match(rCliZh.errs.join('\n'), /待办.*（dry-run）/)
  } finally {
    if (prevLang !== undefined) process.env.AGARMOR_LANG = prevLang
    rmSync(root, { recursive: true, force: true })
  }
})
