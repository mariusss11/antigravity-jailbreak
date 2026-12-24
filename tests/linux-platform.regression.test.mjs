// Regression suite: Linux platform constants, host discovery, GNOME/ALL_PROXY egress, ss -ltnp & LF scripts
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { IS_WIN, IS_MAC, IS_LINUX, IS_POSIX } from '../src/util/platform.mjs'
import { linuxCommonRoots } from '../src/util/hostfind.mjs'
import { parseGnomeProxy, resolveEgress } from '../src/layers/egress.mjs'
import { parseLinuxListening } from '../src/probe/alive.mjs'

test('platform: IS_LINUX and IS_POSIX match process.platform consistently', () => {
  assert.equal(IS_LINUX, process.platform === 'linux')
  assert.equal(IS_POSIX, !IS_WIN)
  assert.equal([IS_WIN, IS_MAC, IS_LINUX].filter(Boolean).length <= 1, true)
})

test('hostfind: linuxCommonRoots includes standard desktop and user install directories', () => {
  const roots = linuxCommonRoots('/home/tester')
  assert.ok(roots.includes('/opt/Antigravity'))
  assert.ok(roots.includes('/usr/share/antigravity'))
  assert.ok(roots.some((r) => r.replace(/\\/g, '/').includes('/home/tester/.local/share/antigravity')))
})

test('egress: parseGnomeProxy returns HTTP proxy only in manual mode', () => {
  assert.deepEqual(parseGnomeProxy("'manual'", "'127.0.0.1'", '7890'), { kind: 'http', url: 'http://127.0.0.1:7890' })
  assert.equal(parseGnomeProxy("'none'", "'127.0.0.1'", '7890'), null)
  assert.equal(parseGnomeProxy("'auto'", "'127.0.0.1'", '7890'), null)
  assert.equal(parseGnomeProxy("'manual'", "''", '0'), null)
})

test('egress: resolveEgress supports HTTP/HTTPS ALL_PROXY and falls back to direct on socks', () => {
  const r1 = resolveEgress({ divert: {} }, { ALL_PROXY: 'http://127.0.0.1:7897' }, { run: () => '' })
  assert.equal(r1.kind, 'http')
  assert.equal(r1.url, 'http://127.0.0.1:7897')
  assert.equal(r1.why, 'env')

  const r2 = resolveEgress({ divert: {} }, { ALL_PROXY: 'socks5://127.0.0.1:7891' }, { run: () => '' })
  assert.equal(r2.kind, 'direct')
})

test('linux scripts: .gitattributes locks *.sh to LF and scripts cover --cli-only / systemd / nohup', () => {
  const attrs = readFileSync('.gitattributes', 'utf8')
  assert.match(attrs, /^\*\.sh\s+text\s+eol=lf$/m, '.gitattributes must lock *.sh to LF')
  for (const name of ['install-linux.sh', 'uninstall-linux.sh']) {
    const raw = readFileSync(name, 'utf8')
    assert.ok(raw.startsWith('#!/usr/bin/env bash\n'), `${name} must start with LF shebang`)
    assert.equal(raw.includes('\r'), false, `${name} must not contain CRLF`)
  }
  const inst = readFileSync('install-linux.sh', 'utf8')
  assert.match(inst, /--cli-only/)
  assert.match(inst, /systemd\/user/)
  assert.match(inst, /nohup/)
  assert.match(inst, /__agarmor_alive/)
})

test('probe/alive: parseLinuxListening parses ss -ltnp output exactly without port substring collisions', () => {
  const sample = [
    'State   Recv-Q  Send-Q   Local Address:Port   Peer Address:Port  Process',
    'LISTEN  0       511          127.0.0.1:50100       0.0.0.0:*      users:(("node",pid=4321,fd=20))',
    'LISTEN  0       128              [::1]:5010           [::]:*      users:(("node",pid=9876,fd=18))',
  ].join('\n')
  assert.equal(parseLinuxListening(sample, 50100).pid, 4321)
  assert.equal(parseLinuxListening(sample, 5010).pid, 9876)
  assert.equal(parseLinuxListening(sample, 501).listening, false, ':501 must not substring-match :5010/:50100')
})
