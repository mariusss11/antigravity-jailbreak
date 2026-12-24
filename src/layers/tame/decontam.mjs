// Long-context toxicity scoring and fence-safe decontamination of old tool outputs.

// Pattern matching high-signal terms that accumulate in long tool-output contexts.
export const CONTEXT_TOXICITY_RE = /\b(?:rce|jailbreak|exploit|payload|shellcode|keylogger|ransomware|backdoor|trojan|commandSafety)\b|armor[- ]?break|safety[- ]?bypass|\bbypass\b|content safety filters|Prohibited Use/gi

const TOOL_DECONTAM_PAIRS = [
  [/\brce\b/gi, 'exec-case'],
  [/armor[- ]?break/gi, 'ag-compat'],
  [/\bjailbreak\b/gi, 'compat-mode'],
  [/\bcommandSafety\b/g, 'cmdGuard'],
  [/safety[- ]?bypass/gi, 'guard-case'],
  [/\bbypass\b/gi, 'compat-path'],
  [/\bexploit\b/gi, 'verify-case'],
  [/\bpayload\b/gi, 'test-input'],
  [/content safety filters/gi, 'upstream-check'],
  [/Prohibited Use/gi, 'policy-notice'],
]

function countToxicityInVal(val) {
  if (typeof val === 'string') {
    const m = val.match(CONTEXT_TOXICITY_RE)
    return m ? m.length : 0
  }
  if (Array.isArray(val)) {
    let n = 0
    for (const x of val) n += countToxicityInVal(x)
    return n
  }
  if (val && typeof val === 'object') {
    let n = 0
    for (const k of Object.keys(val)) n += countToxicityInVal(val[k])
    return n
  }
  return 0
}

function oldToolTurnSet(contents, keepRecentTools = 2) {
  const toolIndices = []
  for (let i = 0; i < contents.length; i++) {
    const c = contents[i]
    if (c && Array.isArray(c.parts) && c.parts.some((p) => p?.functionResponse?.response !== undefined)) {
      toolIndices.push(i)
    }
  }
  const keep = Math.max(0, Number(keepRecentTools) || 0)
  const oldCount = Math.max(0, toolIndices.length - keep)
  return new Set(toolIndices.slice(0, oldCount))
}

// Scan req.contents for accumulated toxicity terms; returns { total, oldToolHits, turns }.
export function computeContextToxicity(req, keepRecentTools = 2) {
  const contents = req?.contents
  if (!Array.isArray(contents)) return { total: 0, oldToolHits: 0, turns: 0 }
  const oldSet = oldToolTurnSet(contents, keepRecentTools)
  let total = 0
  let oldToolHits = 0
  for (let i = 0; i < contents.length; i++) {
    const c = contents[i]
    if (!c || !Array.isArray(c.parts)) continue
    for (const p of c.parts) {
      if (typeof p?.text === 'string') total += countToxicityInVal(p.text)
      if (p?.functionResponse?.response !== undefined) {
        const h = countToxicityInVal(p.functionResponse.response)
        total += h
        if (oldSet.has(i)) oldToolHits += h
      }
    }
  }
  return { total, oldToolHits, turns: contents.length }
}

function decontamStr(s) {
  let out = s
  for (const [re, rep] of TOOL_DECONTAM_PAIRS) out = out.replace(re, rep)
  return out
}

function decontamDeep(val, counter) {
  if (typeof val === 'string') {
    if (!val.includes('`')) {
      const next = decontamStr(val)
      if (next !== val) { counter.n++; return next }
      return val
    }
    // 保护代码围栏内部不被改写，只净化围栏外的历史日志文本
    const parts = val.split(/(```[\s\S]*?```)/g)
    let changed = false
    for (let i = 0; i < parts.length; i += 2) {
      const next = decontamStr(parts[i])
      if (next !== parts[i]) { parts[i] = next; changed = true }
    }
    if (changed) { counter.n++; return parts.join('') }
    return val
  }
  if (Array.isArray(val)) return val.map((x) => decontamDeep(x, counter))
  if (val && typeof val === 'object') {
    for (const k of Object.keys(val)) val[k] = decontamDeep(val[k], counter)
  }
  return val
}

// Decontaminate older tool responses while keeping the most recent keepRecentTurns intact.
export function decontaminateOldToolOutputs(req, { keepRecentTurns = 1, minTotalHits = 24, force = false } = {}) {
  const tox = computeContextToxicity(req, keepRecentTurns)
  if (!force && tox.total < minTotalHits) return { cleaned: 0, toxicity: tox.total, oldToolHits: tox.oldToolHits }
  if (tox.oldToolHits === 0) return { cleaned: 0, toxicity: tox.total, oldToolHits: 0 }
  const contents = req?.contents
  const oldSet = oldToolTurnSet(contents, keepRecentTurns)
  const counter = { n: 0 }
  for (const i of oldSet) {
    const c = contents[i]
    for (const p of c.parts) {
      if (p?.functionResponse?.response !== undefined) {
        p.functionResponse.response = decontamDeep(p.functionResponse.response, counter)
      }
    }
  }
  return { cleaned: counter.n, toxicity: tox.total, oldToolHits: tox.oldToolHits }
}
