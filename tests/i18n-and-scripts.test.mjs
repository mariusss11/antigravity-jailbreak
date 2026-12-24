// Tests for full CLI i18n coverage (14 modules) and cross-platform install/uninstall/verify/proxy scripts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DICT, resolveLang, createTranslator, t } from '../src/util/i18n.mjs'
import { runSelftest } from '../src/cli/selftest.mjs'
import { run as runArmor } from '../src/cli/armor.mjs'
import { run as runUpdate } from '../src/cli/update.mjs'
import { run as runRules } from '../src/cli/rules.mjs'
import { run as runScrub } from '../src/cli/scrub.mjs'
import { EXIT } from '../src/util/args.mjs'

const CLI_PREFIXES = [
  'install.', 'rollback.', 'uninstall.', 'reanchor.', 'badge.', 'app.',
  'selftest.', 'update.', 'armor.', 'scrub.', 'rules.', 'hud.', 'host.', 'probe.',
]

test('i18n: en and zh dictionaries have exact key parity across all 14 CLI modules', () => {
  const enKeys = Object.keys(DICT.en)
  const zhKeys = Object.keys(DICT.zh)

  const missingInZh = enKeys.filter((k) => !(k in DICT.zh))
  const missingInEn = zhKeys.filter((k) => !(k in DICT.en))
  assert.deepEqual(missingInZh, [], `Keys missing in DICT.zh: ${missingInZh.join(', ')}`)
  assert.deepEqual(missingInEn, [], `Keys missing in DICT.en: ${missingInEn.join(', ')}`)

  for (const prefix of CLI_PREFIXES) {
    const keys = enKeys.filter((k) => k.startsWith(prefix))
    assert.ok(keys.length > 0, `Expected i18n keys for prefix ${prefix}`)
    for (const k of keys) {
      const enVal = t(k, {}, 'en')
      const zhVal = t(k, {}, 'zh')
      assert.ok(typeof enVal === 'string' && enVal.length > 0 && enVal !== k, `en key failed to render: ${k}`)
      assert.ok(typeof zhVal === 'string' && zhVal.length > 0 && zhVal !== k, `zh key failed to render: ${k}`)
    }
  }
})

test('i18n: createTranslator interpolates placeholders cleanly in en and zh', () => {
  const trEn = createTranslator('en')
  const trZh = createTranslator('zh')
  assert.equal(trEn.lang, 'en')
  assert.equal(trZh.lang, 'zh')
  assert.match(trEn('install.divertOwnRunning', { port: 50123 }), /50123/)
  assert.match(trZh('install.divertOwnRunning', { port: 50123 }), /50123/)
  assert.match(trEn('rollback.cliSummary', { targets: 2, restored: 1, env: 3 }), /2.*1.*3/)
  assert.match(trZh('rollback.cliSummary', { targets: 2, restored: 1, env: 3 }), /2.*1.*3/)
  assert.equal(resolveLang({ flagLang: 'zh', env: { AGARMOR_LANG: 'en' }, cfg: { lang: 'en' } }), 'zh')
  assert.equal(resolveLang({ env: { AGARMOR_LANG: 'zh' }, cfg: { lang: 'en' } }), 'zh')
  assert.equal(resolveLang({ cfg: { lang: 'zh' }, env: {} }), 'zh')
  assert.equal(resolveLang({ env: {}, cfg: {} }), 'en')
})

test('cli i18n: selftest respects en default and zh via opts.lang / cfg.lang', async () => {
  const enRes = await runSelftest({})
  assert.equal(enRes.ok, true)
  assert.match(enRes.results[0].name, /parses original archive/)

  const zhRes = await runSelftest({}, { opts: { lang: 'zh' } })
  assert.equal(zhRes.ok, true)
  assert.match(zhRes.results[0].name, /原件可解析/)

  const cfgZhRes = await runSelftest({ lang: 'zh' })
  assert.equal(cfgZhRes.ok, true)
  assert.match(cfgZhRes.results[0].name, /原件可解析/)
})

