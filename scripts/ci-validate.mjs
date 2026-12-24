#!/usr/bin/env node
// Zero-dependency cross-platform static CI validation script.

import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadConfig } from '../src/util/paths.mjs'
import { validateConfig } from '../src/util/config-schema.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '..')

const results = []
let failures = 0

function record(ok, group, detail) {
  results.push({ ok, group, detail })
  if (!ok) failures++
}

function relPath(abs) {
  return relative(ROOT, abs).replaceAll('\\', '/')
}

function collectFiles(dir, predicate) {
  const out = []
  if (!existsSync(dir)) return out
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...collectFiles(full, predicate))
    } else if (entry.isFile() && predicate(entry.name, full)) {
      out.push(full)
    }
  }
  return out.sort()
}

function checkMjsSyntax() {
  const dirs = ['bin', 'src', 'tests']
  let count = 0
  let okCount = 0
  for (const d of dirs) {
    const files = collectFiles(join(ROOT, d), (name) => name.endsWith('.mjs'))
    for (const file of files) {
      count++
      try {
        execFileSync(process.execPath, ['--check', file], {
          cwd: ROOT,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        okCount++
      } catch (err) {
        const stderr = err.stderr ? String(err.stderr).trim() : err.message
        record(false, 'node --check', `${relPath(file)}: ${stderr}`)
      }
    }
  }
  record(okCount === count && count > 0, 'node --check', `${okCount}/${count} .mjs files passed`)
}

function checkJsonFiles() {
  const targets = [
    join(ROOT, 'package.json'),
    join(ROOT, 'agarmor.config.json'),
  ]
  const hostsDir = join(ROOT, 'profiles', 'hosts')
  if (existsSync(hostsDir)) {
    for (const entry of readdirSync(hostsDir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (!entry.isDirectory()) continue
      const profileFile = join(hostsDir, entry.name, 'profile.json')
      if (existsSync(profileFile)) targets.push(profileFile)
    }
  }

  let okCount = 0
  for (const file of targets) {
    if (!existsSync(file)) {
      record(false, 'json', `missing ${relPath(file)}`)
      continue
    }
    try {
      const raw = readFileSync(file, 'utf8')
      JSON.parse(raw)
      okCount++
    } catch (err) {
      record(false, 'json', `${relPath(file)}: ${err.message}`)
    }
  }
  record(okCount === targets.length && targets.length > 0, 'json', `${okCount}/${targets.length} JSON files valid`)
}

function checkConfigSchema() {
  try {
    const cfg = loadConfig()
    const res = validateConfig(cfg)
    if (res.ok) {
      const warnSuffix = res.warnings.length ? ` (${res.warnings.length} warning(s))` : ''
      record(true, 'config-schema', `valid${warnSuffix}`)
    } else {
      const msg = res.errors.map((e) => `${e.path || '<root>'}: ${e.message}`).join('; ')
      record(false, 'config-schema', msg)
    }
  } catch (err) {
    record(false, 'config-schema', err.message)
  }
}

function hasBash() {
  if (process.platform === 'win32') return false
  try {
    execFileSync('bash', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

function checkShellScripts() {
  const shFiles = readdirSync(ROOT, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.sh'))
    .map((e) => join(ROOT, e.name))
    .sort()

  if (shFiles.length === 0) {
    record(false, 'shell-lf', 'no *.sh files found at repo root')
    return
  }

  let lfOk = 0
  for (const file of shFiles) {
    const buf = readFileSync(file)
    if (buf.includes(0x0d) && buf.includes('\r\n')) {
      record(false, 'shell-lf', `${relPath(file)} contains CRLF (\\r\\n)`)
    } else {
      lfOk++
    }
  }
  record(lfOk === shFiles.length, 'shell-lf', `${lfOk}/${shFiles.length} root *.sh files LF-only`)

  if (!hasBash()) {
    record(true, 'bash -n', `skipped (${process.platform})`)
    return
  }

  let bashOk = 0
  for (const file of shFiles) {
    try {
      execFileSync('bash', ['-n', file], {
        cwd: ROOT,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      bashOk++
    } catch (err) {
      const stderr = err.stderr ? String(err.stderr).trim() : err.message
      record(false, 'bash -n', `${relPath(file)}: ${stderr}`)
    }
  }
  record(bashOk === shFiles.length, 'bash -n', `${bashOk}/${shFiles.length} root *.sh files passed syntax check`)
}

function checkPs1Bom() {
  const targets = ['install.ps1', 'uninstall.ps1']
  let okCount = 0
  for (const rel of targets) {
    const file = join(ROOT, rel)
    if (!existsSync(file)) {
      record(false, 'ps1-bom', `missing ${rel}`)
      continue
    }
    const buf = readFileSync(file)
    const hasBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf
    if (!hasBom) {
      record(false, 'ps1-bom', `${rel} missing UTF-8 BOM (EF BB BF)`)
    } else {
      okCount++
    }
  }
  record(okCount === targets.length, 'ps1-bom', `${okCount}/${targets.length} PS1 scripts have UTF-8 BOM`)
}

checkMjsSyntax()
checkJsonFiles()
checkConfigSchema()
checkShellScripts()
checkPs1Bom()

for (const r of results) {
  const tag = r.ok ? 'PASS' : 'FAIL'
  console.log(`${tag}  ${r.group.padEnd(14)} ${r.detail}`)
}

console.log('')
if (failures > 0) {
  console.error(`ci-validate: FAILED (${failures} failure(s))`)
  process.exit(1)
}
console.log(`ci-validate: PASSED (${results.length} check(s))`)
process.exit(0)
