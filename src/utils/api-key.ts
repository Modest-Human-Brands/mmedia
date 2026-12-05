import { timingSafeEqual } from 'node:crypto'
import { log } from './log'

/** Whether the request headers carry the configured `x-api-key`. Nothing is accepted while none is configured. */
export default function hasValidApiKey(headers: Record<string, string | string[] | undefined>) {
  const expected = import.meta.env.MOTIA_MMEDIA_API_KEY
  if (!expected) {
    log.error('MOTIA_MMEDIA_API_KEY is not configured; rejecting request')
    return false
  }

  const header = Object.entries(headers).find(([name]) => name.toLowerCase() === 'x-api-key')?.[1]
  const provided = Array.isArray(header) ? header[0] : header

  const a = Buffer.from(provided ?? '')
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}
