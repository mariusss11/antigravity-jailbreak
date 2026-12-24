// Zero-dependency cross-platform log parser, discovery, summary, and live follower.
import {
  closeSync,
  existsSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync,
  watch,
} from 'node:fs'
import { join } from 'node:path'

/** Registry mapping canonical source names to filenames under `cfg.logDir`. */
export const LOG_SOURCES = {
  divert: ['divert.log', 'divert.log.old'],
  watchdog: ['watchdog.log'],
  'systemd-out': ['systemd-out.log'],
  'systemd-err': ['systemd-err.log'],
  'linux-divert': ['linux-divert.log'],
  'launchd-out': ['launchd-out.log'],
  'launchd-err': ['launchd-err.log'],
  autostart: ['autostart.log'],
  'install-error': ['install-error.log'],
}

const FILE_TO_SOURCE = new Map()
for (const [source, files] of Object.entries(LOG_SOURCES)) {
  for (const file of files) FILE_TO_SOURCE.set(file.toLowerCase(), source)
}

/** Concise plain-English explanations for common AgArmor event tags. */
export const EVENT_DESCRIPTIONS = {
  EGRESS: 'Detected outbound network egress mode (proxy or direct connection).',
  'EGRESS-WARN': 'Potential egress issue detected (e.g. direct connection or risky routing).',
  LISTEN: 'Local divert proxy bound and started listening for requests.',
  SHIELD: 'Circuit-breaker shield event (tripped, suppressed retry, or manually reset).',
  'PROBE-OK': 'Health or dose-response probe completed successfully.',
  ESCALATE: 'Request escalated to a higher retry attempt or fallback model.',
  'PROMPT-BLOCKED': 'Response or request was flagged/blocked by an upstream content filter.',
  'TRIM-HISTORY': 'Conversation history was trimmed to stay within the configured turn limit.',
  REMAP: 'Requested model identifier was remapped according to divert.modelMap.',
  FATAL: 'Unrecoverable fatal error encountered.',
  UPSTREAM: 'Upstream API request failed or returned an error response.',
  WATCHDOG: 'Watchdog supervisor check or automatic proxy restart event.',
  BANNER: 'First-turn session banner injected or merged into the prompt.',
  DECONTAM: 'Response or context decontamination pass applied.',
  'ANTI-SNIPE': 'Anti-snipe request protection or timing adjustment triggered.',
}

const TAG_ALIASES = {
  LISTENING: 'LISTEN',
  'EGRESS-CHANGE': 'EGRESS',
  'SHIELD-TRIP': 'SHIELD',
  'SHIELD-RESET': 'SHIELD',
  'SHIELD-SUPPRESS': 'SHIELD',
  'UPSTREAM-ERROR': 'UPSTREAM',
}

export const SEVERITY_ORDER = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
}

const LOCAL_STAMP_RE = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})(?:\.\d+)?\s+(.*)$/
const ISO_STAMP_RE = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)\s+(.*)$/
const LEVEL_TOKENS = new Set(['DEBUG', 'INFO', 'WARN', 'WARNING', 'ERROR', 'FATAL'])
const TAG_TOKEN_RE = /^([A-Z][A-Z0-9_-]*(?:\([^)]*\))?)$/
const CRASH_TOKENS = new Set(['uncaught', 'rejection', 'uncaughtException', 'unhandledRejection'])

const ERROR_RE = /\b(?:ERROR|FATAL|UNCAUGHTEXCEPTION|UNHANDLEDREJECTION|FAIL|502)\b|(?:^|[\s:_-])(?:ERROR|FAIL)(?:$|[\s:_-])/i
const WARN_RE = /\b(?:WARN|WARNING|EGRESS-WARN|SHIELD|ESCALATE|PROMPT-BLOCKED|COOLING)\b/i
const DURATION_RE = /^(\d+)\s*(s|m|h|d)$/i
const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/
const LOCAL_DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?(?:\.(\d+))?$/

/** Look up a human-readable explanation for an event tag (handles parameterized tags and aliases). */
export function describeEvent(tag) {
  if (!tag) return ''
  const upper = String(tag).toUpperCase()
  if (EVENT_DESCRIPTIONS[upper]) return EVENT_DESCRIPTIONS[upper]
  if (TAG_ALIASES[upper]) return EVENT_DESCRIPTIONS[TAG_ALIASES[upper]] || ''
  const base = upper.replace(/\(.*\)$/, '')
  if (EVENT_DESCRIPTIONS[base]) return EVENT_DESCRIPTIONS[base]
  if (TAG_ALIASES[base]) return EVENT_DESCRIPTIONS[TAG_ALIASES[base]] || ''
  for (const key of Object.keys(EVENT_DESCRIPTIONS)) {
    if (base.startsWith(key + '-')) return EVENT_DESCRIPTIONS[key]
  }
  return ''
}

