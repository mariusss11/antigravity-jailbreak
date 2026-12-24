// Updater freeze: point app-update.yml to 127.0.0.1:1 so auto-updates fail and patches are not overwritten.
//
// Three hard-won rules preserved from the reference package:
//  1) Create PRISTINE only once — re-freezing sees an already frozen yml and would corrupt the backup, preventing unfreeze.
//  2) Clear read-only flag before writing (set by the previous freeze).
//  3) Read back after writing to verify; report a fake freeze immediately.
import { cpSync, existsSync, rmSync, unlinkSync, chmodSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { atomicWrite, copyAtomic, readText, sha256 } from '../util/fs.mjs'
import { globalBackupDir } from '../state/backups.mjs'
import { log } from '../util/log.mjs'
import { IS_MAC, IS_WIN, IS_LINUX, HOME } from '../util/platform.mjs'

export const FROZEN_URL = 'http://127.0.0.1:1/manifest/'
const FROZEN_RE = /^url:\s*http:\/\/127\.0\.0\.1/m
const UPDATE_DOMAIN = 'antigravity-hub-auto-updater-974169037036.us-central1.run.app'
const HOSTS_MARK = '# AG-ARMOR freeze'

/** app-update.yml: under resources/ on Windows, Resources/ on macOS; probe both casings */
export const ymlPath = (cfg) => {
  const cands = IS_MAC
    ? [join(cfg.hostRoot || '', 'Resources', 'app-update.yml'), join(cfg.hostRoot || '', 'resources', 'app-update.yml')]
    : [join(cfg.hostRoot || '', 'resources', 'app-update.yml')]
  return cands.find((p) => existsSync(p)) || cands[0]
}
const pristinePath = (cfg) => join(cfg.stateDir, 'update-freeze-PRISTINE', 'app-update.yml.orig')
/** User-level global snapshot: allows recovering the pristine app-update.yml across versioned directory installs/uninstalls */
export const globalPristinePath = (cfg) => join(
  globalBackupDir(),
  'update-pristine',
  sha256(Buffer.from(ymlPath(cfg).toLowerCase())).slice(0, 16) + '.yml.orig',
)
const siblingPristinePath = (cfg) => ymlPath(cfg) + '.armor-orig'

function findPristine(cfg) {
  for (const p of [pristinePath(cfg), globalPristinePath(cfg), siblingPristinePath(cfg)]) {
    if (!existsSync(p)) continue
    try {
      if (!FROZEN_RE.test(readText(p))) return p
    } catch {}
  }
  return null
}
const pendingDir = (cfg) => IS_MAC
  ? join(HOME, 'Library', 'Caches', 'com.google.antigravity.ShipIt', 'pending')
  : IS_LINUX
    ? join(process.env.XDG_CACHE_HOME || join(HOME, '.cache'), 'antigravity-updater', 'pending')
    : join(process.env.LOCALAPPDATA || '', 'antigravity-updater', 'pending')
const hostsPath = () => (!IS_WIN) ? '/etc/hosts' : join(process.env.WINDIR || 'C:\\Windows', 'System32', 'drivers', 'etc', 'hosts')

export function status(cfg) {
  const p = ymlPath(cfg)
  if (!existsSync(p)) return { layer: 'update', pending: 0, frozen: null, notes: ['yml-missing'] }
  const t = readText(p)
  const frozen = FROZEN_RE.test(t)
  const hasPristine = Boolean(findPristine(cfg))
  const want = cfg.freeze?.enabled !== false
  const notes = []
  if (frozen) notes.push('frozen')
  if (!frozen && want) notes.push('should-freeze')
  if (frozen && !hasPristine) notes.push('missing-pristine')
  return { layer: 'update', pending: FROZEN_RE.test(t) === Boolean(want) ? (hasPristine || !want ? 0 : 1) : 1, frozen, hasPristine, notes }
}

function setReadonly(p, ro) {
  if (!IS_WIN) {
    try { chmodSync(p, ro ? 0o444 : 0o644); return true } catch { return false }
  }
  try {
    // Windows: toggle attribute (Node has no chmod read-only semantic; must use attrib)
    execFileSync('attrib', [ro ? '+R' : '-R', p], { stdio: 'ignore', windowsHide: true })
    return true
  } catch { return false }
}

export function freeze(cfg, { apply = false, withHosts = false, withAcl = false } = {}) {
  const p = ymlPath(cfg)
  if (!existsSync(p)) { log.error('update: app-update.yml not found'); return { ok: false, reason: 'yml-missing' } }

  setReadonly(p, false)
  const orig = readText(p)
  const alreadyFrozen = FROZEN_RE.test(orig)

  // PRISTINE: create only when unfrozen and no snapshot exists yet; never overwrite once created.
  // Also copy into the user-level global backup store for reuse across directory upgrades.
  const pr = pristinePath(cfg)
  const gpr = globalPristinePath(cfg)
  const found = findPristine(cfg)
  if (!found) {
    if (alreadyFrozen) log.warn('update: yml is already frozen; cannot determine original content, skipping PRISTINE creation')
    else {
      log.info('update: creating pristine snapshot ' + pr)
      if (apply) {
        copyAtomic(p, pr)
        try { copyAtomic(p, gpr) } catch {}
      }
    }
  } else {
    if (apply && !existsSync(pr)) { try { copyAtomic(found, pr) } catch {} }
    if (apply && !existsSync(gpr)) { try { copyAtomic(found, gpr) } catch {} }
    log.info('update: pristine snapshot already exists (authoritative unfreeze source unchanged)')
  }

  const next = orig.replace(/^url:.*$/m, 'url: ' + FROZEN_URL)
  const finalText = next === orig && !/^url:/m.test(orig) ? orig.trimEnd() + '\nurl: ' + FROZEN_URL + '\n' : next
  log.info('update: freeze target url=' + FROZEN_URL)
  if (!apply) return { ok: true, planned: true }

  atomicWrite(p, finalText)
  const back = readText(p)
  if (!FROZEN_RE.test(back)) { log.error('update: readback verification failed (file may be locked or reverted)'); return { ok: false, reason: 'readback-failed' } }
  log.ok('update: readback verification passed')
  setReadonly(p, true)

  // Move pending installer aside to prevent silent install on next launch
  const pend = pendingDir(cfg)
  if (existsSync(pend)) {
    const dst = join(cfg.stateDir, 'update-freeze-pending', String(Date.now()))
    try { copyAtomicDir(pend, dst); rmSync(pend, { recursive: true, force: true }); log.ok('update: pending moved -> ' + dst) } catch (e) { log.warn('update: failed to move pending: ' + e.message) }
  }

  if (withHosts) blockUpdateHost({ apply })
  if (withAcl) denyWrite(p, { apply })
  return { ok: true, frozen: true }
}

/** Optional hardening: redirect update domain to 127.0.0.1 in hosts (requires admin; non-admin only logs a warning) */
export function blockUpdateHost({ apply = false } = {}) {
  const hosts = hostsPath()
  if (!existsSync(hosts)) { log.warn('update: hosts file not found, skipping'); return { ok: false, reason: 'no-hosts' } }
  const cur = readText(hosts)
  if (cur.includes(UPDATE_DOMAIN)) { log.info('update: hosts already blocks update domain (noop)'); return { ok: true, already: true } }
  if (!apply) { log.info('update: planned hosts entry -> 127.0.0.1 ' + UPDATE_DOMAIN); return { ok: true, planned: true } }
  try {
    atomicWrite(hosts, cur.trimEnd() + '\n127.0.0.1 ' + UPDATE_DOMAIN + ' ' + HOSTS_MARK + '\n')
    log.ok('update: blocked update domain in hosts')
    return { ok: true, changed: true }
  } catch (e) {
    log.warn('update: failed to write hosts (likely not admin): ' + e.message)
    return { ok: false, reason: 'hosts-denied' }
  }
}

/** Remove the marked hosts line during unfreeze */
export function unblockUpdateHost({ apply = false } = {}) {
  const hosts = hostsPath()
  if (!existsSync(hosts)) return { ok: false, reason: 'no-hosts' }
  const cur = readText(hosts)
  if (!cur.includes(HOSTS_MARK)) return { ok: true, already: true }
  if (!apply) { log.info('update: planned removal of hosts block line'); return { ok: true, planned: true } }
  try {
    const next = cur.split(/\r?\n/).filter((l) => !l.includes(HOSTS_MARK)).join('\n').trimEnd() + '\n'
    atomicWrite(hosts, next)
    log.ok('update: removed hosts block line')
    return { ok: true, changed: true }
  } catch (e) { log.warn('update: failed to remove hosts line: ' + e.message); return { ok: false, reason: 'hosts-denied' } }
}

/** Optional hardening: deny write via ACL (requires admin); removed on unfreeze.
 *
 * Deny only Write Data / Append Data — NEVER deny all of (W): W includes Synchronize,
 * which causes Node's readFileSync to fail with EPERM (while PowerShell can still read it). */
function denyWrite(file, { apply = false } = {}) {
  if (!IS_WIN) return // icacls is Windows ACL semantics; skipped on macOS/Linux
  const user = process.env.USERNAME || ''
  if (!apply) { log.info('update: planned ACL deny-write on ' + file); return }
  try {
    execFileSync('icacls', [file, '/deny', user + ':(WD)'], { stdio: 'ignore', windowsHide: true })
    execFileSync('icacls', [file, '/deny', user + ':(AD)'], { stdio: 'ignore', windowsHide: true })
    log.ok('update: added ACL deny-write (' + user + ', write/append only)')
  } catch (e) { log.warn('update: failed to add ACL deny-write (likely not admin): ' + e.message) }
}

function allowWrite(file) {
  if (!IS_WIN) return
  const user = process.env.USERNAME || ''
  try { execFileSync('icacls', [file, '/remove:d', user], { stdio: 'ignore', windowsHide: true }); log.ok('update: removed ACL deny-write') } catch { /* not present */ }
}

export function unfreeze(cfg, { apply = false } = {}) {
  const p = ymlPath(cfg)
  const pr = findPristine(cfg)
  if (!pr) {
    // Even without a pristine snapshot, clear read-only/ACL/hosts locks to avoid leaving an unwritable lock after uninstall
    if (apply && existsSync(p)) {
      setReadonly(p, false)
      allowWrite(p)
      unblockUpdateHost({ apply })
    }
    return { ok: false, reason: 'no-pristine' }
  }
  log.info('update: unfreeze -> restoring pristine original')
  if (!apply) return { ok: true, planned: true }
  setReadonly(p, false)
  allowWrite(p)
  unblockUpdateHost({ apply })
  copyAtomic(pr, p)
  const back = readText(p)
  if (FROZEN_RE.test(back)) { log.error('update: still frozen after restore (pristine snapshot may be corrupt)'); return { ok: false, reason: 'still-frozen' } }
  log.ok('update: unfrozen')
  return { ok: true, frozen: false }
}

function copyAtomicDir(src, dst) {
  cpSync(src, dst, { recursive: true })
}

export function clearPristine(cfg) {
  try { unlinkSync(pristinePath(cfg)) } catch {}
  try { unlinkSync(globalPristinePath(cfg)) } catch {}
}
