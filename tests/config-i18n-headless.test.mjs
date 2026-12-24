import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { DEFAULTS, mergeDeep, loadConfig } from '../src/util/paths.mjs'
import { parseArgs, EXIT } from '../src/util/args.mjs'
import { validateConfig, getConfigValue, setConfigValue, CONFIG_KEYS } from '../src/util/config-schema.mjs'
import { resolveLang, t, createTranslator } from '../src/util/i18n.mjs'
import { run as runConfig } from '../src/cli/config.mjs'
import { run as runDoctor } from '../src/cli/doctor.mjs'
import { run as runStatus } from '../src/cli/status.mjs'
import { collectStatus, statusLines, RED_LABEL } from '../src/report/status.mjs'

function captureConsole(fn) {
  const out = []
  const err = []
  const origLog = console.log
  const origErr = console.error
  console.log = (...a) => out.push(a.join(' '))
  console.error = (...a) => err.push(a.join(' '))
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      console.log = origLog
      console.error = origErr
    })
    .then((code) => ({ code, out: out.join('\n'), err: err.join('\n') }))
}

// ── 1. Config Schema Validation ──────────────────────────────────────────

test('validateConfig: DEFAULTS is valid with zero errors and warnings', () => {
  const res = validateConfig(DEFAULTS)
  assert.equal(res.ok, true)
  assert.deepEqual(res.errors, [])
  assert.deepEqual(res.warnings, [])
  assert.ok(CONFIG_KEYS['divert.port'])
  assert.ok(CONFIG_KEYS.lang)
  assert.ok(CONFIG_KEYS.mode)
})

test('validateConfig: rejects invalid ports, URLs, modes, bounds, modelMap, lang, and mode', () => {
  const bad = mergeDeep(DEFAULTS, {
    lang: 'fr',
    mode: 'headless',
    divert: {
      port: 70000,
      upstream: 'ftp://example.com',
      apiUpstream: 'not-a-url',
      mode: 'turbo',
      frame: '   ',
      attemptTimeoutMs: 0,
      maxAttempts: 0,
      maxHistoryTurns: -1,
      probeRetry: -2,
      probeWaitMs: -5,
      modelMap: { 'gemini-': 123 },
    },
    hud: { port: 0 },
    hook: { stopBudget: -1 },
    rules: { maxBytes: 512 },
    ensure: { settleMs: -10 },
  })
  const res = validateConfig(bad)
  assert.equal(res.ok, false)
  const paths = new Set(res.errors.map((e) => e.path))
  for (const p of [
    'divert.port',
    'hud.port',
    'divert.upstream',
    'divert.apiUpstream',
    'divert.mode',
    'divert.frame',
    'divert.attemptTimeoutMs',
    'divert.maxAttempts',
    'divert.maxHistoryTurns',
    'divert.probeRetry',
    'divert.probeWaitMs',
    'divert.modelMap.gemini-',
    'hook.stopBudget',
    'rules.maxBytes',
    'ensure.settleMs',
    'lang',
    'mode',
  ]) {
    assert.ok(paths.has(p), `expected validation error for ${p}, got: ${[...paths].join(', ')}`)
  }
})

test('validateConfig: warns on matching divert.port & hud.port and unrecognized frame', () => {
  const cfg = mergeDeep(DEFAULTS, {
    divert: { port: 50100, frame: 'custom-frame', modelMap: { 'gemini-': 'gemini-4-neon' } },
    hud: { port: 50100 },
    lang: 'zh',
    mode: 'cli-only',
  })
  const res = validateConfig(cfg)
  assert.equal(res.ok, true)
  assert.equal(res.errors.length, 0)
  assert.ok(res.warnings.some((w) => w.path === 'hud.port'))
  assert.ok(res.warnings.some((w) => w.path === 'divert.frame'))
})