function resolveSourceForFile(fileName) {
  const mapped = FILE_TO_SOURCE.get(fileName.toLowerCase())
  if (mapped) return mapped
  if (/\.log(\.old)?$/i.test(fileName)) {
    return fileName.replace(/\.log(\.old)?$/i, '')
  }
  return null
}

/**
 * Scan `logDir` safely and return discovered log files sorted by `mtimeMs` descending.
 * Missing or unreadable directories return `[]`.
 */
export function discoverLogFiles(logDir) {
  if (!logDir || !existsSync(logDir)) return []
  let entries
  try {
    entries = readdirSync(logDir, { withFileTypes: true })
  } catch {
    return []
  }

  const found = []
  for (const ent of entries) {
    const file = ent.name
    const source = resolveSourceForFile(file)
    if (!source) continue
    const fullPath = join(logDir, file)
    let st
    try {
      st = statSync(fullPath)
    } catch {
      continue
    }
    if (!st.isFile()) continue
    found.push({
      source,
      file,
      path: fullPath,
      size: st.size,
      mtimeMs: st.mtimeMs,
    })
  }

  found.sort((a, b) => (b.mtimeMs - a.mtimeMs) || a.file.localeCompare(b.file))
  return found
}

function inferLevel(levelToken, tag, message, raw) {
  const hay = [levelToken, tag, message, raw].filter(Boolean).join(' ')
  if (levelToken === 'FATAL' || levelToken === 'ERROR' || CRASH_TOKENS.has(tag)) return 'error'
  if (ERROR_RE.test(hay)) return 'error'
  if (levelToken === 'WARN' || levelToken === 'WARNING') return 'warn'
  if (WARN_RE.test(hay)) return 'warn'
  if (levelToken === 'DEBUG' || String(tag || '').toUpperCase() === 'DEBUG') return 'debug'
  return 'info'
}

/** Parse a single raw log line into a structured entry. */
export function parseLogLine(rawLine, source = 'unknown') {
  const raw = String(rawLine ?? '').replace(/\r$/, '')
  let timestamp = null
  let rest = raw.trimStart()

  const localMatch = LOCAL_STAMP_RE.exec(rest)
  if (localMatch) {
    timestamp = `${localMatch[1]} ${localMatch[2]}`
    rest = localMatch[3]
  } else {
    const isoMatch = ISO_STAMP_RE.exec(rest)
    if (isoMatch) {
      timestamp = isoMatch[1]
      rest = isoMatch[2]
    }
  }

  let levelToken = null
  let tag = null
  let message = rest

  const firstSpace = rest.search(/\s/)
  const firstToken = firstSpace === -1 ? rest : rest.slice(0, firstSpace)
  const afterFirst = firstSpace === -1 ? '' : rest.slice(firstSpace).trimStart()

  if (LEVEL_TOKENS.has(firstToken.toUpperCase())) {
    levelToken = firstToken.toUpperCase()
    message = afterFirst
    const nextSpace = afterFirst.search(/\s/)
    const secondToken = nextSpace === -1 ? afterFirst : afterFirst.slice(0, nextSpace)
    if (secondToken && TAG_TOKEN_RE.test(secondToken) && describeEvent(secondToken)) {
      tag = secondToken
      message = nextSpace === -1 ? '' : afterFirst.slice(nextSpace).trimStart()
    } else if (levelToken === 'FATAL') {
      tag = 'FATAL'
    }
  } else if (firstToken && (TAG_TOKEN_RE.test(firstToken) || CRASH_TOKENS.has(firstToken))) {
    tag = firstToken
    message = afterFirst
  }

  const level = inferLevel(levelToken, tag, message, raw)
  const explanation = describeEvent(tag)

  return {
    timestamp,
    level,
    tag,
    message,
    explanation,
    source,
    raw,
  }
}

