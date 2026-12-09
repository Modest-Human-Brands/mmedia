// POST /media/transform and its worker, independent of the runtime that serves them.
import mime from 'mime-types'
import { createWriteStream } from 'node:fs'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { Writable } from 'node:stream'
import { createStorage } from 'unstorage'
import fsDriver from 'unstorage/drivers/fs'
import { z } from 'zod'
import ensureDir from './ensure-dir'
import generateThumbnail from './generate-thumbnail'
import { log } from './log'
import path from 'node:path'
import s3Cdn from './s3-cdn'
import s3Drive from './s3-drive'
import s3PutDirectory from './s3-put-directory'
import s3GetFileStream from './s3-get-file-stream'
import transcodeImage from './transcode-image'
import transcodeVideo from './transcode-video'
import type { KeyValueStore } from './key-value-store'

const fs = createStorage({
  driver: fsDriver({ base: './static' }),
})

/** Retries after the first attempt, set on the queue that delivers the jobs */
export const TRANSFORM_MAX_RETRIES = 3
// iii ends any route handler after 30 s with its own 500 error; answering earlier lets the 504 below reach the client
const TIMEOUT_MS = 28_000
const POLL_INTERVAL_MS = 300

export const transformRequestSchema = z.object({
  /** false: answer 202 with a job id at once and report progress on `GET /media/transform/:jobId` (videos take minutes) */
  wait: z.boolean().optional(),
  taskType: z.enum(['transform:image', 'transform:video']),
  payload: z.object({
    cacheKey: z.string(),
    mediaOriginId: z.string(),
    modifiers: z.record(z.string(), z.string()),
  }),
})
export type TransformRequest = z.infer<typeof transformRequestSchema>

interface Result {
  status: string
  /** Percent done and seconds left, while a video encodes */
  progress?: number
  etaSec?: number
  error?: string
  streamPath?: string
  key?: string
  contentType?: string
  byteLength?: number
}

