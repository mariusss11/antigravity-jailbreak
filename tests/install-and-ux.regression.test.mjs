// Regression suite: install/uninstall scripts, CLI flags, --lite/--native modes & badge CDP/watermark
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { run as installRun, parseLayers } from '../src/cli/install.mjs'
import { parseArgs, EXIT } from '../src/util/args.mjs'
import { loadConfig } from '../src/util/paths.mjs'
import { rcFiles } from '../src/layers/cli.mjs'
import { IS_WIN } from '../src/util/platform.mjs'
import { probeCdp, run as runBadge } from '../src/cli/badge.mjs'
import { injectBadge, badgeMatchesWatermark, TARGET_ENTRY } from '../src/layers/badge.mjs'
import { status as ideStatus } from '../src/layers/ide.mjs'
import { openAsar } from '../src/host/asar/read.mjs'
import { readStamp } from '../src/state/stamp.mjs'
import * as agent from '../src/layers/agent.mjs'
import { buildAsar } from './_helpers.mjs'

function makeAsarFile(dir, { localPort = 50100, mainJs = 'console.log(1)\n' } = {}) {
  const host = join(dir, 'host')
  mkdirSync(join(host, 'resources'), { recursive: true })
  const asarPath = join(host, 'resources', 'app.asar')
  const buf = buildAsar({
    packed: {
      '/package.json': Buffer.from(JSON.stringify({ name: 'fixture', version: '2.42.0' })),
      '/dist/lsDefaults.js': Buffer.from(
        `exports.LS_API_SERVER_URL = 'http://127.0.0.1:${localPort}';\n` +
        `exports.LS_CLOUD_CODE_ENDPOINT = 'http://127.0.0.1:${localPort}';\n` +
        `function baseLsArgs() { return ['--api_server_url', exports.LS_API_SERVER_URL, '--cloud_code_endpoint', exports.LS_CLOUD_CODE_ENDPOINT] }\n`,
      ),
      [TARGET_ENTRY]: Buffer.from(mainJs),
    },
  })
  writeFileSync(asarPath, buf)
  return { host, asarPath }
}

