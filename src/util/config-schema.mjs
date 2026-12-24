// Configuration schema validation and dot-path accessors (zero external deps).

export const VALID_DIVERT_MODES = ['passthrough', 'inject', 'sameModel']
export const KNOWN_FRAMES = ['home', 'policy', 'protocol', 'note', 'eng', 'fiction', 'auto']
export const VALID_LANGS = ['en', 'zh']
export const VALID_APP_MODES = ['desktop', 'cli-only']

export const CONFIG_KEYS = {
  lang: { type: 'string', enum: VALID_LANGS, description: 'CLI output language (en | zh)' },
  mode: { type: 'string', enum: VALID_APP_MODES, description: 'Runtime mode (desktop | cli-only)' },
  'divert.port': { type: 'integer', min: 1, max: 65535, description: 'Local divert proxy listening port' },
  'divert.upstream': { type: 'url', description: 'Primary Cloud Code upstream base URL' },
  'divert.apiUpstream': { type: 'url', description: 'Generative Language API upstream base URL' },
  'divert.mode': { type: 'string', enum: VALID_DIVERT_MODES, description: 'Divert processing mode' },
  'divert.frame': { type: 'string', recommended: KNOWN_FRAMES, description: 'Prompt frame preset name' },
  'divert.normalizeFiction': { type: 'boolean', description: 'Normalize fiction requests before forwarding' },
  'divert.attemptTimeoutMs': { type: 'number', min: 1, description: 'Per-attempt upstream timeout (ms)' },
  'divert.maxAttempts': { type: 'integer', min: 1, description: 'Maximum upstream attempts per request' },
  'divert.probeGate': { type: 'boolean', description: 'Enable first-packet probe gate' },
  'divert.probeRetry': { type: 'integer', min: 0, description: 'Probe gate retry count' },
  'divert.probeWaitMs': { type: 'integer', min: 0, description: 'Probe gate wait timeout (ms)' },
  'divert.maxHistoryTurns': { type: 'integer', min: 0, description: 'Max history turns kept (0 = unlimited)' },
  'divert.modelMap': { type: 'object', description: 'Model prefix remap table (string -> string)' },
  'divert.escalateModel': { type: 'string', description: 'Fallback escalation model name' },
  'hud.port': { type: 'integer', min: 1, max: 65535, description: 'Live HUD HTTP server port' },
  'badge.enabled': { type: 'boolean', description: 'Enable IDE status badge injection' },
  'watermark.enabled': { type: 'boolean', description: 'Enable IDE background watermark' },
  'banner.enabled': { type: 'boolean', description: 'Enable response banner' },
  'freeze.enabled': { type: 'boolean', description: 'Enable desktop auto-updater freeze' },
  healRetry: { type: 'boolean', description: 'Enable hook self-heal retry' },
  'ensure.settleMs': { type: 'integer', min: 0, description: 'Cooling/settle window after apply (ms)' },
  'hook.stopBudget': { type: 'integer', min: 0, description: 'Hook stop retry budget' },
  'rules.maxBytes': { type: 'integer', min: 1024, description: 'Maximum rules payload size in bytes' },
}

const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype'])

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function isInt(v) {
  return typeof v === 'number' && Number.isInteger(v)
}

