import { createReadStream } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { Readable } from 'node:stream'
import type { AwsClient } from 'aws4fetch'
import s3PutFileStream from './s3-put-file-stream'

const CONCURRENCY = 4

/**
 * Segments never change once written (the folder name is stable and unique to the media), so the CDN and the browser may
 * keep them for good. The manifest is short-lived so a re-made video is picked up.
 */
export const cacheControlFor = (name: string) => (name.endsWith('.mpd') ? 'public, max-age=300' : 'public, max-age=31536000, immutable')

/**
 * Publishes every file of `dir` under `prefix/` in the CDN bucket. Files named in `last` go up after all the others,
 * so a reader that finds the manifest finds every segment it lists.
 */
export default async function s3PutDirectory(client: AwsClient, dir: string, prefix: string, last: string[] = []) {
  const names = (await readdir(dir)).filter((name) => !last.includes(name))

  async function put(name: string) {
    const file = path.join(dir, name)
    const { size } = await stat(file)
    await s3PutFileStream(client, `${prefix}/${name}`, Readable.toWeb(createReadStream(file)) as ReadableStream, size, undefined, cacheControlFor(name))
  }

  for (let i = 0; i < names.length; i += CONCURRENCY) {
    await Promise.all(names.slice(i, i + CONCURRENCY).map((name) => put(name)))
  }
  for (const name of last) await put(name)
}
