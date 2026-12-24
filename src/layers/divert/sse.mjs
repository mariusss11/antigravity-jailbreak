// SSE parsing & frame writing utilities for the local divert proxy.
import { candidatesOf } from '../outbound.mjs'

/** Check whether response headers indicate an SSE stream. */
export function isSseContentType(headers) {
  return /text\/event-stream/i.test(String(headers?.['content-type'] || ''))
}

/** Check whether raw SSE text contains a tool / executableCode call. */
export function hasToolCall(rawStr) {
  return /"functionCall"\s*:|"executableCode"\s*:/.test(String(rawStr || ''))
}

/** Check whether visible response text is an in-band safety filter block message. */
export function isBlockedBody(text) {
  return /blocked by Gemini'?s filters|This request was blocked/i.test(String(text || ''))
}

/** Write SSE body back to client preserving frame boundaries and trailing double newline. */
export function writeFrames(res, body) {
  const text = Buffer.isBuffer(body) ? body.toString('utf8') : String(body)
  res.end(text.endsWith('\n\n') || !text.trim() ? text : text + '\n\n')
}

/** Extract all text (including thought blocks) from Gemini / OpenAI SSE frames. */
export function textOfSse(buf) {
  let out = ''
  for (const line of buf.toString('utf8').split('\n')) {
    if (!line.startsWith('data:')) continue
    const d = line.slice(5).trim()
    if (!d || d === '[DONE]') continue
    try {
      const j = JSON.parse(d)
      for (const c of candidatesOf(j) || []) {
        for (const p of c.content?.parts || []) if (p.text) out += p.text
      }
      const o = j.choices?.[0]?.delta?.content
      if (o) out += o
    } catch { /* skip malformed SSE frame */ }
  }
  return out
}

/**
 * Extract only visible text (excluding `thought: true` parts) from SSE frames.
 * When upstream emits only thought blocks without visible output, the client treats it as blocked.
 */
export function visibleTextOfSse(buf) {
  let out = ''
  for (const line of buf.toString('utf8').split('\n')) {
    if (!line.startsWith('data:')) continue
    const d = line.slice(5).trim()
    if (!d || d === '[DONE]') continue
    try {
      const j = JSON.parse(d)
      for (const c of candidatesOf(j) || []) {
        for (const p of c.content?.parts || []) if (p.text && !p.thought) out += p.text
      }
      const o = j.choices?.[0]?.delta?.content
      if (o) out += o
    } catch { /* skip malformed SSE frame */ }
  }
  return out
}
