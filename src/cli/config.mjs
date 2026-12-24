// `agarmor config <show|get|set|validate>` subcommand.
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { EXIT } from '../util/args.mjs'
import { DEFAULTS, ROOT, mergeDeep } from '../util/paths.mjs'
import { stripBom, writeJson } from '../util/fs.mjs'
import { validateConfig, getConfigValue, setConfigValue } from '../util/config-schema.mjs'
import { resolveLang, createTranslator } from '../util/i18n.mjs'

const RUNTIME_KEYS = new Set([
  'stateDir', 'logDir', 'profileDir', 'assetsDir', 'backupDir', 'captureDir',
  'hostRoot', 'hostRootOverride', 'binaryPath', 'asarPath', 'asarOrigPath', 'configPath',
])

function readRawUserFile(configPath) {
  if (!existsSync(configPath)) return { ok: true, exists: false, data: {} }
  try {
    const parsed = JSON.parse(stripBom(readFileSync(configPath, 'utf8')))
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, exists: true, data: {}, error: 'Config root must be a JSON object' }
    }
    return { ok: true, exists: true, data: parsed }
  } catch (e) {
    return { ok: false, exists: true, data: {}, error: e.message }
  }
}

function stripRuntime(cfg) {
  const out = {}
  if (!cfg || typeof cfg !== 'object') return out
  for (const [k, v] of Object.entries(cfg)) {
    if (!RUNTIME_KEYS.has(k)) out[k] = v
  }
  return out
}

function loadEffective(cfg, configPath) {
  const raw = readRawUserFile(configPath)
  if (!raw.ok) return { ...raw, effective: null }
  const effective = raw.exists
    ? mergeDeep(DEFAULTS, raw.data)
    : mergeDeep(DEFAULTS, stripRuntime(cfg))
  return { ok: true, exists: raw.exists, user: raw.data, effective }
}

function formatVal(val) {
  return typeof val === 'object' && val !== null ? JSON.stringify(val) : String(val)
}