export default function createTransformService(state: KeyValueStore, enqueue: (message: TransformRequest & { traceId: string }) => Promise<unknown>) {
  /** Queues a transform and waits for its result. `traceId` ties the request to the job. */
  async function request({ taskType, payload, wait }: TransformRequest, traceId: string) {
    await state.set('media.result', traceId, { status: 'pending' })
    await enqueue({ taskType, payload, traceId })

    if (wait === false) return { status: 202 as const, body: { jobId: traceId } }

    const deadline = Date.now() + TIMEOUT_MS

    while (Date.now() < deadline) {
      const result = await state.get<Result>('media.result', traceId)

      if (result?.status === 'done') {
        await state.delete('media.result', traceId) // cleanup
        return { status: 200 as const, body: { streamPath: result.streamPath!, key: result.key, contentType: result.contentType!, byteLength: result.byteLength! } }
      }

      if (result?.status === 'error') {
        await state.delete('media.result', traceId)
        return { status: 500 as const, body: { error: 'Media transform failed' } }
      }

      await new Promise((res) => setTimeout(res, POLL_INTERVAL_MS))
    }

    return { status: 504 as const, body: { error: 'Timed out waiting for media transform' } }
  }

  /** Where a queued transform stands. A finished one is dropped once read with `ack`, so the state does not pile up. */
  async function status(jobId: string, ack = false) {
    const result = await state.get<Result>('media.result', jobId)
    if (!result) return { status: 404 as const, body: { error: 'Unknown transform job' } }
    if (ack && (result.status === 'done' || result.status === 'error')) await state.delete('media.result', jobId)
    return { status: 200 as const, body: result }
  }

  async function run({ taskType, payload }: TransformRequest, traceId: string) {
    const { cacheKey, mediaOriginId, modifiers } = payload

    log.info(`[MediaTransformer] Starting task: ${taskType}`, { mediaOriginId, cacheKey })

    const mediaId = encodeURI(mediaOriginId).replaceAll('/', '_')
    const sourcePath = `./static/source/${mediaId}`
    const storageSourceKey = `source/${mediaId}`

    await ensureDir('./static/source')

    try {
      if (!(await fs.hasItem(storageSourceKey))) {
        log.info(`[MediaTransformer] Downloading source from storage: ${mediaOriginId}`)

        const { stream } = await s3GetFileStream(s3Drive, encodeURI(mediaOriginId), import.meta.env.III_MMEDIA_DRIVE_S3_ENDPOINT, import.meta.env.III_MMEDIA_DRIVE_S3_BUCKET)

        // Stream storage content directly to local disk
        await stream.pipeTo(Writable.toWeb(createWriteStream(sourcePath)))
      }

      let finalStreamPath: string
      let finalKey: string | undefined
      let contentType: string
      let byteLength = 0

      // 3. Execution Branching
      if (taskType === 'transform:image') {
        const mimeType = mime.lookup(sourcePath)
        const isVideoSource = typeof mimeType === 'string' && mimeType.startsWith('video/')

        let processingInput = sourcePath
        if (isVideoSource) {
          log.info(`[MediaTransformer:Image] Extracting thumbnail from video source`)
          await ensureDir('./static/thumbnail')
          await generateThumbnail(sourcePath, './static/thumbnail', '00:00:00.500')
          processingInput = `./static/thumbnail/${mediaId.replace(/\.[^/.]+$/, '.jpg')}`
        }
        const data = await transcodeImage(processingInput, modifiers)

        // Ensure data is a Buffer and save to storage
        const fileBuffer = Buffer.isBuffer(data) ? data : Buffer.from(data as any)
        await fs.setItemRaw(cacheKey, fileBuffer)

        finalStreamPath = `./static/${cacheKey}`
        contentType = (typeof modifiers.format === 'string' && mime.contentType(modifiers.format)) || 'image/jpeg'
      } else {
        // Video-specific logic: DASH output lives in its own folder per cacheKey. It is built beside it and moved into
        // place only when complete, so a folder at the cache key always holds a whole video (never a failed attempt).
        const videoOutputDir = `./static/${cacheKey}`
        const workDir = `${videoOutputDir}.tmp-${traceId}`

        await rm(workDir, { recursive: true, force: true })
        await mkdir(workDir, { recursive: true })
        try {
          await transcodeVideo(sourcePath, workDir, ({ percent, etaSec }) => {
            void state.set('media.result', traceId, { status: 'processing', progress: percent, ...(etaSec === undefined ? {} : { etaSec }) })
          })
          await rm(videoOutputDir, { recursive: true, force: true })
          await rename(workDir, videoOutputDir)
        } catch (error) {
          await rm(workDir, { recursive: true, force: true })
          throw error
        }
        const mpdFile = path.join(videoOutputDir, `${path.basename(mediaOriginId.split('_').at(-1)!, path.extname(mediaOriginId))}.mpd`)

        // Publish the manifest and its segments to the CDN bucket (the manifest last), where players fetch them
        const manifest = path.basename(mpdFile)
        await s3PutDirectory(s3Cdn, videoOutputDir, cacheKey, [manifest])

        finalKey = `${cacheKey}/${manifest}`
        finalStreamPath = mpdFile
        contentType = 'application/dash+xml'
        byteLength = (await stat(mpdFile)).size
      }

      if (taskType === 'transform:image') {
        byteLength = ((await fs.getMeta(cacheKey))?.size as number) || 0
      }

      const response = { streamPath: finalStreamPath, ...(finalKey ? { key: finalKey } : {}), contentType, byteLength }

      log.info(`[MediaTransformer] Task successful`, response)

      await state.set('media.result', traceId, { status: 'done', ...response })
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : String(error)
      if (errorMessage.includes('VipsJpeg: premature end of JPEG image')) {
        log.warn(`[MediaTransformer] Corrupted source detected. Purging: ${storageSourceKey}`)
        await fs.removeItem(storageSourceKey)
      }

      log.error(`[MediaTransformer] Fatal error during transformation`, { error: errorMessage })

      // Only report failure to the API once the final retry has failed
      const attempts = ((await state.get<number>('media.attempts', traceId)) ?? 0) + 1
      if (attempts > TRANSFORM_MAX_RETRIES) {
        await state.set('media.result', traceId, { status: 'error', error: shortReason(errorMessage) })
        await state.delete('media.attempts', traceId)
      } else {
        await state.set('media.attempts', traceId, attempts)
      }

      throw error
    } finally {
      // 4. Memory Management
      try {
        if (typeof Bun !== 'undefined') {
          Bun.gc()
        }
      } catch {
        // Ignore GC errors
      }
    }
  }

  return { request, run, status }
}

/** The first line of a failure, without ffmpeg's banner and options, for the status shown to a user. */
function shortReason(message: string) {
  if (message.includes('SIGKILL')) return 'The encoder was stopped, most likely for lack of memory'
  return message.split('\n')[0]!.slice(0, 200)
}