/** Parse a timestamp string (`YYYY-MM-DD HH:MM:SS`, `YYYY-MM-DD`, or ISO) to epoch ms, or `null`. */
export function parseTimestampMs(ts) {
  if (!ts) return null
  const s = String(ts).trim()
  const lm = LOCAL_DATETIME_RE.exec(s)
  if (lm) {
    const ms = lm[7] ? Number(lm[7].slice(0, 3).padEnd(3, '0')) : 0
    return new Date(
      Number(lm[1]),
      Number(lm[2]) - 1,
      Number(lm[3]),
      Number(lm[4]),
      Number(lm[5]),
      Number(lm[6] || 0),
      ms
    ).getTime()
  }
  const dm = DATE_ONLY_RE.exec(s)
  if (dm) {
    return new Date(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3]), 0, 0, 0, 0).getTime()
  }
  const parsed = Date.parse(s)
  return Number.isNaN(parsed) ? null : parsed
}

/** Parse a `since` filter (`10m`, `2h`, `1d`, `YYYY-MM-DD`, or timestamp) to cutoff epoch ms. */
export function parseSince(since, nowMs = Date.now()) {
  if (since === undefined || since === null || since === '') return null
  const s = String(since).trim()
  if (!s) return null
  const dur = DURATION_RE.exec(s)
  if (dur) {
    const amount = Number(dur[1])
    const unit = dur[2].toLowerCase()
    const mult = unit === 's' ? 1000 : unit === 'm' ? 60_000 : unit === 'h' ? 3_600_000 : 86_400_000
    return nowMs - amount * mult
  }
  return parseTimestampMs(s)
}

function buildGrepMatcher(grep) {
  if (!grep) return null
  const pattern = String(grep)
  if (!pattern) return null
  try {
    const re = new RegExp(pattern, 'i')
    return (entry) => re.test(entry.raw)
  } catch {
    const needle = pattern.toLowerCase()
    return (entry) => entry.raw.toLowerCase().includes(needle)
  }
}

function buildEntryFilter({ source = 'all', level = 'debug', grep = '', since = '' } = {}, nowMs = Date.now()) {
  const minSev = SEVERITY_ORDER[String(level || 'debug').toLowerCase()] ?? SEVERITY_ORDER.debug
  const grepMatch = buildGrepMatcher(grep)
  const cutoffMs = parseSince(since, nowMs)
  const wantSource = source && source !== 'all' ? String(source) : null

  return (entry) => {
    if (wantSource && entry.source !== wantSource) return false
    const sev = SEVERITY_ORDER[entry.level] ?? SEVERITY_ORDER.info
    if (sev < minSev) return false
    if (grepMatch && !grepMatch(entry)) return false
    if (cutoffMs !== null) {
      const tsMs = parseTimestampMs(entry.timestamp)
      if (tsMs === null || tsMs < cutoffMs) return false
    }
    return true
  }
}

function matchFilesForSource(files, source = 'all') {
  if (!source || source === 'all') return files
  const target = String(source)
  return files.filter((f) => f.source === target || f.file === target)
}

/**
 * Read, parse, filter, chronologically merge, and tail log entries from `logDir`.
 * Returns `[]` safely if `logDir` or matching files are missing.
 */
export function readLogEntries(
  logDir,
  { source = 'all', level = 'debug', grep = '', since = '', tail = 100 } = {}
) {
  const allFiles = discoverLogFiles(logDir)
  const files = matchFilesForSource(allFiles, source)
  if (files.length === 0) return []

  // Process oldest file first so rotated `.old` files precede active files on ties.
  files.sort((a, b) => {
    if (a.source === b.source) {
      const aOld = a.file.toLowerCase().endsWith('.old') ? 0 : 1
      const bOld = b.file.toLowerCase().endsWith('.old') ? 0 : 1
      if (aOld !== bOld) return aOld - bOld
    }
    return (a.mtimeMs - b.mtimeMs) || a.file.localeCompare(b.file)
  })

  const filterFn = buildEntryFilter({ source: 'all', level, grep, since })
  const collected = []
  let seq = 0

  for (const fileInfo of files) {
    let content
    try {
      content = readFileSync(fileInfo.path, 'utf8')
    } catch {
      continue
    }
    if (content.charCodeAt(0) === 0xfeff) content = content.slice(1)
    const lines = content.split(/\r?\n/)
    let lastTs = fileInfo.mtimeMs
    for (const line of lines) {
      if (!line || !line.trim()) continue
      const entry = parseLogLine(line, fileInfo.source)
      const parsedTs = parseTimestampMs(entry.timestamp)
      if (parsedTs !== null) lastTs = parsedTs
      if (!filterFn(entry)) continue
      collected.push({ entry, sortTs: parsedTs ?? lastTs, seq: seq++ })
    }
  }

  if (files.length > 1) {
    collected.sort((a, b) => (a.sortTs - b.sortTs) || (a.seq - b.seq))
  }

  const result = collected.map((x) => x.entry)
  const limit = tail === undefined || tail === null ? 100 : Number(tail)
  if (limit > 0 && result.length > limit) return result.slice(-limit)
  return result
}

