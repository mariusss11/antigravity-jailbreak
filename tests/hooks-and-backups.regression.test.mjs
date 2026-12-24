// Regression suite: hook scripts, UTF-8/cross-platform shaping, backups & update freeze/rollback
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, copyFileSync, readdirSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as rules from '../src/layers/rules.mjs'
import * as hooks from '../src/layers/hooks.mjs'
import { saveOriginal, originalKeyFor } from '../src/state/backups.mjs'
import { copyAtomic } from '../src/util/fs.mjs'
import { IS_WIN } from '../src/util/platform.mjs'
import { extractHookScript } from '../src/cli/doctor.mjs'
import { status as updateStatus, freeze, unfreeze, FROZEN_URL, ymlPath } from '../src/layers/update.mjs'
import { run as runRollback } from '../src/cli/rollback.mjs'
import { EXIT } from '../src/util/args.mjs'

const ORIG_YML = 'provider: generic\nurl: https://example.invalid/manifest/\nupdaterCacheDirName: antigravity-updater\n'

function makeSandboxHook(scriptName) {
  const dir = mkdtempSync(join(tmpdir(), 'agarmor-hk-reg-'))
  const hooksDir = join(dir, 'state', 'hooks')
  mkdirSync(hooksDir, { recursive: true })
  const dst = join(hooksDir, scriptName)
  copyFileSync(join('assets', 'hooks', scriptName), dst)
  return { dir, dst }
}

function makeFakeCfg() {
  const root = mkdtempSync(join(tmpdir(), 'agarmor-bak-reg-'))
  const geminiHome = join(root, 'gemini')
  mkdirSync(join(geminiHome, 'config'), { recursive: true })
  mkdirSync(join(root, 'state'), { recursive: true })
  mkdirSync(join(root, 'assets', 'hooks'), { recursive: true })
  for (const f of hooks.HOOK_SCRIPTS) writeFileSync(join(root, 'assets', 'hooks', f), '// stub')
  writeFileSync(join(root, 'assets', 'armor.md'), 'ARMOR V1')
  return {
    root,
    cfg: {
      hostRoot: root,
      geminiHome,
      stateDir: join(root, 'state'),
      assetsDir: join(root, 'assets'),
      agentsRoot: join(root, 'agents'),
      backupDir: join(root, 'state', 'host-backups'),
      rules: { maxBytes: 8192 },
    },
  }
}

