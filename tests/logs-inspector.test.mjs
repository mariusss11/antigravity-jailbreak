// Tests for structured log parser, live follower, and `agarmor logs` CLI.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  appendFileSync,
  mkdtempSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  discoverLogFiles,
  EVENT_DESCRIPTIONS,
  followLogFiles,
  LOG_SOURCES,
  parseLogLine,
  readLogEntries,
  summarizeLogEntries,
} from '../src/util/log-parser.mjs'
import { run as runLogsCli } from '../src/cli/logs.mjs'
import { EXIT, FLAGS, OPTS, parseArgs, USAGE } from '../src/util/args.mjs'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const BIN = join(ROOT, 'bin', 'agarmor.mjs')

function makeTempDir() {
  return mkdtempSync(join(tmpdir(), 'agarmor-logs-test-'))
}

function fmtLocal(date) {
  const p = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`
}

async function waitFor(pred, timeoutMs = 3000) {
  const start = Date.now()
  while (Date.now() - start < timeoutMs) {
    if (pred()) return true
    await new Promise((r) => setTimeout(r, 25))
  }
  return pred()
}

test('LOG_SOURCES and EVENT_DESCRIPTIONS expose required registries', () => {
  for (const name of [
    'divert',
    'watchdog',
    'systemd-out',
    'systemd-err',
    'linux-divert',
    'launchd-out',
    'launchd-err',
    'autostart',
    'install-error',
  ]) {
    assert.ok(name in LOG_SOURCES, `missing LOG_SOURCES.${name}`)
  }
  assert.ok(LOG_SOURCES.divert.includes('divert.log'))
  assert.ok(LOG_SOURCES.divert.includes('divert.log.old'))

  for (const tag of [
    'EGRESS',
    'EGRESS-WARN',
    'LISTEN',
    'SHIELD',
    'PROBE-OK',
    'ESCALATE',
    'PROMPT-BLOCKED',
    'TRIM-HISTORY',
    'REMAP',
    'FATAL',
    'UPSTREAM',
    'WATCHDOG',
    'BANNER',
    'DECONTAM',
    'ANTI-SNIPE',
  ]) {
    assert.ok(EVENT_DESCRIPTIONS[tag], `missing EVENT_DESCRIPTIONS.${tag}`)
  }
})

test('discoverLogFiles handles missing dir, rotated divert.log.old, custom .log, and mtime sorting', () => {
  const dir = makeTempDir()
  try {
    assert.deepEqual(discoverLogFiles(join(dir, 'does-not-exist')), [])

    const fOld = join(dir, 'divert.log.old')
    const fDiv = join(dir, 'divert.log')
    const fWd = join(dir, 'watchdog.log')
    const fCustom = join(dir, 'custom-crash.log')
    const fIgnored = join(dir, 'outbound-last.json')

    writeFileSync(fOld, 'old\n')
    writeFileSync(fDiv, 'new divert\n')
    writeFileSync(fWd, 'watchdog\n')
    writeFileSync(fCustom, 'crash\n')
    writeFileSync(fIgnored, '{}')

    utimesSync(fOld, new Date(1_700_000_000_000), new Date(1_700_000_000_000))
    utimesSync(fWd, new Date(1_700_000_020_000), new Date(1_700_000_020_000))
    utimesSync(fCustom, new Date(1_700_000_030_000), new Date(1_700_000_030_000))
    utimesSync(fDiv, new Date(1_700_000_050_000), new Date(1_700_000_050_000))

    const files = discoverLogFiles(dir)
    assert.equal(files.length, 4)
    assert.deepEqual(files.map((f) => f.file), [
      'divert.log',
      'custom-crash.log',
      'watchdog.log',
      'divert.log.old',
    ])
    assert.equal(files[0].source, 'divert')
    assert.equal(files[1].source, 'custom-crash')
    assert.equal(files[2].source, 'watchdog')
    assert.equal(files[3].source, 'divert')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('parseLogLine parses localStamp, ISO, plain lines, infers levels, and explains tags', () => {
  const e1 = parseLogLine('2026-12-24 10:00:01 LISTENING 50100\r', 'divert')
  assert.equal(e1.timestamp, '2026-12-24 10:00:01')
  assert.equal(e1.level, 'info')
  assert.equal(e1.tag, 'LISTENING')
  assert.equal(e1.message, '50100')
  assert.equal(e1.explanation, EVENT_DESCRIPTIONS.LISTEN)
  assert.equal(e1.source, 'divert')
  assert.equal(e1.raw.endsWith('\r'), false)

  const e2 = parseLogLine('2026-12-24 10:00:02 WARN  EGRESS-WARN direct connection', 'divert')
  assert.equal(e2.level, 'warn')
  assert.equal(e2.tag, 'EGRESS-WARN')
  assert.equal(e2.explanation, EVENT_DESCRIPTIONS['EGRESS-WARN'])

  const e3 = parseLogLine('2026-12-24 10:00:03 ESCALATE(thin) attempt=1 -> 2', 'divert')
  assert.equal(e3.level, 'warn')
  assert.equal(e3.tag, 'ESCALATE(thin)')
  assert.equal(e3.explanation, EVENT_DESCRIPTIONS.ESCALATE)

  const e4 = parseLogLine('2026-12-24 10:00:04 UPSTREAM-ERROR 502 bad gateway', 'divert')
  assert.equal(e4.level, 'error')
  assert.equal(e4.tag, 'UPSTREAM-ERROR')
  assert.equal(e4.explanation, EVENT_DESCRIPTIONS.UPSTREAM)

  const e5 = parseLogLine('2026-12-24 10:00:05 DEBUG cache warm', 'divert')
  assert.equal(e5.level, 'debug')
  assert.equal(e5.message, 'cache warm')

  const e6 = parseLogLine('2026-12-24T10:00:06.123Z uncaughtException: boom', 'crash')
  assert.equal(e6.timestamp, '2026-12-24T10:00:06.123Z')
  assert.equal(e6.level, 'error')

  const e7 = parseLogLine('2026-12-24 10:00:07 INFO PROMPT-BLOCKED filtered', 'divert')
  assert.equal(e7.level, 'warn')
  assert.equal(e7.tag, 'PROMPT-BLOCKED')

  const e8 = parseLogLine('plain line with FAIL status', 'autostart')
  assert.equal(e8.timestamp, null)
  assert.equal(e8.level, 'error')

  const e9 = parseLogLine('2026-12-24 10:00:08 INFO unhandledRejection in worker', 'systemd-err')
  assert.equal(e9.level, 'error')

  const e10 = parseLogLine('2026-12-24 10:00:09 INFO FATAL crash', 'install-error')
  assert.equal(e10.level, 'error')
  assert.equal(e10.tag, 'FATAL')

  const e11 = parseLogLine('2026-12-24 10:00:10 SHIELD-TRIP kind=safety cooling=30s', 'divert')
  assert.equal(e11.level, 'warn')
  assert.equal(e11.explanation, EVENT_DESCRIPTIONS.SHIELD)

  const e12 = parseLogLine('2026-12-24 10:00:11 INFO no rejection detected', 'divert')
  assert.equal(e12.level, 'info')

  const e13 = parseLogLine('2026-12-24T10:00:12.000Z uncaught Error: bad', 'divert-crash')
  assert.equal(e13.level, 'error')
  assert.equal(e13.tag, 'uncaught')
})

test('readLogEntries supports source, rotated logs, level, grep, since, chronological merge, and tail', () => {
  const dir = makeTempDir()
  try {
    assert.deepEqual(readLogEntries(join(dir, 'missing')), [])

    const now = Date.now()
    const t2d = fmtLocal(new Date(now - 2 * 86_400_000))
    const t3h = fmtLocal(new Date(now - 3 * 3_600_000))
    const t30m = fmtLocal(new Date(now - 30 * 60_000))
    const t5m = fmtLocal(new Date(now - 5 * 60_000))
    const t2m = fmtLocal(new Date(now - 2 * 60_000))
    const t1m = fmtLocal(new Date(now - 1 * 60_000))

    writeFileSync(
      join(dir, 'divert.log.old'),
      `${t2d} LISTENING 50100\n${t3h} EGRESS-WARN direct mode\n`
    )
    writeFileSync(
      join(dir, 'divert.log'),
      `${t30m} DEBUG polling tick\n${t5m} SHIELD-TRIP cooling=15s\n${t1m} UPSTREAM-ERROR 502 gateway\n`
    )
    writeFileSync(
      join(dir, 'watchdog.log'),
      `${t2m} WATCHDOG alive\n`
    )

    // Merging all sorts chronologically across files.
    const all = readLogEntries(dir, { source: 'all', level: 'debug', tail: 0 })
    assert.equal(all.length, 6)
    assert.equal(all[0].tag, 'LISTENING')
    assert.equal(all[4].source, 'watchdog')
    assert.equal(all[5].tag, 'UPSTREAM-ERROR')

    // Source=divert includes divert.log.old + divert.log.
    const divOnly = readLogEntries(dir, { source: 'divert', tail: 0 })
    assert.equal(divOnly.length, 5)
    assert.ok(divOnly.every((e) => e.source === 'divert'))

    // Level filtering.
    const warns = readLogEntries(dir, { level: 'warn', tail: 0 })
    assert.deepEqual(warns.map((e) => e.level), ['warn', 'warn', 'error'])

    const errs = readLogEntries(dir, { level: 'error', tail: 0 })
    assert.equal(errs.length, 1)
    assert.equal(errs[0].tag, 'UPSTREAM-ERROR')

    // Grep regex and invalid-regex substring fallback.
    const byRegex = readLogEntries(dir, { grep: 'shield|watchdog', tail: 0 })
    assert.equal(byRegex.length, 2)
    const byBadRegex = readLogEntries(dir, { grep: '[unclosed', tail: 0 })
    assert.equal(byBadRegex.length, 0)

    // Relative since durations.
    const since10m = readLogEntries(dir, { since: '10m', tail: 0 })
    assert.equal(since10m.length, 3)
    const since2h = readLogEntries(dir, { since: '2h', tail: 0 })
    assert.equal(since2h.length, 4)
    const since1d = readLogEntries(dir, { since: '1d', tail: 0 })
    assert.equal(since1d.length, 5)

    // Date-only since prefix.
    const today = fmtLocal(new Date(now)).slice(0, 10)
    const sinceToday = readLogEntries(dir, { since: today, tail: 0 })
    assert.ok(sinceToday.every((e) => e.timestamp >= today))

    // Tail limit.
    const lastTwo = readLogEntries(dir, { tail: 2 })
    assert.equal(lastTwo.length, 2)
    assert.equal(lastTwo[0].source, 'watchdog')
    assert.equal(lastTwo[1].tag, 'UPSTREAM-ERROR')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('summarizeLogEntries aggregates counts by level, source, tag, and recentErrors', () => {
  const entries = [
    parseLogLine('2026-12-24 10:00:01 DEBUG tick', 'divert'),
    parseLogLine('2026-12-24 10:00:02 LISTENING 50100', 'divert'),
    parseLogLine('2026-12-24 10:00:03 SHIELD-TRIP cooling=10s', 'divert'),
    parseLogLine('2026-12-24 10:00:04 UPSTREAM-ERROR 502 first', 'divert'),
    parseLogLine('2026-12-24 10:00:05 WATCHDOG ok', 'watchdog'),
    parseLogLine('2026-12-24 10:00:06 FATAL second', 'install-error'),
  ]
  const sum = summarizeLogEntries(entries)
  assert.equal(sum.total, 6)
  assert.deepEqual(sum.byLevel, { debug: 1, info: 2, warn: 1, error: 2 })
  assert.deepEqual(sum.bySource, { divert: 4, watchdog: 1, 'install-error': 1 })
  assert.equal(sum.byTag.LISTENING, 1)
  assert.equal(sum.byTag['SHIELD-TRIP'], 1)
  assert.equal(sum.recentErrors.length, 2)
  assert.equal(sum.recentErrors[1].tag, 'FATAL')
})

test('followLogFiles emits newly appended lines, handles partial chunks and truncation, and stops cleanly', async () => {
  const dir = makeTempDir()
  const logFile = join(dir, 'divert.log')
  writeFileSync(logFile, '2026-12-24 10:00:00 LISTENING 50100\n')

  const received = []
  const follower = followLogFiles(
    dir,
    { source: 'divert', level: 'info', pollMs: 50 },
    (entry) => received.push(entry)
  )

  try {
    // Write a partial chunk first; should not emit until newline arrives.
    appendFileSync(logFile, '2026-12-24 10:00:01 DEBUG ignored\n2026-12-24 10:00:02 PROBE-OK ')
    await new Promise((r) => setTimeout(r, 120))
    assert.equal(received.length, 0)

    appendFileSync(logFile, 'latency=12ms\n')
    assert.equal(await waitFor(() => received.length === 1), true)
    assert.equal(received[0].tag, 'PROBE-OK')
    assert.equal(received[0].message, 'latency=12ms')

    // Simulate rotation/truncation.
    writeFileSync(logFile, '2026-12-24 10:00:03 UPSTREAM-ERROR 502 after-rotate\n')
    assert.equal(await waitFor(() => received.length === 2), true)
    assert.equal(received[1].level, 'error')
    assert.equal(received[1].tag, 'UPSTREAM-ERROR')

    // Stop cleanly and verify idempotency and no further emissions.
    follower.stop()
    follower.stop()
    appendFileSync(logFile, '2026-12-24 10:00:04 EGRESS-WARN after-stop\n')
    await new Promise((r) => setTimeout(r, 120))
    assert.equal(received.length, 2)
  } finally {
    follower.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('CLI args registry includes logs flags, opts, and English usage line', () => {
  assert.ok(FLAGS.has('follow'))
  assert.ok(FLAGS.has('explain'))
  for (const opt of ['tail', 'level', 'grep', 'source', 'since']) {
    assert.ok(OPTS.has(opt), `missing OPTS.${opt}`)
  }
  assert.match(USAGE, /logs\s+\[list\|tail\|summary\]/)

  const parsed = parseArgs(['logs', 'tail', '--source=divert', '--tail=25', '--level=warn', '--grep=502', '--since=1h', '--explain', '--follow', '--json'])
  assert.deepEqual(parsed.rest, ['logs', 'tail'])
  assert.equal(parsed.flags.explain, true)
  assert.equal(parsed.flags.follow, true)
  assert.equal(parsed.flags.json, true)
  assert.equal(parsed.opts.source, 'divert')
  assert.equal(parsed.opts.tail, '25')
  assert.equal(parsed.opts.level, 'warn')
  assert.equal(parsed.opts.grep, '502')
  assert.equal(parsed.opts.since, '1h')
})

test('src/cli/logs.mjs handles list, tail (--explain/--json), summary, and bad inputs', async () => {
  const dir = makeTempDir()
  const origLog = console.log
  const origErr = console.error
  const out = []
  const err = []
  console.log = (...a) => out.push(a.join(' '))
  console.error = (...a) => err.push(a.join(' '))

  try {
    writeFileSync(
      join(dir, 'divert.log'),
      [
        '2026-12-24 10:00:01 LISTENING 50100',
        '2026-12-24 10:00:02 SHIELD-TRIP cooling=10s',
        '2026-12-24 10:00:03 UPSTREAM-ERROR 502 fail',
      ].join('\n') + '\n'
    )
    const cfg = { logDir: dir, lang: 'en' }

    assert.equal(await runLogsCli(cfg, { flags: { json: true }, opts: {}, rest: ['list'] }), EXIT.OK)
    const listJson = JSON.parse(out.join('\n'))
    assert.equal(listJson.length, 1)
    assert.equal(listJson[0].source, 'divert')

    out.length = 0
    assert.equal(await runLogsCli(cfg, { flags: { json: true }, opts: { level: 'warn' }, rest: [] }), EXIT.OK)
    const tailJson = JSON.parse(out.join('\n'))
    assert.equal(tailJson.length, 2)
    assert.equal(tailJson[0].tag, 'SHIELD-TRIP')
    assert.equal(tailJson[1].level, 'error')

    out.length = 0
    assert.equal(await runLogsCli(cfg, { flags: { explain: true }, opts: { level: 'error' }, rest: ['tail'] }), EXIT.OK)
    assert.match(out[0], /UPSTREAM-ERROR/)
    assert.match(out[0], /Upstream API request failed/)

    out.length = 0
    assert.equal(await runLogsCli(cfg, { flags: { json: true }, opts: {}, rest: ['summary'] }), EXIT.OK)
    const sumJson = JSON.parse(out.join('\n'))
    assert.equal(sumJson.total, 3)
    assert.equal(sumJson.byLevel.error, 1)
    assert.equal(sumJson.byLevel.warn, 1)
    assert.equal(sumJson.byLevel.info, 1)

    assert.equal(await runLogsCli(cfg, { flags: {}, opts: {}, rest: ['nope'] }), EXIT.FATAL)
    assert.equal(await runLogsCli(cfg, { flags: {}, opts: { level: 'bogus' }, rest: ['tail'] }), EXIT.FATAL)
    assert.equal(await runLogsCli(cfg, { flags: {}, opts: { tail: '-1' }, rest: ['tail'] }), EXIT.FATAL)
    assert.ok(err.length >= 3)
  } finally {
    console.log = origLog
    console.error = origErr
    rmSync(dir, { recursive: true, force: true })
  }
})

test('bin/agarmor.mjs routes logs list|tail|summary --json end-to-end', () => {
  const listOut = execFileSync(process.execPath, [BIN, 'logs', 'list', '--json'], { encoding: 'utf8' })
  assert.ok(Array.isArray(JSON.parse(listOut)))

  const tailOut = execFileSync(process.execPath, [BIN, 'logs', 'tail', '--json', '--tail=5'], { encoding: 'utf8' })
  assert.ok(Array.isArray(JSON.parse(tailOut)))

  const sumOut = execFileSync(process.execPath, [BIN, 'logs', 'summary', '--json'], { encoding: 'utf8' })
  const sum = JSON.parse(sumOut)
  assert.equal(typeof sum.total, 'number')
  assert.ok(sum.byLevel && typeof sum.byLevel.error === 'number')
})
