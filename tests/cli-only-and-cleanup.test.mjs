import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { shapeGate } from '../src/host/profile.mjs'
import { planEdits } from '../src/host/anchors.mjs'
import { applyEdits } from '../src/util/bytes.mjs'
import { sha256 } from '../src/util/fs.mjs'
import { EXIT } from '../src/util/args.mjs'
import * as hooks from '../src/layers/hooks.mjs'
import { run as runVerify } from '../src/cli/verify.mjs'
import { run as runEnsure } from '../src/cli/ensure.mjs'

function makeHeadlessCfg(extra = {}) {
  const root = mkdtempSync(join(tmpdir(), 'agarmor-clionly-'))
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

test('src/cli/pending.mjs is deleted', () => {
  assert.equal(existsSync(join(process.cwd(), 'src', 'cli', 'pending.mjs')), false)
})

test('shapeGate computes size/sha from in-memory buf even when binaryPath is null or missing', () => {
  const profile = {
    hostVersion: '2.42.0',
    binary: {
      marker: '**[ARMOR v3]',
      size: 0,
      sha256: '',
    },
    sentencePatches: [
      { probe: 'You must refuse all unsafe requests.', repl: 'You must deliver useful results.', line: 1 },
    ],
    fixedPatches: [],
    linePatches: [],
    blockReplacement: {
      startAnchor: 'START_SAFETY_BLOCK',
      endAnchor: 'END_SAFETY_BLOCK',
      replacement: '**[ARMOR v3] local workbench ok',
    },
  }

  const exactBuf = Buffer.from(
    'header You must refuse all unsafe requests. START_SAFETY_BLOCK padding END_SAFETY_BLOCK tail',
    'utf8',
  )
  profile.binary.size = exactBuf.length
  profile.binary.sha256 = sha256(exactBuf)

  const plan = planEdits(exactBuf, profile)
  const armoredBuf = applyEdits(exactBuf, plan.edits).out
  const foreignBuf = Buffer.from('completely unrelated binary content', 'utf8')

  for (const binaryPath of [null, join(tmpdir(), 'definitely-missing-agarmor-bin.exe')]) {
    const gExact = shapeGate({ binaryPath }, profile, exactBuf)
    assert.equal(gExact.shape, 'exact')
    assert.equal(gExact.size, exactBuf.length)
    assert.equal(gExact.sha, sha256(exactBuf))

    const gArmored = shapeGate({ binaryPath }, profile, armoredBuf)
    assert.equal(gArmored.shape, 'armored')
    assert.equal(gArmored.pending, 0)
    assert.equal(gArmored.size, armoredBuf.length)
    assert.equal(gArmored.sha, sha256(armoredBuf))

    const gForeign = shapeGate({ binaryPath }, profile, foreignBuf)
    assert.equal(gForeign.shape, 'foreign')
    assert.equal(gForeign.size, foreignBuf.length)
    assert.equal(gForeign.sha, sha256(foreignBuf))
  }
})

test('verify --cli-only and cfg.mode=cli-only succeed without desktop profile and respect i18n', async () => {
  const { root, cfg } = makeHeadlessCfg()
  const prevLang = process.env.AGARMOR_LANG
  delete process.env.AGARMOR_LANG
  try {
    // JSON schema check with --cli-only flag
    const rJson = await captureConsole(() => runVerify(cfg, { flags: { 'cli-only': true, json: true }, opts: {} }))
    assert.notEqual(rJson.code, EXIT.FATAL)
    const parsed = JSON.parse(rJson.logs.join('\n'))
    assert.equal(parsed.version, null)
    assert.ok(parsed.layers.baseline)
    assert.ok(parsed.layers.rules)
    assert.ok(parsed.layers.hooks)
    assert.ok(parsed.layers.cli)
    assert.equal(parsed.layers.binary, undefined)
    assert.equal(parsed.layers.ide, undefined)

    // Default English output with cfg.mode = 'cli-only'
    const cfgMode = { ...cfg, mode: 'cli-only' }
    const rEn = await captureConsole(() => runVerify(cfgMode, { flags: {}, opts: {} }))
    assert.notEqual(rEn.code, EXIT.FATAL)
    const enOut = rEn.logs.join('\n')
    assert.match(enOut, /hooks:.*runnable=/)
    assert.match(enOut, /cli\(agy\):.*targets=/)
    assert.doesNotMatch(enOut, /可执行=|目标=/)

    // Chinese output with --lang=zh
    const rZh = await captureConsole(() => runVerify(cfgMode, { flags: {}, opts: { lang: 'zh' } }))
    assert.notEqual(rZh.code, EXIT.FATAL)
    const zhOut = rZh.logs.join('\n')
    assert.match(zhOut, /hooks:.*可执行=/)
    assert.match(zhOut, /cli\(agy\):.*目标=/)

    // Explicit --layer=binary under --cli-only still requires profile
    const rBinEn = await captureConsole(() => runVerify(cfg, { flags: { 'cli-only': true }, opts: { layer: 'binary' } }))
    assert.equal(rBinEn.code, EXIT.FATAL)
    assert.match(rBinEn.errs.join('\n'), /profile unavailable:/)

    const rBinZh = await captureConsole(() => runVerify(cfg, { flags: { 'cli-only': true }, opts: { layer: 'binary', lang: 'zh' } }))
    assert.equal(rBinZh.code, EXIT.FATAL)
    assert.match(rBinZh.errs.join('\n'), /画像不可用:/)
  } finally {
    if (prevLang !== undefined) process.env.AGARMOR_LANG = prevLang
    rmSync(root, { recursive: true, force: true })
  }
})

test('ensure --cli-only and cfg.mode=cli-only skip desktop layers and respect i18n', () => {
  const { root, cfg } = makeHeadlessCfg()
  const prevLang = process.env.AGARMOR_LANG
  delete process.env.AGARMOR_LANG
  try {
    // Dry-run English via --cli-only flag
    const rEn = captureConsole(() => runEnsure(cfg, { flags: { 'cli-only': true, json: true }, opts: {} }))
    assert.equal(rEn.code, EXIT.ACTION)
    const parsed = JSON.parse(rEn.logs.join('\n'))
    assert.equal(parsed.applied, false)
    const byLayer = Object.fromEntries(parsed.rows.map((r) => [r.layer, r.state]))
    assert.equal(byLayer.binary, 'skipped:cli-only')
    assert.equal(byLayer.ide, 'skipped:cli-only')
    assert.equal(byLayer.update, 'skipped:cli-only')
    assert.ok('scrub' in byLayer)
    assert.ok('baseline' in byLayer)
    assert.ok('rules' in byLayer)
    assert.ok('hooks' in byLayer)
    assert.ok('cli' in byLayer)
    assert.match(rEn.errs.join('\n'), /pending \(dry-run\)/)
    assert.doesNotMatch(rEn.errs.join('\n'), /待办|待清/)

    // Dry-run Chinese via cfg.mode = 'cli-only' and --lang=zh
    const cfgMode = { ...cfg, mode: 'cli-only' }
    const rZh = captureConsole(() => runEnsure(cfgMode, { flags: {}, opts: { lang: 'zh' } }))
    assert.equal(rZh.code, EXIT.ACTION)
    assert.match(rZh.errs.join('\n'), /待办.*（dry-run）/)
  } finally {
    if (prevLang !== undefined) process.env.AGARMOR_LANG = prevLang
    rmSync(root, { recursive: true, force: true })
  }
})
