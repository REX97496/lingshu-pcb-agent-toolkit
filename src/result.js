import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export const DEFAULT_MAX_CHARS = 20_000

export function resultDirectory() {
  return join(process.cwd(), '.easyeda-agent', 'results')
}

export function captureDirectory() {
  return join(process.cwd(), '.easyeda-agent', 'captures')
}

function safeStringify(value) {
  try {
    return JSON.stringify(value, (_key, item) => (typeof item === 'bigint' ? item.toString() : item), 2)
  } catch {
    return String(value)
  }
}

export function toText(value) {
  if (typeof value === 'string') return value
  if (value === undefined) return ''
  return safeStringify(value)
}

/** Persist a full result and return a bounded preview for a model context. */
export function limitResult(value, label = 'result', maxChars = DEFAULT_MAX_CHARS) {
  const text = toText(value)
  if (text.length <= maxChars) return { text, value, truncated: false }
  mkdirSync(resultDirectory(), { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const safe = String(label).replace(/[^a-z0-9_-]+/gi, '-').slice(0, 60) || 'result'
  const path = join(resultDirectory(), `${safe}-${stamp}.json`)
  writeFileSync(path, text, 'utf8')
  return {
    text: `${text.slice(0, maxChars)}\n\n[truncated: ${text.length} chars total; full result at ${path}]`,
    value,
    truncated: true,
    path,
    originalChars: text.length,
  }
}

export function saveCapture(buffer, mime = 'image/png') {
  mkdirSync(captureDirectory(), { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  const ext = mime === 'image/jpeg' ? 'jpg' : mime === 'image/webp' ? 'webp' : 'png'
  const path = join(captureDirectory(), `easyeda-view-${stamp}.${ext}`)
  writeFileSync(path, buffer)
  return path
}

export function errorText(error) {
  if (!error) return 'Unknown error'
  const lines = [`[${(error && error.code) || 'ERROR'}] ${(error && error.message) || String(error)}`]
  if (error && error.diagnostics) {
    try {
      lines.push(`diagnostics: ${safeStringify(error.diagnostics)}`)
    } catch {
      /* best effort */
    }
  }
  return lines.join('\n')
}

export function isImageResult(result) {
  return Boolean(result && Array.isArray(result.mcpContent))
}