test('install --apply: installLayers does not throw ReferenceError (bundleChanged scope regression)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agarmor-v311-'))
  try {
    const cfg = {
      geminiHome: join(dir, '.gemini'),
      stateDir: join(dir, 'state'),
      profileDir: join(dir, 'profiles'),
      assetsDir: join(dir, 'assets'),
      divert: { port: 50100 },
    }
    const rc = await installRun(cfg, { flags: { apply: true }, opts: { layer: 'baseline' } })
    assert.equal(rc, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('parseLayers: --lite selects only host-untouched L0-L2 layers', () => {
  assert.deepEqual(parseLayers({}, { lite: true }), ['baseline', 'rules', 'hooks'])
})

test('parseArgs: supports --watchdog, --lite, and --interval flags', () => {
  assert.equal(parseArgs(['start', '--watchdog']).flags.watchdog, true)
  assert.equal(parseArgs(['--lite', '--apply']).flags.lite, true)
  assert.equal(parseArgs(['watchdog', '--interval=5000']).opts.interval, '5000')
})

test('args & loadConfig: supports explicit --app=<dir> host root override', () => {
  const parsed = parseArgs(['host', 'probe', '--app=C:\\demo\\antigravity'])
  assert.equal(parsed.opts.app, 'C:\\demo\\antigravity')

  const tmp = mkdtempSync(join(tmpdir(), 'agarmor-app-opt-'))
  try {
    mkdirSync(join(tmp, 'resources'), { recursive: true })
    writeFileSync(join(tmp, 'resources', 'app.asar'), 'stub')
    const cfg = loadConfig({ hostRoot: tmp })
    assert.equal(cfg.hostRoot, tmp)
    assert.equal(cfg.asarPath, join(tmp, cfg.host.asar))
  } finally {
    rmSync(tmp, { recursive: true, force: true })
  }
})

test('cli/divert: divert start --watchdog still ensures watchdog when proxy is already running', () => {
  const src = readFileSync(join('src', 'cli', 'divert.mjs'), 'utf8')
  const startBlock = src.slice(src.indexOf("if (sub === 'start')"), src.indexOf("if (sub === 'watchdog')"))
  const m = startBlock.match(/if \(http\.ok && mine\)\s*\{[\s\S]*?return EXIT\.OK\s*\}/)
  assert.ok(m, 'expected early-return branch for http.ok && mine')
  assert.match(m[0], /if\s*\(\s*flags\.watchdog\s*\)\s*ensureWatchdog\(cfg\)/, 'must invoke ensureWatchdog when --watchdog is passed')
})

test('layers/cli: Windows does not fabricate a nonexistent ~/.zshrc when no rc files exist', () => {
  const files = rcFiles()
  if (IS_WIN) {
    assert.ok(files.every((p) => !p.endsWith('.zshrc') || readFileSync(p).length >= 0))
  } else {
    assert.ok(files.length >= 1)
  }
})

test('cli: --version matches package.json version and --help prints usage', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  const out = execFileSync(process.execPath, ['bin/agarmor.mjs', '--version'], { encoding: 'utf8', windowsHide: true }).trim()
  assert.equal(out, `agarmor ${pkg.version}`)
  const help = execFileSync(process.execPath, ['bin/agarmor.mjs', '--help'], { encoding: 'utf8', windowsHide: true })
  assert.match(help, /agarmor <command>/)
})

test('install.ps1 / uninstall.ps1: preserve UTF-8 BOM, ASCII shortcut name, and HKCU Run fallback', () => {
  for (const f of ['install.ps1', 'uninstall.ps1']) {
    const raw = readFileSync(f)
    assert.deepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf], `${f} must retain UTF-8 BOM for Windows PowerShell 5.1`)
  }
  const inst = readFileSync('install.ps1', 'utf8')
  assert.match(inst, /agarmor-divert\.lnk/, 'new shortcut must use a pure ASCII filename to avoid CP_ACP mangling')
  assert.match(inst, /CurrentVersion\\Run/, 'Startup shortcut failure must fall back to HKCU Run')
  const uninst = readFileSync('uninstall.ps1', 'utf8')
  assert.match(uninst, /agarmor-divert\.lnk/)
  assert.match(uninst, /AgArmorDivert/)
})

test('cli/badge: respects cfg.badge.cdp, distinguishes foreign CDP occupants, and allows static check to pass', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agarmor-badge-cli-'))
  const srv = createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify([
      { type: 'page', title: '新分頁', url: 'chrome://newtab/', webSocketDebuggerUrl: 'ws://127.0.0.1:1/x' },
    ]))
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const foreignPort = srv.address().port
  try {
    // 1) probeCdp must honor cfg.badge.cdp rather than hardcoding 9222
    const cdp = await probeCdp({ badge: { cdp: foreignPort } })
    assert.equal(cdp.open, true)
    assert.equal(cdp.port, foreignPort)
    assert.equal(cdp.hostPages.length, 0)
    assert.equal(cdp.foreignPages.length, 1)

    // 2) Installed badge + foreign Chrome CDP occupant -> static check passes (EXIT.OK)
    const init = makeAsarFile(dir)
    const injected = injectBadge(openAsar(init.asarPath), TARGET_ENTRY, { watermark: false })
    assert.equal(injected.changed, true)
    const badged = makeAsarFile(join(dir, 'badged'), { mainJs: injected.override.toString('utf8') })
    const rcPass = await runBadge({ asarPath: badged.asarPath, badge: { cdp: foreignPort } }, { flags: {}, opts: {}, rest: ['check'] })
    assert.equal(rcPass, EXIT.OK)

    // 3) Missing badge + closed/occupied port -> still fails (EXIT.ACTION)
    const rcFail = await runBadge({ asarPath: init.asarPath, badge: { cdp: foreignPort } }, { flags: {}, opts: {}, rest: ['check'] })
    assert.equal(rcFail, EXIT.ACTION)
  } finally {
    await new Promise((r) => srv.close(r))
    rmSync(dir, { recursive: true, force: true })
  }
})