test('cli i18n: armor/update/rules/scrub work safely with default args and preserve --json schema', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agarmor-i18n-cli-'))
  try {
    const assetsDir = join(dir, 'assets')
    const stateDir = join(dir, 'state')
    const geminiHome = join(dir, 'gemini')
    mkdirSync(assetsDir, { recursive: true })
    mkdirSync(stateDir, { recursive: true })
    mkdirSync(join(geminiHome, 'config'), { recursive: true })
    writeFileSync(join(assetsDir, 'armor.md'), '# test armor\n')
    const cfg = { assetsDir, stateDir, geminiHome, agentsRoot: join(dir, 'agents'), hostRoot: null, lang: 'en' }

    const prevLog = console.log
    const lines = []
    console.log = (...args) => lines.push(args.join(' '))
    try {
      assert.equal(runArmor(cfg), EXIT.OK)
      assert.equal(runUpdate(cfg, { flags: { json: true }, opts: {}, rest: ['status'] }), EXIT.OK)
      const updateJson = JSON.parse(lines.at(-1))
      assert.ok('frozen' in updateJson && 'pending' in updateJson && 'notes' in updateJson)

      assert.equal(runRules(cfg, { flags: { json: true }, opts: {}, rest: ['audit'] }), EXIT.OK)
      const scrubRc = runScrub(cfg, { flags: { json: true }, opts: {}, rest: ['scan'] })
      assert.ok(scrubRc === EXIT.OK || scrubRc === EXIT.ACTION)
      const scrubJson = JSON.parse(lines.at(-1))
      assert.ok('pending' in scrubJson && 'ruleBlocks' in scrubJson)
    } finally {
      console.log = prevLog
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('scripts: PowerShell scripts keep UTF-8 BOM and required autostart identifiers', () => {
  for (const f of ['install.ps1', 'uninstall.ps1', 'verify.ps1', 'start-proxy.ps1']) {
    const raw = readFileSync(f)
    assert.deepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf], `${f} must retain UTF-8 BOM`)
    const text = raw.toString('utf8')
    assert.ok(!text.includes('\\ufeff'), `${f} must not contain literal \\ufeff`)
  }
  const inst = readFileSync('install.ps1', 'utf8')
  assert.match(inst, /agarmor-divert\.lnk/)
  assert.match(inst, /CurrentVersion\\Run/)
  assert.match(inst, /AgArmorDivert/)

  const uninst = readFileSync('uninstall.ps1', 'utf8')
  assert.match(uninst, /agarmor-divert\.lnk/)
  assert.match(uninst, /CurrentVersion\\Run/)
  assert.match(uninst, /AgArmorDivert/)
})

test('scripts: English .cmd wrappers exist and reference matching .ps1 scripts', () => {
  const expected = {
    'install.cmd': 'install.ps1',
    'uninstall.cmd': 'uninstall.ps1',
    'verify.cmd': 'verify.ps1',
    'fix-proxy.cmd': 'start-proxy.ps1',
  }
  for (const [cmdFile, psFile] of Object.entries(expected)) {
    assert.equal(existsSync(cmdFile), true, `${cmdFile} must exist`)
    const text = readFileSync(cmdFile, 'utf8')
    assert.match(text, /@echo off/i, `${cmdFile} should start with @echo off`)
    assert.match(text, /chcp 65001/i, `${cmdFile} should set UTF-8 code page`)
    assert.ok(text.includes(psFile), `${cmdFile} should invoke ${psFile}`)
  }
})

test('scripts: shell scripts use LF-only endings, pass bash -n, and install.sh writes launchd divert.pid', () => {
  for (const f of ['install.sh', 'uninstall.sh', 'start-proxy.sh']) {
    const raw = readFileSync(f)
    assert.equal(raw.includes('\r\n'), false, `${f} must use LF line endings only`)
    assert.equal(raw.includes('\r'), false, `${f} must not contain CR bytes`)
  }

  let hasBash = false
  try {
    execFileSync('bash', ['--version'], { stdio: 'ignore' })
    hasBash = true
  } catch {}
  if (hasBash) {
    execFileSync('bash', ['-n', 'install.sh', 'uninstall.sh', 'start-proxy.sh'])
  }

  const instSh = readFileSync('install.sh', 'utf8')
  assert.match(instSh, /state\/divert\.pid/)
  assert.match(instSh, /write_pid_meta/)
  assert.match(instSh, /launchd/)
})
