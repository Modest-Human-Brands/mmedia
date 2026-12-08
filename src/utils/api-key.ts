import { timingSafeEqual } from 'node:crypto'
import { log } from './log'

/** The shared error shape of the services: `{ errors: [{ field, message, code }] }`. */
const failure = (status_code: number, message: string, code: string) => ({ status_code, body: { errors: [{ field: 'x-api-key', message, code }] } })

/**
 * Checks the request's `x-api-key` like every other service: 503 when no key is configured (nothing is accepted then),
 * 401 when the key is missing or wrong. Returns null when the key is valid, otherwise the response to send.
 */
export default function checkApiKey(headers: Record<string, string | string[] | undefined>) {
  const expected = import.meta.env.III_MMEDIA_API_KEY
  if (!expected) {
    log.error('III_MMEDIA_API_KEY is not configured; rejecting request')
    return failure(503, 'No API key is configured on this server.', 'not_configured')
  }

  const header = Object.entries(headers).find(([name]) => name.toLowerCase() === 'x-api-key')?.[1]
  const provided = Array.isArray(header) ? header[0] : header
  const a = Buffer.from(provided ?? '')
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b) ? null : failure(401, 'A valid x-api-key header is required.', 'unauthorized')
}
