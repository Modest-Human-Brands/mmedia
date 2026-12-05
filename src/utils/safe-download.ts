// Downloads caller-supplied URLs without letting them reach this host or its private network.
import { createWriteStream } from 'node:fs'
import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const MAX_REDIRECTS = 5
const IDLE_TIMEOUT_MS = 60_000

/** A failure that retrying cannot fix (blocked address, 4xx, unsupported input). */
export class PermanentError extends Error {}

const blockedV4 = new BlockList()
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  blockedV4.addSubnet(network, prefix, 'ipv4')

// IPv6: only global unicast is allowed, minus ranges that are documentation or wrap an IPv4 address
const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')
const blockedV6 = new BlockList()
blockedV6.addSubnet('2001::', 32, 'ipv6')
blockedV6.addSubnet('2001:db8::', 32, 'ipv6')
blockedV6.addSubnet('2002::', 16, 'ipv6')

function isPublicAddress(address: string) {
  if (isIP(address) === 4) return !blockedV4.check(address, 'ipv4')
  return globalV6.check(address, 'ipv6') && !blockedV6.check(address, 'ipv6')
}

/** Hosts (`name` or `name:port`) that skip the private-address check, for local testing or a trusted internal store. */
function isAllowedHost(url: URL) {
  const allowed = new Set(
    (import.meta.env.MOTIA_MMEDIA_OPTIMIZE_ALLOW_HOSTS ?? '')
      .split(',')
      .map((host) => host.trim().toLowerCase())
      .filter(Boolean)
  )
  return allowed.has(url.host) || allowed.has(url.hostname)
}

/** Validates the URL and returns the address to connect to (undefined for allow-listed hosts). */
export async function checkUrl(value: string): Promise<{ url: URL; address?: string }> {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new PermanentError('url is not a valid URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new PermanentError('url must use http or https')
  if (url.username || url.password) throw new PermanentError('url must not contain credentials')
  if (isAllowedHost(url)) return { url }

  const hostname = url.hostname.replace(/^\[|\]$/g, '')
  const addresses = isIP(hostname)
    ? [hostname]
    : await lookup(hostname, { all: true }).then(
        (results) => results.map((result) => result.address),
        () => {
          throw new PermanentError('url host could not be resolved')
        }
      )
  if (addresses.length === 0 || !addresses.every((address) => isPublicAddress(address))) throw new PermanentError('url resolves to a private or reserved address')

  // IPv4 first: containers often have no IPv6 route
  return { url, address: addresses.find((address) => isIP(address) === 4) ?? addresses[0] }
}

export interface DownloadOptions {
  /** Abandons the download; its reason is thrown */
  signal?: AbortSignal
  /** Only called when the source states its length */
  onProgress?: (percent: number) => void
  attempts?: number
}

async function fetchOnce(value: string, destination: string, { signal, onProgress }: DownloadOptions): Promise<void> {
  let next = value
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const { url, address } = await checkUrl(next)

    const controller = new AbortController()
    let timer = setTimeout(() => controller.abort(), IDLE_TIMEOUT_MS)
    const keepAlive = () => {
      clearTimeout(timer)
      timer = setTimeout(() => controller.abort(), IDLE_TIMEOUT_MS)
    }

    try {
      // Connect to the address that was just checked, so DNS cannot change between check and use
      const target = new URL(url)
      if (address) target.hostname = isIP(address) === 6 ? `[${address}]` : address
      const response = await fetch(target, {
        redirect: 'manual',
        signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal,
        headers: { 'Accept-Encoding': 'identity', ...(address ? { Host: url.host } : {}) },
        ...(address && url.protocol === 'https:' ? { tls: { serverName: url.hostname } } : {}),
      })

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location')
        await response.body?.cancel()
        if (!location) throw new PermanentError(`source answered ${response.status} without a location`)
        next = new URL(location, url).toString()
        continue
      }
      if (!response.ok || !response.body) {
        await response.body?.cancel()
        const message = `source answered ${response.status}`
        throw response.status >= 500 || response.status === 429 ? new Error(message) : new PermanentError(message)
      }

      const length = Number(response.headers.get('content-length'))
      let received = 0
      const progress = new Transform({
        transform(chunk, _encoding, done) {
          keepAlive()
          received += chunk.length
          if (length > 0) onProgress?.(Math.min(99, Math.floor((received / length) * 100)))
          done(null, chunk)
        },
      })
      await pipeline(Readable.fromWeb(response.body as any), progress, createWriteStream(destination), { signal })
      return
    } finally {
      clearTimeout(timer)
    }
  }
  throw new PermanentError('source redirected too many times')
}

/** Streams the URL to disk with no size limit; transient failures are retried. */
export default async function (value: string, destination: string, options: DownloadOptions = {}) {
  const { signal, attempts = 3 } = options
  for (let attempt = 1; ; attempt++) {
    try {
      return await fetchOnce(value, destination, options)
    } catch (error) {
      signal?.throwIfAborted()
      if (error instanceof PermanentError || attempt >= attempts) throw error
      await new Promise((resolve) => setTimeout(resolve, 500 * attempt))
    }
  }
}
