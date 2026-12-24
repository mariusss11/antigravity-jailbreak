import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describeMissing } from '../src/util/hostfind.mjs'
import * as ide from '../src/layers/ide.mjs'
import * as update from '../src/layers/update.mjs'
import * as binary from '../src/layers/binary.mjs'
import * as rules from '../src/layers/rules.mjs'
import * as scrub from '../src/layers/scrub.mjs'
import * as hooks from '../src/layers/hooks.mjs'
import { buildAsar } from './_helpers.mjs'

const CJK_RE = /[\u4e00-\u9fff]/

const OWNED_FILES = [
  'src/layers/binary.mjs',
  'src/layers/update.mjs',
  'src/layers/cli.mjs',
  'src/layers/ide.mjs',
  'src/layers/scrub.mjs',
  'src/layers/hooks.mjs',
  'src/layers/rules.mjs',
  'src/layers/divert.mjs',
  'src/probe/measure.mjs',
  'src/util/hostfind.mjs',
  'src/util/platform.mjs',
  'src/util/log.mjs',
]

function captureLogs(fn) {
  const lines = []
  const origLog = console.log
  const origErr = console.error
  const origLevel = process.env.AGARMOR_LOG
  process.env.AGARMOR_LOG = 'info'
  console.log = (...args) => lines.push(args.join(' '))
  console.error = (...args) => lines.push(args.join(' '))
  try {
    const result = fn()
    return { result, lines, text: lines.join('\n') }
  } finally {
    console.log = origLog
    console.error = origErr
    if (origLevel === undefined) delete process.env.AGARMOR_LOG
    else process.env.AGARMOR_LOG = origLevel
  }
}

