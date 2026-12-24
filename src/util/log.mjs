// Logging: local timestamps (upstream used UTC, requiring manual offset conversion).
// Level controlled by AGARMOR_LOG, defaults to info.
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 }
const cur = () => LEVELS[String(process.env.AGARMOR_LOG || 'info').toLowerCase()] ?? LEVELS.info

function stamp() {
  const d = new Date()
  const p = (n, w = 2) => String(n).padStart(w, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/** Local timestamp for log files (upstream used UTC, requiring manual offset conversion) */
export const localStamp = stamp

const emit = (level, args) => {
  if (LEVELS[level] < cur()) return
  const line = `${stamp()} ${level.toUpperCase().padEnd(5)} ${args.join(' ')}`
  if (level === 'error' || level === 'warn') console.error(line)
  else console.log(line)
}

export const log = {
  debug: (...a) => emit('debug', a),
  info: (...a) => emit('info', a),
  warn: (...a) => emit('warn', a),
  error: (...a) => emit('error', a),
  ok: (...a) => emit('info', ['OK   ', ...a]),
  raw: (...a) => console.log(...a),
}

/** Red flags: collect only; report decides how to display them */
export const reds = []
export const red = (code, detail = '') => { reds.push({ code, detail }); return reds }
