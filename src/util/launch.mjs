// Host launcher: Windows uses WMI Win32_Process Create so GUI apps survive short-lived shells;
// macOS uses `open -a <bundle>`; Linux spawns detached processes and uses safe PID-based targeting.
import { execFileSync, spawn } from 'node:child_process'
import { IS_MAC, IS_LINUX } from './platform.mjs'
import { findProcess, terminatePids } from './proc.mjs'

/** Build a PowerShell single-quoted Win32_Process Create command safely escaping apostrophes. */
export function buildPsLaunchCommand(exePath, extraArgs = []) {
  const line = ['"' + exePath + '"', ...extraArgs].join(' ')
  const escaped = line.replace(/'/g, "''")
  return `$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = '${escaped}' }; if ($r.ReturnValue -eq 0) { $r.ProcessId }`
}

export function launchApp(exePath, extraArgs = []) {
  if (IS_MAC) {
    // Normalize paths inside a .app bundle (e.g. Contents/MacOS/Antigravity) back to the bundle root.
    const i = exePath.indexOf('.app/')
    const bundle = i >= 0 ? exePath.slice(0, i + 4) : exePath
    execFileSync('open', ['-a', bundle, '--args', ...extraArgs], { encoding: 'utf8', timeout: 30000 })
    const hit = findProcess('Antigravity')
    return { pid: hit.pid }
  }
  if (IS_LINUX) {
    const child = spawn(exePath, extraArgs, { detached: true, stdio: 'ignore' })
    child.unref()
    return { pid: child.pid || null }
  }
  const args = ['-NoProfile', '-NonInteractive', '-Command', buildPsLaunchCommand(exePath, extraArgs)]
  const out = execFileSync('powershell.exe', args, { encoding: 'utf8', timeout: 30000, windowsHide: true }).trim()
  return { pid: Number(out) || null }
}

export function isRunning(name = 'Antigravity.exe') {
  return findProcess(name).running
}

export async function killApp(names = ['Antigravity.exe', 'language_server.exe']) {
  if (IS_MAC || IS_LINUX) {
    const pids = []
    for (const n of names) {
      const hit = findProcess(n)
      if (hit.pids?.length) pids.push(...hit.pids)
    }
    return terminatePids(pids)
  }
  for (const n of names) {
    try {
      execFileSync('taskkill', ['/IM', n, '/F'], { stdio: 'ignore', windowsHide: true })
    } catch {}
  }
  return { killed: [], remaining: [] }
}