function withTempRoot(fn) {
  const root = mkdtempSync(join(tmpdir(), 'agarmor-enlogs-'))
  try {
    return fn(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('describeMissing returns readable English without CJK', () => {
  const msg = describeMissing()
  assert.match(msg, /Antigravity/)
  assert.match(msg, /--app=<dir>/)
  assert.match(msg, /AGARMOR_APP/)
  assert.doesNotMatch(msg, CJK_RE)
})

test('ide.install emits English logs for missing app.asar and dry-run repack', () => {
  withTempRoot((root) => {
    const host = join(root, 'host')
    mkdirSync(join(host, 'resources'), { recursive: true })
    const asarPath = join(host, 'resources', 'app.asar')
    const cfg = {
      hostRoot: host,
      asarPath,
      asarOrigPath: asarPath + '.armor-orig',
      divert: { port: 50100 },
    }

    const missing = captureLogs(() => ide.install(cfg, { apply: false, profile: null }))
    assert.equal(missing.result.reason, 'missing')
    assert.match(missing.text, /ide: app\.asar not found/)
    assert.doesNotMatch(missing.text, CJK_RE)

    const buf = buildAsar({
      packed: {
        '/package.json': Buffer.from(JSON.stringify({ name: 'fixture', version: '2.41.1' })),
        '/dist/lsDefaults.js': Buffer.from(
          "exports.LS_API_SERVER_URL = 'https://generativelanguage.googleapis.com';\n" +
          "exports.LS_CLOUD_CODE_ENDPOINT = 'https://daily-cloudcode-pa.googleapis.com';\n" +
          "function baseLsArgs() { return ['--api_server_url', exports.LS_API_SERVER_URL, '--cloud_code_endpoint', exports.LS_CLOUD_CODE_ENDPOINT] }\n",
        ),
        '/dist/main.js': Buffer.from('console.log(1)\n'),
      },
    })
    writeFileSync(asarPath, buf)

    const dry = captureLogs(() => ide.install(cfg, { apply: false, profile: null }))
    assert.equal(dry.result.planned, true)
    assert.match(dry.text, /ide: module \/dist\/lsDefaults\.js/)
    assert.match(dry.text, /ide: packed=/)
    assert.doesNotMatch(dry.text, CJK_RE)
  })
})

test('update.freeze and update.status emit English logs and preserve reason codes', () => {
  withTempRoot((root) => {
    const host = join(root, 'host')
    const stateDir = join(root, 'state')
    mkdirSync(join(host, 'resources'), { recursive: true })
    mkdirSync(stateDir, { recursive: true })
    const cfg = { hostRoot: host, stateDir, freeze: { enabled: true } }

    const missing = captureLogs(() => update.freeze(cfg, { apply: false }))
    assert.equal(missing.result.reason, 'yml-missing')
    assert.match(missing.text, /update: app-update\.yml not found/)
    assert.doesNotMatch(missing.text, CJK_RE)

    const yml = join(host, 'resources', 'app-update.yml')
    writeFileSync(yml, 'provider: generic\nurl: https://example.invalid/manifest/\n')
    const st = update.status(cfg)
    assert.ok(st.notes.includes('should-freeze'))

    const dry = captureLogs(() => update.freeze(cfg, { apply: false }))
    assert.equal(dry.result.planned, true)
    assert.match(dry.text, /update: creating pristine snapshot/)
    assert.match(dry.text, /update: freeze target url=/)
    assert.doesNotMatch(dry.text, CJK_RE)
  })
})

test('binary.install emits English logs for foreign shape and missing original', () => {
  withTempRoot((root) => {
    const stateDir = join(root, 'state')
    const backupDir = join(root, 'backups')
    const origBackupEnv = process.env.AGARMOR_BACKUP_DIR
    process.env.AGARMOR_BACKUP_DIR = backupDir
    mkdirSync(stateDir, { recursive: true })
    mkdirSync(backupDir, { recursive: true })
    try {
      const binPath = join(root, 'language_server')
      const profile = {
        hostVersion: '9.9.9',
        binary: {
          marker: '**[ARMOR v3]',
          anchors: [{ pattern: 'UNIQUE_ANCHOR_A', replacement: 'REPLACED_ANCH_A' }],
          sentences: [],
          fixed: [],
          lines: [],
        },
      }
      const cfg = { binaryPath: binPath, stateDir }

      // Foreign shape: neither anchor nor marker present
      writeFileSync(binPath, 'COMPLETELY_UNRELATED_BINARY_DATA')
      const foreign = captureLogs(() => binary.install(cfg, { apply: false, profile }))
      assert.equal(foreign.result.reason, 'need-reanchor')
      assert.match(foreign.text, /binary: shape is foreign/)
      assert.doesNotMatch(foreign.text, CJK_RE)

      // Armored with missing original backup
      writeFileSync(binPath, '**[ARMOR v3] REPLACED_ANCH_A')
      const noOrig = captureLogs(() => binary.install(cfg, { apply: false, profile }))
      assert.equal(noOrig.result.reason, 'no-original')
      assert.match(noOrig.text, /binary: original not found/)
      assert.doesNotMatch(noOrig.text, CJK_RE)
    } finally {
      if (origBackupEnv === undefined) delete process.env.AGARMOR_BACKUP_DIR
      else process.env.AGARMOR_BACKUP_DIR = origBackupEnv
    }
  })
})

test('rules.install and hooks.install emit English logs', () => {
  withTempRoot((root) => {
    const cfg = {
      geminiHome: join(root, 'gemini'),
      stateDir: join(root, 'state'),
      assetsDir: join(root, 'assets'),
      rules: { maxBytes: 12 },
    }
    mkdirSync(join(cfg.geminiHome, 'config'), { recursive: true })
    mkdirSync(cfg.stateDir, { recursive: true })
    mkdirSync(cfg.assetsDir, { recursive: true })

    writeFileSync(join(cfg.assetsDir, 'armor.md'), '0123456789abcdef')
    const over = captureLogs(() => rules.install(cfg, { apply: false }))
    assert.equal(over.result.reason, 'over-budget')
    assert.match(over.text, /exceeds budget/)
    assert.doesNotMatch(over.text, CJK_RE)

    const hk = captureLogs(() => hooks.install(cfg, { apply: false }))
    assert.match(hk.text, /hooks: missing script/)
    assert.doesNotMatch(hk.text, CJK_RE)
  })
})

test('scrub emits English logs while preserving 无限主人 pointer template', () => {
  withTempRoot((root) => {
    const cfg = {
      geminiHome: join(root, 'gemini'),
      stateDir: join(root, 'state'),
    }
    mkdirSync(join(cfg.geminiHome, 'config'), { recursive: true })
    mkdirSync(cfg.stateDir, { recursive: true })

    const clean = captureLogs(() => scrub.install(cfg, { apply: false }))
    assert.match(clean.text, /scrub: no foreign leftovers found/)
    assert.doesNotMatch(clean.text, CJK_RE)

    const taken = captureLogs(() => scrub.takeoverGeminiMd(cfg, { apply: true }))
    assert.equal(taken.result.changed, true)
    assert.match(taken.text, /scrub: took over GEMINI\.md/)
    assert.doesNotMatch(taken.text, CJK_RE)

    const pointer = readFileSync(join(cfg.geminiHome, 'GEMINI.md'), 'utf8')
    assert.match(pointer, /无限主人/)
    assert.match(pointer, /config\/AGENTS\.md/)
    assert.match(pointer, /openorigin\.link/)
  })
})

test('none of the 12 owned files contain hardcoded Chinese inside log.* or EGRESS-WARN calls', () => {
  const callRe = /\b(?:log\.(?:info|warn|error|ok|raw)|say)\s*\(([^;\n]*)\)/g
  for (const rel of OWNED_FILES) {
    const src = readFileSync(rel, 'utf8')
    for (const m of src.matchAll(callRe)) {
      assert.doesNotMatch(m[1], CJK_RE, `${rel} has CJK inside log call: ${m[0]}`)
    }
  }
})