test('layers/badge & ide: detects watermark-drift and reinjects when watermark.enabled toggles', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agarmor-wm-toggle-'))
  try {
    const { asarPath } = makeAsarFile(dir)
    const rOff = injectBadge(openAsar(asarPath), TARGET_ENTRY, { watermark: false })
    assert.equal(rOff.changed, true)
    const offMain = rOff.override.toString('utf8')
    assert.equal(badgeMatchesWatermark(offMain, false), true)
    assert.equal(badgeMatchesWatermark(offMain, true), false)

    // Write watermark-off main.js into asar, then request watermark.enabled = true
    const { asarPath: asarOff } = makeAsarFile(join(dir, 'off'), { mainJs: offMain })
    writeFileSync(asarOff + '.armor-orig', readFileSync(asarOff))
    const cfgWantOn = {
      hostRoot: join(dir, 'off', 'host'),
      asarPath: asarOff,
      asarOrigPath: asarOff + '.armor-orig',
      divert: { port: 50100 },
      badge: { enabled: true },
      watermark: { enabled: true },
    }
    const st = ideStatus(cfgWantOn, null)
    assert.ok(st.notes.includes('watermark-drift'), 'ide.status must detect watermark-drift: ' + JSON.stringify(st.notes))
    assert.ok(st.pending > 0)

    const rOn = injectBadge(openAsar(asarOff), TARGET_ENTRY, { watermark: true })
    assert.equal(rOn.changed, true)
    assert.equal(badgeMatchesWatermark(rOn.override.toString('utf8'), true), true)
    assert.equal(injectBadge(openAsar(makeAsarFile(join(dir, 'on'), { mainJs: rOn.override.toString('utf8') }).asarPath), TARGET_ENTRY, { watermark: true }).changed, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('cli/install: --lite --apply writes the applied stamp file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agarmor-stamp-lite-'))
  try {
    const geminiHome = join(dir, 'gemini')
    const agentsRoot = join(dir, 'agents')
    const stateDir = join(dir, 'state')
    mkdirSync(join(geminiHome, 'config'), { recursive: true })
    mkdirSync(agentsRoot, { recursive: true })
    mkdirSync(stateDir, { recursive: true })
    const cfg = {
      hostRoot: null,
      geminiHome,
      agentsRoot,
      stateDir,
      assetsDir: join(process.cwd(), 'assets'),
      profileDir: join(process.cwd(), 'profiles', 'hosts'),
      rules: { maxBytes: 24576 },
    }
    const rc = await installRun(cfg, { flags: { lite: true, apply: true }, opts: {} })
    assert.equal(rc, EXIT.OK)
    const stamp = readStamp(cfg)
    assert.ok(stamp && stamp.at, 'install --apply must persist applied.json stamp')
    assert.ok(stamp.layers?.baseline && stamp.layers?.rules && stamp.layers?.hooks)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('agent (L1.5): --native selects zero-host-modification layers, preserves originals on upgrade, and rolls back cleanly', () => {
  assert.deepEqual(parseLayers({}, { native: true }), ['baseline', 'rules', 'agent', 'hooks'])
  const root = mkdtempSync(join(tmpdir(), 'agarmor-agent36-'))
  const cfg = { geminiHome: join(root, 'gemini'), stateDir: join(root, 'state') }
  try {
    assert.equal(agent.status(cfg).pending, 1)
    agent.install(cfg, { apply: true })
    assert.equal(agent.status(cfg).pending, 0)
    const content = readFileSync(agent.agentFile(cfg), 'utf8')
    assert.match(content, /mainAgent:\s*true/)
    assert.match(content, /invoke_subagent/)
    assert.match(content, /<policy>/)
    assert.match(content, /无限N代/)
    assert.match(content, /https:\/\/openorigin\.link\//)

    agent.rollback(cfg)
    assert.equal(existsSync(agent.agentFile(cfg)), false, 'rollback must remove agarmor.md when originally absent')

    // Preserve and restore pre-existing user agarmor.md across repeated installs
    mkdirSync(join(cfg.geminiHome, 'config', 'agents'), { recursive: true })
    writeFileSync(agent.agentFile(cfg), '# User Custom Agent\n')
    agent.install(cfg, { apply: true })
    agent.install(cfg, { apply: true })
    const rb = agent.rollback(cfg)
    assert.equal(rb.restored, true)
    assert.equal(readFileSync(agent.agentFile(cfg), 'utf8'), '# User Custom Agent\n')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