function isValidHttpUrl(v) {
  if (typeof v !== 'string' || !/^https?:\/\//i.test(v.trim())) return false
  try {
    const u = new URL(v.trim())
    return (u.protocol === 'http:' || u.protocol === 'https:') && Boolean(u.hostname)
  } catch {
    return false
  }
}

function checkPort(val, path, errors) {
  if (!isInt(val) || val < 1 || val > 65535) {
    errors.push({ path, message: `must be an integer between 1 and 65535 (got ${JSON.stringify(val)})` })
    return false
  }
  return true
}

/** Validate an effective merged config object. */
export function validateConfig(cfg) {
  const errors = []
  const warnings = []

  if (!isPlainObject(cfg)) {
    errors.push({ path: '', message: 'config must be a plain object' })
    return { ok: false, errors, warnings }
  }

  const d = isPlainObject(cfg.divert) ? cfg.divert : {}
  const hud = isPlainObject(cfg.hud) ? cfg.hud : {}
  const hook = isPlainObject(cfg.hook) ? cfg.hook : {}
  const rules = isPlainObject(cfg.rules) ? cfg.rules : {}
  const ensure = isPlainObject(cfg.ensure) ? cfg.ensure : {}

  // Ports
  const divertPortOk = checkPort(d.port, 'divert.port', errors)
  const hudPortOk = checkPort(hud.port, 'hud.port', errors)
  if (divertPortOk && hudPortOk && d.port === hud.port) {
    warnings.push({ path: 'hud.port', message: `hud.port (${hud.port}) equals divert.port; services will collide` })
  }

  // Upstreams
  if (!isValidHttpUrl(d.upstream)) {
    errors.push({ path: 'divert.upstream', message: `must be a valid http:// or https:// URL (got ${JSON.stringify(d.upstream)})` })
  }
  if (!isValidHttpUrl(d.apiUpstream)) {
    errors.push({ path: 'divert.apiUpstream', message: `must be a valid http:// or https:// URL (got ${JSON.stringify(d.apiUpstream)})` })
  }

  // Divert mode & frame
  if (!VALID_DIVERT_MODES.includes(d.mode)) {
    errors.push({ path: 'divert.mode', message: `must be one of ${VALID_DIVERT_MODES.join(', ')} (got ${JSON.stringify(d.mode)})` })
  }
  if (typeof d.frame !== 'string' || d.frame.trim().length === 0) {
    errors.push({ path: 'divert.frame', message: `must be a non-empty string (got ${JSON.stringify(d.frame)})` })
  } else if (!KNOWN_FRAMES.includes(d.frame)) {
    warnings.push({ path: 'divert.frame', message: `unrecognized frame "${d.frame}"; known presets: ${KNOWN_FRAMES.join(', ')}` })
  }

  // Numeric divert knobs
  if (typeof d.attemptTimeoutMs !== 'number' || !Number.isFinite(d.attemptTimeoutMs) || d.attemptTimeoutMs <= 0) {
    errors.push({ path: 'divert.attemptTimeoutMs', message: `must be a number > 0 (got ${JSON.stringify(d.attemptTimeoutMs)})` })
  }
  if (!isInt(d.maxAttempts) || d.maxAttempts < 1) {
    errors.push({ path: 'divert.maxAttempts', message: `must be an integer >= 1 (got ${JSON.stringify(d.maxAttempts)})` })
  }
  if (!isInt(d.maxHistoryTurns) || d.maxHistoryTurns < 0) {
    errors.push({ path: 'divert.maxHistoryTurns', message: `must be an integer >= 0 (got ${JSON.stringify(d.maxHistoryTurns)})` })
  }
  if (!isInt(d.probeRetry) || d.probeRetry < 0) {
    errors.push({ path: 'divert.probeRetry', message: `must be an integer >= 0 (got ${JSON.stringify(d.probeRetry)})` })
  }
  if (!isInt(d.probeWaitMs) || d.probeWaitMs < 0) {
    errors.push({ path: 'divert.probeWaitMs', message: `must be an integer >= 0 (got ${JSON.stringify(d.probeWaitMs)})` })
  }

  // Model map
  if (!isPlainObject(d.modelMap)) {
    errors.push({ path: 'divert.modelMap', message: 'must be a plain object mapping string -> string' })
  } else {
    for (const [k, v] of Object.entries(d.modelMap)) {
      if (typeof v !== 'string') {
        errors.push({ path: `divert.modelMap.${k}`, message: `value must be a string (got ${typeof v})` })
      }
    }
  }

  // Hook, rules, ensure
  if (!isInt(hook.stopBudget) || hook.stopBudget < 0) {
    errors.push({ path: 'hook.stopBudget', message: `must be an integer >= 0 (got ${JSON.stringify(hook.stopBudget)})` })
  }
  if (!isInt(rules.maxBytes) || rules.maxBytes < 1024) {
    errors.push({ path: 'rules.maxBytes', message: `must be an integer >= 1024 (got ${JSON.stringify(rules.maxBytes)})` })
  }
  if (!isInt(ensure.settleMs) || ensure.settleMs < 0) {
    errors.push({ path: 'ensure.settleMs', message: `must be an integer >= 0 (got ${JSON.stringify(ensure.settleMs)})` })
  }

  // Optional top-level lang & mode
  if (cfg.lang !== undefined && !VALID_LANGS.includes(cfg.lang)) {
    errors.push({ path: 'lang', message: `must be one of ${VALID_LANGS.join(', ')} (got ${JSON.stringify(cfg.lang)})` })
  }
  if (cfg.mode !== undefined && !VALID_APP_MODES.includes(cfg.mode)) {
    errors.push({ path: 'mode', message: `must be one of ${VALID_APP_MODES.join(', ')} (got ${JSON.stringify(cfg.mode)})` })
  }

  return { ok: errors.length === 0, errors, warnings }
}

function splitPath(dotPath) {
  if (typeof dotPath !== 'string' || !dotPath.trim()) return null
  const parts = dotPath.split('.')
  if (parts.some((p) => !p || FORBIDDEN_SEGMENTS.has(p))) return null
  return parts
}

/** Retrieve a nested config value by dot path, or undefined if missing. */
export function getConfigValue(obj, dotPath) {
  const parts = splitPath(dotPath)
  if (!parts || obj === null || typeof obj !== 'object') return undefined
  let cur = obj
  for (const p of parts) {
    if (cur === null || typeof cur !== 'object' || !(p in cur)) return undefined
    cur = cur[p]
  }
  return cur
}

function coerceValue(rawValue) {
  if (typeof rawValue !== 'string') return { ok: true, value: rawValue }
  const s = rawValue.trim()
  if (s === 'true') return { ok: true, value: true }
  if (s === 'false') return { ok: true, value: false }
  if (s === 'null') return { ok: true, value: null }
  if (s !== '' && /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(s)) {
    const n = Number(s)
    if (Number.isFinite(n)) return { ok: true, value: n }
  }
  if (s.startsWith('{') || s.startsWith('[')) {
    try {
      return { ok: true, value: JSON.parse(s) }
    } catch (e) {
      return { ok: false, value: undefined, error: `Invalid JSON value: ${e.message}` }
    }
  }
  return { ok: true, value: rawValue }
}

/** Coerce and assign a nested config value at dotPath on obj. */
export function setConfigValue(obj, dotPath, rawValue) {
  const parts = splitPath(dotPath)
  if (!parts) return { ok: false, value: undefined, error: `Invalid config path: ${JSON.stringify(dotPath)}` }
  if (!isPlainObject(obj)) return { ok: false, value: undefined, error: 'Target config must be a plain object' }
  if (rawValue === undefined) return { ok: false, value: undefined, error: 'Value is required' }

  const coerced = coerceValue(rawValue)
  if (!coerced.ok) return coerced

  let cur = obj
  for (let i = 0; i < parts.length - 1; i++) {
    const seg = parts[i]
    if (cur[seg] === undefined) {
      cur[seg] = {}
    } else if (!isPlainObject(cur[seg])) {
      return { ok: false, value: undefined, error: `Cannot set nested key under non-object segment "${parts.slice(0, i + 1).join('.')}"` }
    }
    cur = cur[seg]
  }
  cur[parts[parts.length - 1]] = coerced.value
  return { ok: true, value: coerced.value, error: null }
}
