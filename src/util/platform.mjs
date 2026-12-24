// Platform abstraction (macOS/Linux port): upstream supported Windows only; consolidate platform differences here.
// Windows behavior stays unchanged; darwin/linux branches run only on their respective process.platform.
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'

export const IS_MAC = process.platform === 'darwin'
export const IS_WIN = process.platform === 'win32'
export const IS_LINUX = process.platform === 'linux'
export const IS_POSIX = !IS_WIN
export const HOME = homedir()

/** 'Antigravity.exe' -> 'Antigravity' (macOS/Linux process names omit .exe) */
export const shortName = (name) => String(name || '').replace(/\.exe$/i, '')

/** Derive .app bundle path from Contents directory (returned unchanged on non-mac or non-bundle paths) */
export function appBundleOf(hostRoot) {
  if (!hostRoot) return hostRoot
  return basename(hostRoot) === 'Contents' ? dirname(hostRoot) : hostRoot
}

/** Ad-hoc sign a single Mach-O file (on arm64, unsigned or invalidated executables are killed by the kernel). */
export function adhocSignFile(file) {
  if (!IS_MAC || !file) return { ok: false, skipped: true }
  try {
    execFileSync('codesign', ['--force', '--sign', '-', file], { stdio: 'ignore', timeout: 120000 })
    return { ok: true }
  } catch (e) {
    return { ok: false, err: e.message }
  }
}

/**
 * Modifying app.asar / language_server / app-update.yml invalidates the bundle code signature;
 * without re-signing, the app will not launch on macOS (this step is unnecessary on Windows).
 * Applies only to real .app bundles; skips temp dirs used in unit tests.
 *
 * Order matters: language_server is a standalone Mach-O under Resources/bin, and `codesign --deep`
 * treats it as a resource inside CodeResources without replacing its own signature — leaving Google's
 * old signature on modified bytes causes AMFI to SIGKILL it on spawn.
 * Always ad-hoc sign language_server individually first, then run `codesign --deep` on the bundle.
 */
export function signAppBundle(cfg) {
  if (!IS_MAC || !cfg?.hostRoot) return { ok: false, skipped: true }
  const bundle = appBundleOf(cfg.hostRoot)
  if (!bundle.endsWith('.app')) return { ok: false, skipped: true }
  if (!existsSync(join(bundle, 'Contents', 'MacOS'))) return { ok: false, skipped: true }
  if (cfg.binaryPath && existsSync(cfg.binaryPath)) {
    const ls = adhocSignFile(cfg.binaryPath)
    if (!ls.ok) return { ok: false, bundle, err: 'failed to sign language_server: ' + ls.err }
  }
  try {
    execFileSync('codesign', ['--force', '--deep', '--sign', '-', bundle], { stdio: 'ignore', timeout: 300000 })
    return { ok: true, bundle }
  } catch (e) {
    return { ok: false, bundle, err: e.message }
  }
}
