// POST /zip and GET /zip/:jobId: zips of processed files, built here so MDrive never writes to the drive bucket.
import { once } from 'node:events'
import { createWriteStream, openAsBlob } from 'node:fs'
import { rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Zip, ZipPassThrough } from 'fflate'
import { z } from 'zod'
import type { KeyValueStore } from './key-value-store'
import { log } from './log'
import s3Drive from './s3-drive'
import s3GetFileStream from './s3-get-file-stream'

export const ZIP_SCOPE = 'zip.job'
export const ZIP_MAX_FILES = 100
export const ZIP_MAX_BYTES = 2 * 1024 ** 3
/** A job still preparing after this long is treated as lost, for example after a restart */
const BUILD_TIMEOUT_MS = 15 * 60 * 1000
const retentionMs = () => (Number(import.meta.env.III_MMEDIA_ZIP_RETENTION_HOURS) || 8) * 3_600_000

const segment = z.string().regex(/^[\w.-]+$/)

export const zipRequestSchema = z
  .object({
    jobId: z.string().regex(/^zip_[\da-z]{6,32}$/),
    orgSlug: segment,
    projectKey: segment,
    files: z
      .array(z.object({ name: z.string().min(1).max(200), key: z.string() }))
      .min(1)
      .max(ZIP_MAX_FILES),
  })
  // Only processed files of that project can be zipped
  .refine(({ orgSlug, projectKey, files }) => files.every((f) => f.key.startsWith(`processed/${orgSlug}/${projectKey}/`) && !f.key.includes('..')), {
    message: 'files must be processed/<orgSlug>/<projectKey>/... keys',
  })
export type ZipRequest = z.infer<typeof zipRequestSchema>

export interface ZipJob {
  jobId: string
  orgSlug: string
  projectKey: string
  state: 'preparing' | 'ready' | 'failed'
  fileCount: number
  createdAt: number
  readyAt?: number
  key?: string
  bytes?: number
  error?: string
}

const bucket = () => ({ endpoint: import.meta.env.III_MMEDIA_DRIVE_S3_ENDPOINT!, bucket: import.meta.env.III_MMEDIA_DRIVE_S3_BUCKET! })
const objectUrl = (key: string) => `${bucket().endpoint}/${bucket().bucket}/${key}`

export default function createZipService(state: KeyValueStore, enqueue: (message: ZipRequest) => Promise<unknown>, list: () => Promise<ZipJob[]>) {
  async function create(request: ZipRequest) {
    // The same job id again (a retry of the call) returns the job as it is
    const existing = await state.get<ZipJob>(ZIP_SCOPE, request.jobId)
    if (existing) return { status: 202 as const, body: { jobId: existing.jobId, state: existing.state, fileCount: existing.fileCount } }

    const job: ZipJob = { jobId: request.jobId, orgSlug: request.orgSlug, projectKey: request.projectKey, state: 'preparing', fileCount: request.files.length, createdAt: Date.now() }
    await state.set(ZIP_SCOPE, job.jobId, job)
    await enqueue(request)
    return { status: 202 as const, body: { jobId: job.jobId, state: job.state, fileCount: job.fileCount } }
  }

  async function status(jobId: string) {
    let job = await state.get<ZipJob>(ZIP_SCOPE, jobId)
    if (!job) return { status: 404 as const, body: { error: 'Zip job not found' } }

    if (job.state === 'preparing' && Date.now() - job.createdAt > BUILD_TIMEOUT_MS) {
      job = { ...job, state: 'failed', error: 'The zip took too long and was dropped.' }
      await state.set(ZIP_SCOPE, jobId, job)
    }

    const { jobId: id, state: jobState, fileCount, key, bytes, error, readyAt } = job
    return { status: 200 as const, body: { jobId: id, state: jobState, fileCount, key, bytes, error, availableUntil: readyAt ? new Date(readyAt + retentionMs()).toISOString() : undefined } }
  }

  /** Builds the zip on disk (media is compressed already, so files are stored as they are), uploads it, saves the result on the job. Never throws. */
  async function run({ jobId, orgSlug, projectKey, files }: ZipRequest) {
    const job = (await state.get<ZipJob>(ZIP_SCOPE, jobId)) ?? { jobId, orgSlug, projectKey, state: 'preparing' as const, fileCount: files.length, createdAt: Date.now() }
    const tmp = join(tmpdir(), `mmedia-zip-${jobId}.zip`)
    const out = createWriteStream(tmp)
    let current: { cancel: () => Promise<void> } | undefined

    try {
      let needDrain = false
      let failure: Error | null = null

      const zip = new Zip((error, chunk, final) => {
        if (error) {
          failure = error
          return
        }
        if (!out.write(chunk)) needDrain = true
        if (final) out.end()
      })

      let total = 0
      for (const file of files) {
        const { stream } = await s3GetFileStream(s3Drive, encodeURI(file.key), bucket().endpoint, bucket().bucket)
        const entry = new ZipPassThrough(file.name)
        zip.add(entry)

        const reader = stream.getReader() as { read: () => Promise<{ done: boolean; value?: Uint8Array }>; cancel: () => Promise<void> }
        current = reader
        for (;;) {
          const { done, value } = await reader.read()
          if (done) {
            entry.push(new Uint8Array(), true)
            break
          }
          if (!value) continue
          total += value.byteLength
          if (total > ZIP_MAX_BYTES) throw new Error('The files are larger than the zip size limit')
          entry.push(value)
          if (failure) throw failure
          if (needDrain) {
            await once(out, 'drain')
            needDrain = false
          }
        }
      }

      zip.end()
      await once(out, 'finish')
      if (failure) throw failure

      const { size } = await stat(tmp)
      const key = `zip/${orgSlug}/${projectKey}/${jobId}.zip`
      const res = await s3Drive.fetch(objectUrl(key), { method: 'PUT', headers: { 'Content-Type': 'application/zip', 'Content-Length': String(size) }, body: await openAsBlob(tmp) })
      if (!res.ok) throw new Error(`Failed to upload the zip: ${res.status} ${res.statusText}`)

      await state.set(ZIP_SCOPE, jobId, { ...job, state: 'ready', key, bytes: size, readyAt: Date.now() })
      log.info('Zip ready', { jobId, files: files.length, bytes: size })
    } catch (error: any) {
      log.error('Zip build failed', { jobId, error: error?.message })
      await state.set(ZIP_SCOPE, jobId, { ...job, state: 'failed', error: 'The zip could not be built.' })
    } finally {
      await current?.cancel().catch(() => {})
      out.destroy()
      await rm(tmp, { force: true }).catch(() => {})
    }
  }

  /** Deletes finished zips, and their jobs, after the retention time. A job whose delete fails stays for the next sweep. */
  async function sweep() {
    for (const job of await list()) {
      if (Date.now() - (job.readyAt ?? job.createdAt) < retentionMs()) continue
      try {
        if (job.key) {
          const res = await s3Drive.fetch(objectUrl(job.key), { method: 'DELETE' })
          if (!res.ok && res.status !== 404) throw new Error(`delete answered ${res.status}`)
        }
        await state.delete(ZIP_SCOPE, job.jobId)
      } catch (error: any) {
        log.warn('Could not delete an old zip', { jobId: job.jobId, error: error?.message })
      }
    }
  }

  return { create, status, run, sweep }
}
