// L5 binary layer: equal-length patch (idempotent marker, content-addressed originals, auto-revert on verify failure)
import { existsSync, readFileSync, renameSync, copyFileSync, rmSync, chmodSync, openSync, readSync, closeSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { atomicWrite, sha256, writeJson } from '../util/fs.mjs'
import { log } from '../util/log.mjs'
import { applyEdits, diffRanges, changesWithin, resolveOverlaps } from '../util/bytes.mjs'
import { planEdits } from '../host/anchors.mjs'
import { guidelineEdits, renameEdits, scanGuidelines, rollbackTable } from './guidelines.mjs'
import { verifyBinary } from '../host/verify.mjs'
import { shapeGate, OWN_MARKER_DEFAULT } from '../host/profile.mjs'
import { saveOriginal, restoreOriginal, refreshStaleOriginal, getOriginal, originalKeyFor } from '../state/backups.mjs'
import { clearStamp, writeStamp } from '../state/stamp.mjs'
import { IS_MAC, IS_WIN, adhocSignFile } from '../util/platform.mjs'
export const BINARY_LAYER = true

export function status(cfg, profile) {
  if (!existsSync(cfg.binaryPath)) return { layer: 'binary', pending: 1, notes: ['binary-missing'] }
  const buf = readFileSync(cfg.binaryPath)
  const g = shapeGate(cfg, profile, buf)
  const v = verifyBinary(cfg, profile)
  const notes = [...g.problems]
  if (g.shape === 'foreign') notes.push('need-reanchor')
  if (g.shape === 'foreign-armor') notes.push('foreign-armor')
  if (g.shape === 'armored-residual' && !v.clean) notes.push('residual:' + g.pending)
  // Unarmored state is also pending work: verify reasons list the gaps (missing marker / remaining anchors)
  if (!v.clean && !['foreign', 'foreign-armor'].includes(g.shape)) notes.push(...v.reasons.slice(0, 3))
  // Armored without an original in the backup store -> uninstall cannot restore it, so flag it
  if (g.armored && !originalKeyFor(cfg, cfg.binaryPath)) notes.push('no-original')
  return { layer: 'binary', pending: notes.length, notes, shape: g.shape, covered: g.pending, total: g.total }
}

/** Liveness self-check: run `--stamp` on the patched file; rc != 0 means the patch broke it */
export function stampCheck(exePath, { timeoutMs = 15000 } = {}) {
  let target = exePath
  let cleanupPath = null
  if (!IS_WIN) {
    // Copies written by atomicWrite lack the execute bit on macOS/Linux; restore it (this tmp is renamed into the host, keep 755).
    try { chmodSync(exePath, 0o755) } catch {}
  }
  if (IS_MAC) {
    // On arm64 the kernel kills Mach-O binaries with an invalidated signature, so the self-check must run a signed copy;
    // signing tmp directly changes file length (signature blob size differs), breaking the equal-length invariant and triggering rollback.
    // Sign a disposable copy for --stamp instead, keep tmp unsigned and equal-length, then deep-sign the bundle afterward.
    if (isMachO(exePath)) {
      cleanupPath = exePath + '.stamptest'
      try {
        copyFileSync(exePath, cleanupPath)
        chmodSync(cleanupPath, 0o755)
        adhocSignFile(cleanupPath)
        target = cleanupPath
      } catch { cleanupPath = null; target = exePath }
    }
  }
  try {
    const out = execFileSync(target, ['--stamp'], { timeout: timeoutMs, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true })
    return { ok: true, out: String(out).trim().split('\n')[0] || 'ok' }
  } catch (e) {
    return { ok: false, err: (e.stderr || e.message || '').toString().slice(0, 200) }
  } finally {
    if (cleanupPath) { try { rmSync(cleanupPath, { force: true }) } catch {} }
  }
}

function isMachO(p) {
  let fd
  try {
    fd = openSync(p, 'r')
    const b = Buffer.alloc(4)
    readSync(fd, b, 0, 4, 0)
    const magics = ['feedfacf', 'cffaedfe', 'cafebabe', 'bebafeca']
    return magics.includes(b.toString('hex'))
  } catch { return false } finally { if (fd !== undefined) { try { closeSync(fd) } catch {} } }
}

function swapInto(cfg, tmp, { force = false } = {}) {
  // A running exe locks the file: retry rename first, then fall back to overwrite copy, finally leave .new pending restart.
  // 2026-12-10: increased retries from 8x400ms to 20x700ms (~14s). Electron child process trees often hold exe handles
  // several seconds after the main process exits; the old 3.2s window was too short on slow machines and hit locked,
  // leaving an unarmored language_server.exe. With --force, kill lingering processes as a fallback and retry.
  // On macOS, rename can also throw EPERM while the file is in use; the same retry loop covers it.
  for (let i = 0; i < 20; i++) {
    try { renameSync(tmp, cfg.binaryPath); return 'renamed' } catch { sleepSync(700) }
    if (force && i === 6) killHostTree()
  }
  for (let i = 0; i < 8; i++) {
    try { copyFileSync(tmp, cfg.binaryPath); rmSync(tmp, { force: true }); return 'copied' } catch { sleepSync(700) }
  }
  return 'locked'
}

/** --force fallback: terminate lingering host processes along with child trees (per platform) */
function killHostTree() {
  if (!IS_WIN) {
    for (const n of ['Antigravity', 'language_server']) {
      try { execFileSync('pkill', ['-9', '-f', n], { stdio: 'ignore', timeout: 15000 }) } catch { /* process not running (pkill returns 1 when unmatched) */ }
    }
    return
  }
  for (const n of ['Antigravity.exe', 'language_server.exe']) {
    try { execFileSync('taskkill', ['/F', '/T', '/IM', n], { stdio: 'ignore', timeout: 15000, windowsHide: true }) } catch { /* process not running */ }
  }
}

function sleepSync(ms) {
  try { execFileSync(process.execPath, ['-e', `Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,${ms})`], { stdio: 'ignore', windowsHide: true }) } catch { /* best-effort */ }
}

export function install(cfg, { apply = false, profile, force = false } = {}) {
  const marker = profile?.binary?.marker || OWN_MARKER_DEFAULT
  let buf = readFileSync(cfg.binaryPath)
  let g = shapeGate(cfg, profile, buf)

  if (g.shape === 'foreign' && !force) { log.error('binary: shape is foreign, run reanchor first'); return { changed: false, reason: 'need-reanchor' } }
  if (g.shape === 'foreign-armor' && !force) { log.error('binary: foreign armor detected, --force-foreign required'); return { changed: false, reason: 'foreign-armor' } }
  if (g.shape === 'armored' && verifyBinary(cfg, profile).clean) {
    // Already armored and intact -> noop. Still verify the backup store has the original for this exe,
    // otherwise uninstalling later from a freshly extracted directory reports no-original and leaves it armored (seen in v3.1.1).
    const hasOrig = Boolean(originalKeyFor(cfg, cfg.binaryPath))
    if (!hasOrig) {
      log.warn('binary: armored, but no matching original found in backup store — uninstall cannot restore exe')
      log.warn('        remedy: run uninstall.cmd to restore official build and reinstall, or place official language_server.exe in resources\\bin')
      return { changed: false, reason: 'no-original', warning: true }
    }
    log.info('binary: already armored & clean (noop)')
    return { changed: false }
  }

  // Partially patched state: restore original before repatching (otherwise spaces are double-filled)
  let origKey = originalKeyFor(cfg, cfg.binaryPath)
  if (g.armored && !verifyBinary(cfg, profile).clean) {
    log.warn('binary: armored with residual anchors, restoring original before repatching')
    const orig = origKey ? getOriginal(cfg, origKey) : null
    if (!orig) { log.error('binary: original not found, run rollback --layer=binary first'); return { changed: false, reason: 'no-original' } }
    if (apply) { atomicWrite(cfg.binaryPath, orig.buf); buf = orig.buf; g = shapeGate(cfg, profile, buf) }
    else buf = orig.buf
  }

  const plan = planEdits(buf, profile)
  const r = plan.report

  // Official guideline text: blank out full sentences and disable built-in system prompt templates.
  // Merge with anchor edits and resolve overlaps together in a single write (avoid double-blanking already padded regions).
  const gd = guidelineEdits(buf)
  const rn = renameEdits(buf)
  const merged = resolveOverlaps([...plan.edits, ...gd.edits, ...rn.edits])
  plan.edits = merged.edits
  plan.report.overlapsDropped += merged.dropped
  plan.report.overlapsClipped += merged.clipped
  log.info(`binary: guidelines sentences=${gd.edits.length}(skipped ${gd.report.misses.length}) renames=${rn.edits.length}(skipped ${rn.report.misses.length})`)
  log.info(`binary: shape=${g.shape} block=${r.block.ok ? 'fit ' + r.block.span + 'B' : r.block.why}`)
  log.info(`binary: sentence=${r.sentences}(skipped ${r.sentenceSkipped}) fixed=${r.fixed}(skipped ${r.fixedSkipped}) line=${r.line}(skipped ${r.lineSkipped})`)
  log.info(`binary: overlaps dropped=${r.overlapsDropped} clipped=${r.overlapsClipped} total=${plan.edits.length}`)
  if (r.misses.length) { log.warn('binary: missed ' + r.misses.length + ' entries: ' + r.misses.slice(0, 5).join(' / ')); }
  if (!plan.edits.length) { log.error('binary: no edits to apply'); return { changed: false, reason: 'no-edits' } }
  if (!apply) return { changed: false, planned: true, edits: plan.edits.length }

  const { out, applied, unfit } = applyEdits(buf, plan.edits)
  if (unfit) log.warn('binary: ' + unfit + ' edits did not fit after trimming')

  // Rollback table: record each blanked range so restore can write back original text
  const gdRollback = rollbackTable(buf, plan.edits.filter((e) => e.label))
  try {
    writeJson(join(cfg.stateDir, 'guidelines-rollback.json'), {
      at: new Date().toISOString(), source: cfg.binaryPath, edits: gdRollback,
    })
  } catch (e) { log.warn('binary: failed to write rollback table: ' + e.message) }

  const gdScan = scanGuidelines(out)
  if (!gdScan.clean) log.warn('binary: residual guidelines ' + JSON.stringify(gdScan.sentencesLeft) + ' templates=' + gdScan.templatesLeft)
  const d = diffRanges(buf, out)
  if (!d.sameLength) { log.error('binary: length changed (equal-length invariant violated)'); return { changed: false, reason: 'length-changed' } }
  const outside = changesWithin(d, plan.edits)
  if (outside.length) { log.warn('binary: modified ' + outside.length + ' unplanned range(s)') }

  // Original: save when unarmored (content-addressed); keep existing original if already armored
  if (!g.armored) {
    refreshStaleOriginal(cfg, cfg.binaryPath, marker)
    origKey = saveOriginal(cfg, cfg.binaryPath, buf, { why: 'pre-binary' }).key
  }

  const tmp = cfg.binaryPath + '.new'
  atomicWrite(tmp, out)

  // Prove the patched exe still starts before swapping it in (--stamp is a built-in build info flag)
  const st = stampCheck(tmp)
  if (!st.ok) {
    log.error('binary: --stamp self-check failed, aborting replace. ' + (st.err || ''))
    try { rmSync(tmp, { force: true }) } catch {}
    return { changed: false, reason: 'stamp-failed' }
  }
  log.ok('binary: --stamp self-check passed (' + st.out + ')')

  const how = swapInto(cfg, tmp, { force })
  if (how === 'locked') {
    log.error('binary: cannot write (language_server is locking exe) — exit Antigravity and run ensure --apply')
    return { changed: false, reason: 'locked', staged: tmp }
  }
  log.ok(`binary: wrote (${how}), ${applied} patch(es) / ${d.bytes} bytes`)

  const v = verifyBinary(cfg, profile, { planned: { edits: plan.edits, original: buf } })
  if (!v.clean) {
    log.error('binary: verify failed — auto-reverting. ' + v.reasons.join(', '))
    const orig = origKey ? getOriginal(cfg, origKey) : null
    if (orig) {
      atomicWrite(cfg.binaryPath, orig.buf)
      if (!IS_WIN) { try { chmodSync(cfg.binaryPath, 0o755) } catch {} }
      log.warn('binary: rolled back to original')
    }
    return { changed: true, reason: 'verify-failed', reasons: v.reasons }
  }
  writeStamp(cfg, { layers: { binary: { hash: sha256(out), version: profile.hostVersion } } })
  log.ok('binary: verify clean')
  log.warn('binary: restart Antigravity for changes to take effect')
  return { changed: true, edits: applied }
}

export function rollback(cfg, profile) {
  const marker = profile?.binary?.marker || OWN_MARKER_DEFAULT
  const hit = restoreOriginal(cfg, cfg.binaryPath, marker)
  if (!hit) return { restored: false, reason: 'no-original' }
  // restoreOriginal uses atomicWrite, which drops the execute bit on macOS/Linux; restore it (macOS bundle re-signing runs in the CLI layer)
  if (!IS_WIN) { try { chmodSync(cfg.binaryPath, 0o755) } catch {} }
  clearStamp(cfg)
  return { restored: true }
}

function sha256OriginalKey(cfg) {
  const buf = existsSync(cfg.binaryPath) ? readFileSync(cfg.binaryPath) : null
  return buf ? sha256(buf).slice(0, 16) : ''
}
