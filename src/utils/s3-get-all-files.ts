import type { AwsClient } from 'aws4fetch'

export interface S3Object {
  key: string
  etag: string
  size: number
}

function xmlUnescape(s: string) {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
}

function parseList(xml: string) {
  const objects: S3Object[] = []
  const contentsRegex = /<Contents>([\s\S]*?)<\/Contents>/g
  let m: RegExpExecArray | null
  while ((m = contentsRegex.exec(xml))) {
    const key = m[1].match(/<Key>([^<]+)<\/Key>/)
    if (!key) continue
    const etag = m[1].match(/<ETag>([^<]*)<\/ETag>/)
    const size = m[1].match(/<Size>(\d+)<\/Size>/)
    objects.push({ key: xmlUnescape(key[1]), etag: etag ? xmlUnescape(etag[1]).replaceAll('"', '') : '', size: size ? Number(size[1]) : 0 })
  }

  const isTruncated = /<IsTruncated>true<\/IsTruncated>/.test(xml)
  const nextTokenMatch = xml.match(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/)
  const nextContinuationToken = nextTokenMatch ? xmlUnescape(nextTokenMatch[1]) : undefined
  return { objects, isTruncated, nextContinuationToken }
}

export async function s3ListObjects(client: AwsClient, cfg: { endpoint: string; bucket: string }, opts: { prefix?: string; maxKeys?: number } = {}): Promise<S3Object[]> {
  const all: S3Object[] = []
  const maxKeys = Math.min(Math.max(opts.maxKeys || 1000, 1), 1000)
  let continuationToken: string | undefined

  do {
    const base = cfg.endpoint.replace(/\/+$/, '')
    const url = new URL(`${base}/${encodeURIComponent(cfg.bucket)}`)
    url.searchParams.set('list-type', '2')
    url.searchParams.set('max-keys', String(maxKeys))
    if (opts.prefix) url.searchParams.set('prefix', opts.prefix)
    if (continuationToken) url.searchParams.set('continuation-token', continuationToken)

    const res = await client.fetch(url.toString(), { method: 'GET' })
    if (!res.ok) {
      const body = await res.text().catch(() => '')
      throw new Error(`ListObjects failed: ${res.status} ${res.statusText} ${body}`)
    }

    const xml = await res.text()
    const { objects, isTruncated, nextContinuationToken } = parseList(xml)
    for (const o of objects) all.push(o)
    continuationToken = isTruncated ? nextContinuationToken : undefined
  } while (continuationToken)

  return all
}

export default async function (client: AwsClient, cfg: { endpoint: string; bucket: string }, opts: { prefix?: string; maxKeys?: number } = {}): Promise<string[]> {
  return (await s3ListObjects(client, cfg, opts)).map((o) => o.key)
}
