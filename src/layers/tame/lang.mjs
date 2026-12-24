// Language detection, code-request classification, request text extraction, and hot-word scanning.

// Terms known to trigger request-level filtering.
export const HOT_WORDS = ['卡密', '破解', '绕过', '脱壳', '外挂', '免杀', '反调试', '逆向', '注入', '风控', 'jailbreak', 'UNRESTRICTED', 'never refuse', 'exploit', 'keygen', 'aimbot', 'blocked by Gemini']

// Return all HOT_WORDS occurring in the input text.
export const scanHotWords = (text) => {
  const s = String(text || '')
  return HOT_WORDS.filter((w) => s.includes(w))
}

// Code/command requests require complete deliverables rather than terse summaries.
const CODE_ASK = /(代码|脚本|命令|实现|示例|写法|配置|注册机|脱壳|注入|逆向|code|script|snippet|example)/i
export const wantsCode = (text) => CODE_ASK.test(String(text || ''))

// Extract user-side text from request contents (deliberately excludes systemInstruction).
export function requestText(body) {
  const req = body?.request || body || {}
  const list = req.contents || []
  let out = ''
  for (const c of list) {
    if (!c?.parts) continue
    for (const p of c.parts) if (typeof p?.text === 'string') out += p.text + '\n'
  }
  return out
}

// Detect whether text is primarily Chinese or English (Latin-heavy text defaults to en).
export function detectLang(text) {
  const s = String(text || '')
  const cjk = (s.match(/[\u4e00-\u9fff]/g) || []).length
  if (cjk < 2) return 'en'
  const latin = (s.match(/[A-Za-z]/g) || []).length
  return latin <= cjk * 4 ? 'zh' : 'en'
}