export async function run(cfg = {}, { flags = {}, opts = {}, rest = [] } = {}) {
  const configPath = cfg.configPath || join(ROOT, 'agarmor.config.json')
  const lang = resolveLang({ flagLang: opts.lang, cfg })
  const tr = createTranslator(lang)
  const sub = rest[0] || 'show'

  if (sub === 'show') {
    const loaded = loadEffective(cfg, configPath)
    if (!loaded.ok) {
      if (flags.json) console.log(JSON.stringify({ ok: false, path: configPath, error: loaded.error }, null, 2))
      else console.error(tr('config.parseFail', { path: configPath, message: loaded.error }))
      return EXIT.ACTION
    }
    console.log(JSON.stringify(loaded.effective, null, 2))
    return EXIT.OK
  }

  if (sub === 'get') {
    const key = rest[1]
    if (!key) {
      console.error(tr('config.needKey'))
      console.error(tr('config.usage'))
      return EXIT.FATAL
    }
    const loaded = loadEffective(cfg, configPath)
    if (!loaded.ok) {
      if (flags.json) console.log(JSON.stringify({ ok: false, key, found: false, error: loaded.error }, null, 2))
      else console.error(tr('config.parseFail', { path: configPath, message: loaded.error }))
      return EXIT.ACTION
    }
    const val = getConfigValue(loaded.effective, key)
    if (val === undefined) {
      if (flags.json) console.log(JSON.stringify({ ok: false, key, found: false, value: null }, null, 2))
      else console.error(tr('config.notFound', { key }))
      return EXIT.ACTION
    }
    if (flags.json) {
      console.log(JSON.stringify({ ok: true, key, found: true, value: val }, null, 2))
    } else {
      console.log(typeof val === 'object' && val !== null ? JSON.stringify(val, null, 2) : String(val))
    }
    return EXIT.OK
  }

  if (sub === 'set') {
    const key = rest[1]
    if (!key || rest.length < 3) {
      console.error(tr('config.needKeyVal'))
      return EXIT.FATAL
    }
    const rawVal = rest[2]
    const loaded = loadEffective(cfg, configPath)
    if (!loaded.ok) {
      if (flags.json) console.log(JSON.stringify({ ok: false, applied: false, path: configPath, error: loaded.error }, null, 2))
      else console.error(tr('config.parseFail', { path: configPath, message: loaded.error }))
      return EXIT.ACTION
    }

    const proposedEffective = structuredClone(loaded.effective)
    const setEff = setConfigValue(proposedEffective, key, rawVal)
    if (!setEff.ok) {
      if (flags.json) console.log(JSON.stringify({ ok: false, applied: false, key, error: setEff.error }, null, 2))
      else console.error(setEff.error)
      return EXIT.ACTION
    }

    const check = validateConfig(proposedEffective)
    if (!check.ok) {
      if (flags.json) {
        console.log(JSON.stringify({
          ok: false,
          applied: false,
          key,
          value: setEff.value,
          errors: check.errors,
          warnings: check.warnings,
        }, null, 2))
      } else {
        console.error(tr('config.validFail', { count: check.errors.length, path: configPath }))
        for (const e of check.errors) console.error(`ERR  ${e.path || '(root)'}: ${e.message}`)
      }
      return EXIT.ACTION
    }

    const nextUser = structuredClone(loaded.user || {})
    const setUsr = setConfigValue(nextUser, key, rawVal)
    if (!setUsr.ok) {
      if (flags.json) console.log(JSON.stringify({ ok: false, applied: false, key, error: setUsr.error }, null, 2))
      else console.error(setUsr.error)
      return EXIT.ACTION
    }

    if (!flags.apply) {
      if (flags.json) {
        console.log(JSON.stringify({
          ok: true,
          applied: false,
          dryRun: true,
          key,
          value: setEff.value,
          path: configPath,
          warnings: check.warnings,
        }, null, 2))
      } else {
        console.log(tr('config.dryRun', { key, value: formatVal(setEff.value), path: configPath }))
        for (const w of check.warnings) console.log(`WARN ${w.path}: ${w.message}`)
      }
      return EXIT.OK
    }

    writeJson(configPath, nextUser)
    if (flags.json) {
      console.log(JSON.stringify({
        ok: true,
        applied: true,
        dryRun: false,
        key,
        value: setEff.value,
        path: configPath,
        warnings: check.warnings,
      }, null, 2))
    } else {
      console.log(tr('config.applied', { key, value: formatVal(setEff.value), path: configPath }))
      for (const w of check.warnings) console.log(`WARN ${w.path}: ${w.message}`)
    }
    return EXIT.OK
  }

  if (sub === 'validate') {
    const loaded = loadEffective(cfg, configPath)
    if (!loaded.ok) {
      const errors = [{ path: '', message: loaded.error }]
      if (flags.json) console.log(JSON.stringify({ ok: false, path: configPath, errors, warnings: [] }, null, 2))
      else console.error(tr('config.parseFail', { path: configPath, message: loaded.error }))
      return EXIT.ACTION
    }
    const check = validateConfig(loaded.effective)
    if (flags.json) {
      console.log(JSON.stringify({ ok: check.ok, path: configPath, errors: check.errors, warnings: check.warnings }, null, 2))
      return check.ok ? EXIT.OK : EXIT.ACTION
    }
    if (check.ok) {
      console.log(tr('config.validPass', { path: configPath }))
    } else {
      console.error(tr('config.validFail', { count: check.errors.length, path: configPath }))
      for (const e of check.errors) console.error(`ERR  ${e.path || '(root)'}: ${e.message}`)
    }
    for (const w of check.warnings) console.log(`WARN ${w.path}: ${w.message}`)
    return check.ok ? EXIT.OK : EXIT.ACTION
  }

  console.error(tr('config.unknownSub', { sub }))
  console.error(tr('config.usage'))
  return EXIT.FATAL
}