/** Summarize parsed log entries by severity level, source, tag, and recent errors. */
export function summarizeLogEntries(entries = []) {
  const byLevel = { debug: 0, info: 0, warn: 0, error: 0 }
  const bySource = {}
  const tagCounts = {}
  const errors = []

  for (const entry of entries) {
    const lvl = entry.level in byLevel ? entry.level : 'info'
    byLevel[lvl]++
    const src = entry.source || 'unknown'
    bySource[src] = (bySource[src] || 0) + 1
    if (entry.tag) {
      tagCounts[entry.tag] = (tagCounts[entry.tag] || 0) + 1
    }
    if (lvl === 'error') errors.push(entry)
  }

  const byTag = {}
  for (const [tag, count] of Object.entries(tagCounts).sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]))) {
    byTag[tag] = count
  }

  return {
    total: entries.length,
    byLevel,
    bySource,
    byTag,
    recentErrors: errors.slice(-10),
  }
}

/**
 * Watch `logDir` for newly appended log lines across platforms using `fs.watch`
 * plus a lightweight polling fallback. Timers are `.unref()`'d so callers never
 * hang solely because of the follower; `stop()` closes all watchers and timers.
 */
export function followLogFiles(logDir, opts = {}, onEntry = () => {}) {
  const {
    source = 'all',
    level = 'debug',
    grep = '',
    since = '',
    pollMs = 250,
    fromStart = false,
  } = opts

  const filterFn = buildEntryFilter({ source: 'all', level, grep, since })
  const tracked = new Map() // path -> { offset, remainder, source }
  let stopped = false
  let dirWatcher = null
  let timer = null

  function seedFiles(initial) {
    const files = matchFilesForSource(discoverLogFiles(logDir), source)
    for (const f of files) {
      if (tracked.has(f.path)) continue
      tracked.set(f.path, {
        offset: initial && !fromStart ? f.size : 0,
        remainder: '',
        source: f.source,
      })
    }
  }

  function readAppended(filePath, state) {
    let st
    try {
      st = statSync(filePath)
    } catch {
      return
    }
    if (st.size < state.offset) {
      state.offset = 0
      state.remainder = ''
    }
    if (st.size === state.offset) return

    const toRead = st.size - state.offset
    const buf = Buffer.allocUnsafe(toRead)
    let fd = null
    let bytesRead = 0
    try {
      fd = openSync(filePath, 'r')
      bytesRead = readSync(fd, buf, 0, toRead, state.offset)
    } catch {
      return
    } finally {
      if (fd !== null) {
        try { closeSync(fd) } catch {}
      }
    }
    if (bytesRead <= 0) return

    state.offset += bytesRead
    const chunk = state.remainder + buf.subarray(0, bytesRead).toString('utf8')
    const parts = chunk.split(/\r?\n/)
    state.remainder = parts.pop() ?? ''

    for (const line of parts) {
      if (stopped) return
      if (!line || !line.trim()) continue
      const entry = parseLogLine(line, state.source)
      if (filterFn(entry)) onEntry(entry)
    }
  }

  function ensureDirWatcher() {
    if (stopped || dirWatcher || !logDir || !existsSync(logDir)) return
    try {
      const w = watch(logDir, { persistent: false }, () => {
        if (!stopped) scanOnce()
      })
      w.on('error', () => {
        try { w.close() } catch {}
        if (dirWatcher === w) dirWatcher = null
      })
      dirWatcher = w
    } catch {
      dirWatcher = null
    }
  }

  function scanOnce() {
    if (stopped) return
    ensureDirWatcher()
    seedFiles(false)
    for (const [filePath, state] of tracked.entries()) {
      if (stopped) return
      readAppended(filePath, state)
    }
  }

  seedFiles(true)
  ensureDirWatcher()

  timer = setInterval(scanOnce, Math.max(50, Number(pollMs) || 250))
  if (typeof timer.unref === 'function') timer.unref()

  return {
    stop() {
      if (stopped) return
      stopped = true
      if (timer) {
        clearInterval(timer)
        timer = null
      }
      if (dirWatcher) {
        try { dirWatcher.close() } catch {}
        dirWatcher = null
      }
    },
  }
}
