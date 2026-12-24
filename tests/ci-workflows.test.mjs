import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')

function readWorkflow(name) {
  const p = join(ROOT, '.github', 'workflows', name)
  assert.ok(existsSync(p), `missing workflow file: ${name}`)
  return readFileSync(p, 'utf8')
}

test('ci-test-matrix.yml exists with expected triggers, OS matrix, Node versions, and steps', () => {
  const yml = readWorkflow('ci-test-matrix.yml')
  for (const needle of [
    'push:',
    'pull_request:',
    'branches: [main]',
    'workflow_dispatch:',
    'fail-fast: false',
    'ubuntu-latest',
    'windows-latest',
    'macos-latest',
    'node-version: [20, 22]',
    'actions/checkout@v4',
    'actions/setup-node@v4',
    'npm test',
    'npm run selftest',
    'node bin/agarmor.mjs config validate',
    'node bin/agarmor.mjs doctor --cli-only',
  ]) {
    assert.ok(yml.includes(needle), `ci-test-matrix.yml missing: ${needle}`)
  }
})

test('ci-validate.yml exists with static-checks and powershell-syntax jobs', () => {
  const yml = readWorkflow('ci-validate.yml')
  for (const needle of [
    'push:',
    'pull_request:',
    'branches: [main]',
    'workflow_dispatch:',
    'static-checks:',
    'ubuntu-latest',
    'node-version: 22',
    'node scripts/ci-validate.mjs',
    'npm test',
    'git status --porcelain',
    'powershell-syntax:',
    'windows-latest',
    '[System.Management.Automation.Language.Parser]::ParseFile',
    'install.ps1',
    'uninstall.ps1',
    'verify.ps1',
    'start-proxy.ps1',
    'scripts/stop-host.ps1',
    'scripts/build-dist.ps1',
  ]) {
    assert.ok(yml.includes(needle), `ci-validate.yml missing: ${needle}`)
  }
})

test('ci-upstream-sync.yml exists with schedule, read-only permissions, and summary report', () => {
  const yml = readWorkflow('ci-upstream-sync.yml')
  for (const needle of [
    'schedule:',
    "cron: '0 9 * * 1'",
    'workflow_dispatch:',
    'contents: read',
    'check-upstream:',
    'ubuntu-latest',
    'fetch-depth: 0',
    'https://github.com/Minglink/Antigravity-compat-mode.git',
    'upstream/main',
    'profiles/hosts',
    'GITHUB_STEP_SUMMARY',
  ]) {
    assert.ok(yml.includes(needle), `ci-upstream-sync.yml missing: ${needle}`)
  }
})

test('scripts/ci-validate.mjs runs and exits 0', () => {
  const out = execFileSync(process.execPath, [join(ROOT, 'scripts', 'ci-validate.mjs')], {
    cwd: ROOT,
    encoding: 'utf8',
  })
  assert.match(out, /ci-validate: PASSED/)
})
