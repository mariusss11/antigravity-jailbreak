// Structured log inspector CLI: `agarmor logs [tail|list|summary]`.
import { EXIT } from '../util/args.mjs'
import { resolveLang } from '../util/i18n.mjs'
import {
  discoverLogFiles,
  followLogFiles,
  readLogEntries,
  SEVERITY_ORDER,
  summarizeLogEntries,
} from '../util/log-parser.mjs'

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function formatMtime(ms) {
  const d = new Date(ms)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

function formatEntry(entry, { explain = false } = {}) {
  const ts = entry.timestamp ? `[${entry.timestamp}]` : '[--]'
  const lvl = entry.level.toUpperCase().padEnd(5)
  const src = `[${entry.source}]`
  const tag = entry.tag ? ` [${entry.tag}]` : ''
  const msg = entry.message ? ` ${entry.message}` : ''
  const exp = explain && entry.explanation ? `  -- ${entry.explanation}` : ''
  return `${ts} ${lvl} ${src}${tag}${msg}${exp}`
}

function msg(lang) {
  if (lang === 'zh') {
    return {
      noFiles: (dir) => `未在 ${dir} 找到日志文件`,
      noEntries: '没有匹配的日志条目',
      summaryTitle: (n) => `共 ${n} 条日志`,
      byLevel: '按级别:',
      bySource: '按来源:',
      topTags: '高频标签:',
      recentErrors: '最近错误:',
      badSub: (s) => `未知子命令: ${s}（可用: tail, list, summary）`,
      badLevel: (s) => `无效的 --level: ${s}（可用: debug, info, warn, error）`,
      badTail: (s) => `无效的 --tail: ${s}（需为非负整数）`,
      following: (dir) => `正在跟踪 ${dir} 的新日志（Ctrl+C 退出）...`,
    }
  }
  return {
    noFiles: (dir) => `No log files found in ${dir}`,
    noEntries: 'No matching log entries.',
    summaryTitle: (n) => `Total entries: ${n}`,
    byLevel: 'By level:',
    bySource: 'By source:',
    topTags: 'Top tags:',
    recentErrors: 'Recent errors:',
    badSub: (s) => `Unknown logs subcommand: ${s} (expected: tail, list, summary)`,
    badLevel: (s) => `Invalid --level: ${s} (expected: debug, info, warn, error)`,
    badTail: (s) => `Invalid --tail: ${s} (expected a non-negative integer)`,
    following: (dir) => `Following logs in ${dir} (Ctrl+C to stop)...`,
  }
}

export async function run(cfg, { flags = {}, opts = {}, rest = [] } = {}) {
  const lang = resolveLang({ flagLang: opts.lang, cfgLang: cfg?.lang })
  const m = msg(lang)
  const sub = rest[0] || 'tail'
  const logDir = cfg.logDir

  if (sub === 'list') {
    const files = discoverLogFiles(logDir)
    if (flags.json) {
      console.log(JSON.stringify(files, null, 2))
      return EXIT.OK
    }
    if (files.length === 0) {
      console.log(m.noFiles(logDir))
      return EXIT.OK
    }
    for (const f of files) {
      console.log(
        `${f.source.padEnd(14)} ${f.file.padEnd(20)} ${formatBytes(f.size).padStart(9)}  ${formatMtime(f.mtimeMs)}`
      )
    }
    return EXIT.OK
  }

  if (sub === 'summary') {
    const source = opts.source || 'all'
    const since = opts.since || ''
    const entries = readLogEntries(logDir, { source, level: 'debug', since, tail: 0 })
    const summary = summarizeLogEntries(entries)
    if (flags.json) {
      console.log(JSON.stringify(summary, null, 2))
      return EXIT.OK
    }
    console.log(m.summaryTitle(summary.total))
    console.log(
      `${m.byLevel} error=${summary.byLevel.error} warn=${summary.byLevel.warn} info=${summary.byLevel.info} debug=${summary.byLevel.debug}`
    )
    const sources = Object.entries(summary.bySource)
    if (sources.length) {
      console.log(`${m.bySource} ${sources.map(([k, v]) => `${k}=${v}`).join(' ')}`)
    }
    const tags = Object.entries(summary.byTag).slice(0, 10)
    if (tags.length) {
      console.log(m.topTags)
      for (const [k, v] of tags) console.log(`  ${k.padEnd(18)} ${v}`)
    }
    if (summary.recentErrors.length) {
      console.log(m.recentErrors)
      for (const e of summary.recentErrors) {
        console.log('  ' + formatEntry(e, { explain: Boolean(flags.explain) }))
      }
    }
    return EXIT.OK
  }

  if (sub !== 'tail') {
    console.error(m.badSub(sub))
    return EXIT.FATAL
  }

  const level = String(opts.level || 'debug').toLowerCase()
  if (!(level in SEVERITY_ORDER)) {
    console.error(m.badLevel(level))
    return EXIT.FATAL
  }

  const tailRaw = opts.tail === undefined ? '100' : String(opts.tail)
  const tail = Number(tailRaw)
  if (!Number.isInteger(tail) || tail < 0) {
    console.error(m.badTail(tailRaw))
    return EXIT.FATAL
  }

  const source = opts.source || 'all'
  const grep = opts.grep || ''
  const since = opts.since || ''
  const explain = Boolean(flags.explain)
  const filterOpts = { source, level, grep, since, tail }

  const entries = readLogEntries(logDir, filterOpts)

  if (!flags.follow) {
    if (flags.json) {
      console.log(JSON.stringify(entries, null, 2))
      return EXIT.OK
    }
    if (entries.length === 0) {
      console.log(m.noEntries)
      return EXIT.OK
    }
    for (const e of entries) console.log(formatEntry(e, { explain }))
    return EXIT.OK
  }

  if (flags.json) {
    for (const e of entries) console.log(JSON.stringify(e))
  } else {
    for (const e of entries) console.log(formatEntry(e, { explain }))
    console.error(m.following(logDir))
  }

  await new Promise((resolve) => {
    let done = false
    const follower = followLogFiles(
      logDir,
      { source, level, grep, since },
      (entry) => {
        if (flags.json) console.log(JSON.stringify(entry))
        else console.log(formatEntry(entry, { explain }))
      }
    )

    const cleanup = () => {
      if (done) return
      done = true
      process.removeListener('SIGINT', cleanup)
      process.removeListener('SIGTERM', cleanup)
      follower.stop()
      resolve()
    }

    process.once('SIGINT', cleanup)
    process.once('SIGTERM', cleanup)
  })

  return EXIT.OK
}