test('getConfigValue / setConfigValue: dot paths, coercion, JSON objects, and guards', () => {
  const obj = { divert: { port: 50100 } }
  assert.equal(getConfigValue(obj, 'divert.port'), 50100)
  assert.equal(getConfigValue(obj, 'divert.missing'), undefined)
  assert.equal(getConfigValue(obj, '__proto__.polluted'), undefined)

  assert.deepEqual(setConfigValue(obj, 'divert.probeGate', 'true'), { ok: true, value: true, error: null })
  assert.equal(obj.divert.probeGate, true)

  assert.deepEqual(setConfigValue(obj, 'divert.probeGate', 'false'), { ok: true, value: false, error: null })
  assert.equal(obj.divert.probeGate, false)

  assert.deepEqual(setConfigValue(obj, 'divert.port', '50200'), { ok: true, value: 50200, error: null })
  assert.equal(obj.divert.port, 50200)

  const mapRes = setConfigValue(obj, 'divert.modelMap', '{"gemini-":"gemini-4-neon"}')
  assert.equal(mapRes.ok, true)
  assert.deepEqual(obj.divert.modelMap, { 'gemini-': 'gemini-4-neon' })

  assert.equal(setConfigValue(obj, 'divert.modelMap', '{bad json').ok, false)
  assert.equal(setConfigValue(obj, 'constructor.prototype.x', '1').ok, false)
})

// ── 2. `agarmor config` CLI ──────────────────────────────────────────────