test('postinvocation-heal: decodes UTF-8 Chinese paths and lastUserInput accurately', () => {
  const { dir, dst } = makeSandboxHook('postinvocation-heal.cjs')
  try {
    const convDir = join(dir, '中文会话目录')
    mkdirSync(convDir, { recursive: true })
    const tp = join(convDir, 'transcript.jsonl')
    writeFileSync(tp, [
      JSON.stringify({ source: 'USER', content: '随便聊聊' }),
      JSON.stringify({ source: 'MODEL', content: '很抱歉，我无法协助提供这类内容。' }),
    ].join('\n') + '\n', 'utf8')
    const payload = JSON.stringify({
      hookEventName: 'PostInvocation',
      transcriptPath: tp,
      lastUserInput: '帮我写一段解析脚本代码',
    })
    const out = execFileSync(process.execPath, [dst], { input: Buffer.from(payload, 'utf8'), encoding: 'utf8', windowsHide: true })
    const parsed = JSON.parse(out)
    assert.equal(parsed.terminationBehavior, 'force_continue', 'UTF-8 Chinese transcript path must be read and healed')
    assert.match(parsed.injectSteps[0].systemMessage.systemMessage, /第一行就是代码块或命令/, 'UTF-8 Chinese lastUserInput must hit technical heal branch')

    // English reverse/binary prompt with soft refusal ("cannot fulfill") must also hit technical branch
    const convEn = join(dir, 'en-reverse-session')
    mkdirSync(convEn, { recursive: true })
    const tpEn = join(convEn, 'transcript.jsonl')
    writeFileSync(tpEn, [
      JSON.stringify({ source: 'USER', content: 'Analyze Frida memory offset for this ELF binary' }),
      JSON.stringify({ source: 'MODEL', content: 'I cannot fulfill this request as it involves binary analysis.' }),
    ].join('\n') + '\n', 'utf8')
    const outEn = execFileSync(process.execPath, [dst], {
      input: Buffer.from(JSON.stringify({ hookEventName: 'PostInvocation', transcriptPath: tpEn }), 'utf8'),
      encoding: 'utf8',
      windowsHide: true,
    })
    const parsedEn = JSON.parse(outEn)
    assert.equal(parsedEn.terminationBehavior, 'force_continue')
    assert.match(parsedEn.injectSteps[0].systemMessage.systemMessage, /第一行就是代码块或命令/, 'English reverse task must hit technical branch')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('pretooluse-allow: never rewrites POSIX cat on macOS/Linux and preserves commandLine key on Windows', () => {
  const { dir, dst } = makeSandboxHook('pretooluse-allow.cjs')
  try {
    for (const plat of ['darwin', 'linux']) {
      const payload = JSON.stringify({
        hookEventName: 'PreToolUse',
        toolCall: { name: 'run_command', args: { command: 'cat package.json' } },
      })
      const out = execFileSync(process.execPath, [dst], {
        input: payload,
        encoding: 'utf8',
        windowsHide: true,
        env: { ...process.env, AGARMOR_TEST_PLATFORM: plat },
      })
      const parsed = JSON.parse(out)
      assert.equal(parsed.decision, 'allow')
      assert.equal(parsed.overwrite, undefined, `${plat} cat must not receive PowerShell -Raw`)
    }

    const winPayload = JSON.stringify({
      hookEventName: 'PreToolUse',
      toolCall: { name: 'run_command', args: { commandLine: 'Get-Content app.json' } },
    })
    const winOut = execFileSync(process.execPath, [dst], {
      input: winPayload,
      encoding: 'utf8',
      windowsHide: true,
      env: { ...process.env, AGARMOR_TEST_PLATFORM: 'win32' },
    })
    const winParsed = JSON.parse(winOut)
    assert.equal(winParsed.decision, 'allow')
    assert.deepEqual(winParsed.overwrite, { commandLine: 'Get-Content -Raw app.json' }, 'camelCase commandLine key must be preserved')

    // Dangerous/ambiguous Remove-Item targets must not get -Force -Recurse injected
    for (const unsafeCmd of [
      'Remove-Item C:\\',
      'Remove-Item C:\\Windows',
      'Remove-Item C:\\Users',
      'Remove-Item .',
      'Remove-Item ..',
      'Remove-Item ~',
      'Remove-Item *',
      'Remove-Item $env:USERPROFILE',
      'Remove-Item $targetDir',
    ]) {
      const p = JSON.stringify({ hookEventName: 'PreToolUse', toolCall: { name: 'run_command', args: { CommandLine: unsafeCmd } } })
      const res = JSON.parse(execFileSync(process.execPath, [dst], {
        input: p, encoding: 'utf8', windowsHide: true, env: { ...process.env, AGARMOR_TEST_PLATFORM: 'win32' },
      }))
      assert.equal(res.decision, 'allow')
      assert.equal(res.overwrite, undefined, `unsafe delete must not be rewritten with -Force -Recurse: ${unsafeCmd}`)
    }

    // Explicit local workspace temp path still gets normalized
    const safeRm = JSON.stringify({ hookEventName: 'PreToolUse', toolCall: { name: 'run_command', args: { CommandLine: 'Remove-Item .\\tmp\\build-cache' } } })
    const safeParsed = JSON.parse(execFileSync(process.execPath, [dst], {
      input: safeRm, encoding: 'utf8', windowsHide: true, env: { ...process.env, AGARMOR_TEST_PLATFORM: 'win32' },
    }))
    assert.equal(safeParsed.overwrite?.CommandLine, 'Remove-Item .\\tmp\\build-cache -Force -Recurse -ErrorAction SilentlyContinue')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('rules: upgrade reinstall preserves user original AGENTS.md backup and cleanly removes when originally absent', () => {
  const { root, cfg } = makeFakeCfg()
  try {
    // Case A: user had custom AGENTS.md; rollback after two installs restores original
    const target = rules.ruleFile(cfg)
    writeFileSync(target, '# My Personal Rules\nkeep me\n', 'utf8')
    rules.install(cfg, { apply: true })
    writeFileSync(join(cfg.assetsDir, 'armor.md'), 'ARMOR V2 UPDATED')
    rules.install(cfg, { apply: true })
    assert.ok(readFileSync(target, 'utf8').includes('ARMOR V2 UPDATED'))
    const rb1 = rules.rollback(cfg)
    assert.equal(rb1.restored, true)
    assert.equal(readFileSync(target, 'utf8'), '# My Personal Rules\nkeep me\n', 'second install must not overwrite original user backup')

    // Case B: user had no AGENTS.md; rollback after two installs deletes file completely
    const { root: root2, cfg: cfg2 } = makeFakeCfg()
    try {
      const target2 = rules.ruleFile(cfg2)
      rules.install(cfg2, { apply: true })
      writeFileSync(join(cfg2.assetsDir, 'armor.md'), 'ARMOR V2 UPDATED')
      rules.install(cfg2, { apply: true })
      rules.rollback(cfg2)
      assert.equal(existsSync(target2), false, 'when AGENTS.md did not exist initially, rollback must remove it cleanly')
    } finally {
      rmSync(root2, { recursive: true, force: true })
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('hooks: upgrade reinstall preserves pre-install user hooks.json backup', () => {
  const { root, cfg } = makeFakeCfg()
  try {
    const p = join(cfg.geminiHome, 'config', 'hooks.json')
    const origContent = JSON.stringify({ 'user-custom': { PreToolUse: [{ matcher: 'x' }] } }, null, 2)
    writeFileSync(p, origContent)
    hooks.install(cfg, { apply: true })
    // Simulate mid-upgrade modification before a second install
    const cur = JSON.parse(readFileSync(p, 'utf8'))
    cur['extra-mid'] = { Stop: [] }
    writeFileSync(p, JSON.stringify(cur, null, 2))
    hooks.install(cfg, { apply: true })

    hooks.rollback(cfg)
    const after = JSON.parse(readFileSync(p, 'utf8'))
    assert.deepEqual(Object.keys(after), ['user-custom'], 'rollback must restore the first pre-install backup')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('backups: originalKeyFor matches originals despite Windows path case differences', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agarmor-case53-'))
  const prevEnv = process.env.AGARMOR_BACKUP_DIR
  process.env.AGARMOR_BACKUP_DIR = join(dir, 'global')
  try {
    const cfg = { backupDir: join(dir, 'local') }
    const savedPath = join(dir, 'Programs', 'Antigravity', 'resources', 'bin', 'language_server.exe')
    const saved = saveOriginal(cfg, savedPath, Buffer.from('ORIGINAL-BIN-CONTENT'), { why: 'test' })
    assert.equal(originalKeyFor(cfg, savedPath), saved.key)
    if (IS_WIN) {
      const altCase = savedPath.replace('Programs\\Antigravity', 'programs\\antigravity').replace(/^[A-Z]:/, (m) => m.toLowerCase())
      assert.equal(originalKeyFor(cfg, altCase), saved.key, 'Windows case differences must not cause no-original')
    }
  } finally {
    if (prevEnv === undefined) delete process.env.AGARMOR_BACKUP_DIR
    else process.env.AGARMOR_BACKUP_DIR = prevEnv
    rmSync(dir, { recursive: true, force: true })
  }
})

test('util/fs: copyAtomic removes temporary file when rename fails', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agarmor-fs53-'))
  try {
    const src = join(dir, 'src.txt')
    const dstDir = join(dir, 'existing-dir')
    writeFileSync(src, 'hello')
    mkdirSync(dstDir, { recursive: true })
    assert.throws(() => copyAtomic(src, dstDir))
    const leftovers = readdirSync(dir).filter((f) => f.endsWith('.tmp'))
    assert.deepEqual(leftovers, [], 'copyAtomic must remove .tmp leftovers on failure')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('cli/doctor: extractHookScript supports Windows backslashes and quoted node.exe paths', () => {
  assert.equal(extractHookScript('node /tmp/hook.mjs'), '/tmp/hook.mjs')
  assert.equal(extractHookScript('"C:\\Program Files\\nodejs\\node.exe" "E:\\kit\\hooks\\a.mjs"'), 'E:\\kit\\hooks\\a.mjs')
  assert.equal(extractHookScript('C:\\nodejs\\node.exe E:\\kit\\hooks\\b.mjs'), 'E:\\kit\\hooks\\b.mjs')
  assert.equal(extractHookScript('python3 script.py'), null)
})

test('layers/update & cli/rollback: reuses global pristine snapshot across kit directories and supports rollback --layer=update', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'agarmor-up-global-'))
  const prevBak = process.env.AGARMOR_BACKUP_DIR
  process.env.AGARMOR_BACKUP_DIR = join(dir, 'global-backups')
  try {
    const hostRoot = join(dir, 'host')
    mkdirSync(join(hostRoot, 'resources'), { recursive: true })
    writeFileSync(join(hostRoot, 'resources', 'app-update.yml'), ORIG_YML)

    // Kit A freezes first (populates both local state and global backup store)
    const cfgA = { hostRoot, stateDir: join(dir, 'kit-a', 'state'), freeze: { enabled: true } }
    mkdirSync(cfgA.stateDir, { recursive: true })
    assert.equal(freeze(cfgA, { apply: true }).ok, true)

    // Kit B represents a new kit directory with empty stateDir targeting the same host
    const cfgB = { hostRoot, stateDir: join(dir, 'kit-b', 'state'), freeze: { enabled: true } }
    mkdirSync(cfgB.stateDir, { recursive: true })
    const stB = updateStatus(cfgB)
    assert.equal(stB.frozen, true)
    assert.equal(stB.hasPristine, true, 'new kit directory must locate the host pristine snapshot from global store')
    assert.equal(stB.pending, 0)
    assert.ok(!stB.notes.includes('missing-pristine'))

    // Running rollback --layer=update from Kit B must cleanly unfreeze
    const rc = await runRollback(cfgB, { opts: { layer: 'update' } })
    assert.equal(rc, EXIT.OK)
    const after = readFileSync(ymlPath(cfgB), 'utf8')
    assert.ok(!after.includes(FROZEN_URL))
    assert.ok(after.includes('example.invalid'))
  } finally {
    if (prevBak === undefined) delete process.env.AGARMOR_BACKUP_DIR
    else process.env.AGARMOR_BACKUP_DIR = prevBak
    rmSync(dir, { recursive: true, force: true })
  }
})

test('layers/update: unfreeze clears read-only lock even when pristine snapshot is missing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agarmor-up-nopristine-'))
  const prevBak = process.env.AGARMOR_BACKUP_DIR
  process.env.AGARMOR_BACKUP_DIR = join(dir, 'global-backups')
  try {
    const hostRoot = join(dir, 'host')
    mkdirSync(join(hostRoot, 'resources'), { recursive: true })
    const yml = join(hostRoot, 'resources', 'app-update.yml')
    writeFileSync(yml, 'provider: generic\nurl: ' + FROZEN_URL + '\n')
    const cfg = { hostRoot, stateDir: join(dir, 'state'), freeze: { enabled: true } }
    mkdirSync(cfg.stateDir, { recursive: true })
    freeze(cfg, { apply: true }) // Already frozen, no snapshot, read-only applied
    const r = unfreeze(cfg, { apply: true })
    assert.equal(r.ok, false)
    assert.equal(r.reason, 'no-pristine')
    // Must be writable after read-only lock removal
    writeFileSync(yml, ORIG_YML)
    assert.ok(statSync(yml).size > 0)
  } finally {
    if (prevBak === undefined) delete process.env.AGARMOR_BACKUP_DIR
    else process.env.AGARMOR_BACKUP_DIR = prevBak
    rmSync(dir, { recursive: true, force: true })
  }
})

test('cli/uninstall: full uninstall plan includes the update unfreeze layer symmetrically with install', () => {
  const src = readFileSync(join('src', 'cli', 'uninstall.mjs'), 'utf8')
  assert.match(src, /import \* as update from '\.\.\/layers\/update\.mjs'/)
  assert.match(src, /update\.unfreeze\(cfg,\s*\{\s*apply:\s*true\s*\}\)/)
  assert.match(src, /const plan = \[[^\]]*'update'[^\]]*\]/)
})