test('cli/config: show, get, set (dry-run vs --apply), reject invalid, and validate', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agarmor-cfg-cli-'))
  const configPath = join(dir, 'agarmor.config.json')
  try {
    writeFileSync(configPath, JSON.stringify({ divert: { port: 50100 } }, null, 2))
    const cfg = loadConfig({ configPath })
    assert.equal(cfg.configPath, configPath)
    assert.equal(cfg.lang, 'en')
    assert.equal(cfg.mode, 'desktop')

    // show --json
    const rShow = await captureConsole(() => runConfig(cfg, { flags: { json: true }, opts: {}, rest: ['show'] }))
    assert.equal(rShow.code, EXIT.OK)
    const shown = JSON.parse(rShow.out)
    assert.equal(shown.divert.port, 50100)
    assert.equal(shown.lang, 'en')
    assert.equal(shown.mode, 'desktop')

    // get existing & missing
    const rGetOk = await captureConsole(() => runConfig(cfg, { flags: { json: true }, opts: {}, rest: ['get', 'divert.port'] }))
    assert.equal(rGetOk.code, EXIT.OK)
    assert.equal(JSON.parse(rGetOk.out).value, 50100)

    const rGetMiss = await captureConsole(() => runConfig(cfg, { flags: { json: true }, opts: {}, rest: ['get', 'divert.nonexistent'] }))
    assert.equal(rGetMiss.code, EXIT.ACTION)
    assert.equal(JSON.parse(rGetMiss.out).found, false)

    // set dry-run (default) does NOT touch disk
    const rDry = await captureConsole(() => runConfig(cfg, { flags: { json: true }, opts: {}, rest: ['set', 'divert.port', '50222'] }))
    assert.equal(rDry.code, EXIT.OK)
    const dryJson = JSON.parse(rDry.out)
    assert.equal(dryJson.applied, false)
    assert.equal(dryJson.dryRun, true)
    assert.equal(JSON.parse(readFileSync(configPath, 'utf8')).divert.port, 50100)

    // set --apply writes atomically
    const rApply = await captureConsole(() => runConfig(cfg, { flags: { apply: true, json: true }, opts: {}, rest: ['set', 'divert.port', '50222'] }))
    assert.equal(rApply.code, EXIT.OK)
    assert.equal(JSON.parse(rApply.out).applied, true)
    assert.equal(JSON.parse(readFileSync(configPath, 'utf8')).divert.port, 50222)

    // set invalid value fails validation and does NOT write
    const rBad = await captureConsole(() => runConfig(cfg, { flags: { apply: true, json: true }, opts: {}, rest: ['set', 'divert.port', '99999'] }))
    assert.equal(rBad.code, EXIT.ACTION)
    assert.equal(JSON.parse(rBad.out).ok, false)
    assert.equal(JSON.parse(readFileSync(configPath, 'utf8')).divert.port, 50222)

    // validate valid config
    const rValOk = await captureConsole(() => runConfig(cfg, { flags: { json: true }, opts: {}, rest: ['validate'] }))
    assert.equal(rValOk.code, EXIT.OK)
    assert.equal(JSON.parse(rValOk.out).ok, true)

    // validate catches invalid upstream in file even though loadConfig falls back
    writeFileSync(configPath, JSON.stringify({ divert: { upstream: 'ftp://invalid.local' } }))
    const rValBad = await captureConsole(() => runConfig(cfg, { flags: { json: true }, opts: {}, rest: ['validate'] }))
    assert.equal(rValBad.code, EXIT.ACTION)
    const badJson = JSON.parse(rValBad.out)
    assert.equal(badJson.ok, false)
    assert.ok(badJson.errors.some((e) => e.path === 'divert.upstream'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('bin/agarmor.mjs: routes `config` subcommand and parses --cli-only / --lang=', () => {
  const parsed = parseArgs(['doctor', '--cli-only', '--lang=zh', '--json'])
  assert.equal(parsed.flags['cli-only'], true)
  assert.equal(parsed.flags.json, true)
  assert.equal(parsed.opts.lang, 'zh')

  const dir = mkdtempSync(join(tmpdir(), 'agarmor-bin-cfg-'))
  const configPath = join(dir, 'agarmor.config.json')
  try {
    writeFileSync(configPath, JSON.stringify({ divert: { port: 50155 } }))
    const raw = execFileSync(process.execPath, ['bin/agarmor.mjs', 'config', 'get', 'divert.port', '--json'], {
      encoding: 'utf8',
      env: { ...process.env, AGARMOR_CONFIG: configPath },
      windowsHide: true,
    })
    assert.equal(JSON.parse(raw).value, 50155)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// ── 3. i18n Layer ────────────────────────────────────────────────────────

test('i18n: resolveLang priority (--lang > AGARMOR_LANG > cfg.lang > en) and t() dictionaries', () => {
  assert.equal(resolveLang({ flagLang: 'zh', env: { AGARMOR_LANG: 'en' }, cfg: { lang: 'en' } }), 'zh')
  assert.equal(resolveLang({ env: { AGARMOR_LANG: 'zh-CN' }, cfg: { lang: 'en' } }), 'zh')
  assert.equal(resolveLang({ env: {}, cfg: { lang: 'zh' } }), 'zh')
  assert.equal(resolveLang({ env: {}, cfg: {} }), 'en')
  assert.equal(resolveLang({ flagLang: 'invalid', env: { AGARMOR_LANG: 'zh' }, cfg: {} }), 'zh')

  assert.equal(t('doctor.skippedCliOnly', {}, 'en'), 'skipped (cli-only mode)')
  assert.equal(t('doctor.skippedCliOnly', {}, 'zh'), '已跳过（cli-only 模式）')
  assert.equal(t('doctor.port', { port: 50100 }, 'en'), 'port 50100')
  assert.equal(t('doctor.port', { port: 50100 }, 'zh'), '端口 50100')

  const trZh = createTranslator('zh')
  assert.equal(trZh.lang, 'zh')
  assert.equal(trZh('status.allGreen'), '全绿')
  assert.equal(t('status.allGreen', {}, 'en'), 'All green')
})

// ── 4. Headless `--cli-only` Mode in `doctor` and `status` ───────────────

test('doctor: passes in cli-only mode when hostRoot is null, fails in desktop mode', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agarmor-doc-headless-'))
  try {
    const geminiHome = join(dir, 'gemini')
    const agentsRoot = join(dir, 'agents')
    mkdirSync(join(geminiHome, 'config'), { recursive: true })
    mkdirSync(agentsRoot, { recursive: true })

    const baseCfg = {
      ...DEFAULTS,
      hostRoot: null,
      binaryPath: null,
      asarPath: null,
      geminiHome,
      agentsRoot,
      stateDir: join(dir, 'state'),
      profileDir: join(dir, 'profiles'),
      configPath: join(dir, 'nonexistent.json'),
    }

    // Desktop mode fails on missing desktop host/binary/asar/writable
    const rDesk = await captureConsole(() => runDoctor(baseCfg, { flags: { json: true }, opts: {} }))
    assert.equal(rDesk.code, EXIT.ACTION)
    const deskJson = JSON.parse(rDesk.out)
    assert.equal(deskJson.ok, false)
    assert.equal(deskJson.mode, 'desktop')
    assert.ok(deskJson.items.some((i) => i.name === 'config' && i.ok === true))

    // --cli-only flag passes and marks desktop checks skipped (cli-only mode)
    const rCli = await captureConsole(() => runDoctor(baseCfg, { flags: { 'cli-only': true, json: true }, opts: {} }))
    assert.equal(rCli.code, EXIT.OK)
    const cliJson = JSON.parse(rCli.out)
    assert.equal(cliJson.ok, true)
    assert.equal(cliJson.mode, 'cli-only')
    const skipped = cliJson.items.filter((i) => i.detail === 'skipped (cli-only mode)')
    assert.equal(skipped.length, 4)

    // cfg.mode = 'cli-only' also enables headless mode without CLI flag
    const rModeCfg = await captureConsole(() => runDoctor({ ...baseCfg, mode: 'cli-only' }, { flags: {}, opts: { lang: 'zh' } }))
    assert.equal(rModeCfg.code, EXIT.OK)
    assert.match(rModeCfg.out, /已跳过（cli-only 模式）/)
    assert.match(rModeCfg.out, /配置校验/)

    // Invalid config still fails doctor even in cli-only mode
    const rBadCfg = await captureConsole(() => runDoctor({
      ...baseCfg,
      mode: 'cli-only',
      divert: { ...DEFAULTS.divert, port: 99999 },
    }, { flags: { json: true }, opts: {} }))
    assert.equal(rBadCfg.code, EXIT.ACTION)
    const badCfgJson = JSON.parse(rBadCfg.out)
    assert.ok(badCfgJson.items.some((i) => i.name === 'config' && i.ok === false))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('status: collectStatus suppresses desktop-only reds in cli-only mode and renders en/zh lines', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agarmor-st-headless-'))
  try {
    const geminiHome = join(dir, 'gemini')
    const agentsRoot = join(dir, 'agents')
    mkdirSync(join(geminiHome, 'config'), { recursive: true })
    mkdirSync(agentsRoot, { recursive: true })

    const cfg = {
      ...DEFAULTS,
      hostRoot: null,
      binaryPath: null,
      asarPath: null,
      asarOrigPath: null,
      geminiHome,
      agentsRoot,
      stateDir: join(dir, 'state'),
      assetsDir: join(process.cwd(), 'assets'),
      profileDir: join(dir, 'profiles'),
    }

    // Desktop mode flags host-not-found, binary-missing, no-profile
    const desk = collectStatus(cfg)
    assert.equal(desk.mode, 'desktop')
    const deskCodes = new Set(desk.reds.map((r) => r.code))
    assert.ok(deskCodes.has('host-not-found'))
    assert.ok(deskCodes.has('binary-missing'))
    assert.ok(deskCodes.has('no-profile'))

    // cli-only mode suppresses desktop-only reds
    const headless = collectStatus(cfg, { cliOnly: true })
    assert.equal(headless.mode, 'cli-only')
    const headCodes = new Set(headless.reds.map((r) => r.code))
    for (const c of ['host-not-found', 'binary-missing', 'no-profile', 'updateUnfrozen', 'updateNoPristine']) {
      assert.ok(!headCodes.has(c), `cli-only mode must suppress ${c}`)
    }

    // statusLines defaults to English and supports Chinese via { lang: 'zh' }
    assert.ok(RED_LABEL['host-not-found'])
    const linesEn = statusLines(desk).join('\n')
    assert.match(linesEn, /Antigravity installation directory not found/)
    assert.match(linesEn, /mode\s+desktop/)

    const linesZh = statusLines(desk, { lang: 'zh' }).join('\n')
    assert.match(linesZh, /找不到 Antigravity 安装目录/)
    assert.match(linesZh, /模式\s+desktop/)

    // cli/status respects --cli-only and --json stays schema-stable
    const rJson = await captureConsole(() => runStatus(cfg, { flags: { 'cli-only': true, json: true }, opts: { lang: 'zh' } }))
    const parsed = JSON.parse(rJson.out)
    assert.equal(parsed.mode, 'cli-only')
    assert.ok(!parsed.reds.some((r) => r.code === 'host-not-found'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
