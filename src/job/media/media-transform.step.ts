import { type Handlers, logger, queue, stateManager, type StepConfig } from 'motia'
import { z } from 'zod'
import mime from 'mime-types'
import { createWriteStream } from 'node:fs'
import { mkdir, stat } from 'node:fs/promises'
import { Writable } from 'node:stream'
import { createStorage } from 'unstorage'
import fsDriver from 'unstorage/drivers/fs'

import transcodeImage from 'src/utils/transcode-image'
import transcodeVideo from 'src/utils/transcode-video'
import ensureDir from 'src/utils/ensure-dir'
import generateThumbnail from 'src/utils/generate-thumbnail'
import s3GetFileStream from 'src/utils/s3-get-file-stream'
import s3Drive from 'src/utils/s3-drive'
import { logEncoders } from 'src/utils/hw-encoders'
import 'src/utils/motia-log'

const fs = createStorage({
  driver: fsDriver({ base: './static' }),
})

const MAX_RETRIES = 3

// One line at startup: which hardware encoders this node can use
void logEncoders()

export const config = {
  name: 'MediaTransformWorker',
  description: 'Image and video transcoding',
  flows: ['media-transform-flow'],
  triggers: [
    queue('media.transform', {
      config: { maxRetries: MAX_RETRIES, concurrency: 2 },
      input: z.object({
        taskType: z.enum(['transform:image', 'transform:video']),
        payload: z.object({
          cacheKey: z.string(),
          mediaOriginId: z.string(),
          modifiers: z.record(z.string(), z.string()),
        }),
      }),
    }),
  ],
} as const satisfies StepConfig

export const handler: Handlers<typeof config> = async (input, { traceId }) => {
  const { taskType, payload } = input as { taskType: string; payload: { cacheKey: string; mediaOriginId: string; modifiers: Record<string, string> } }
  const { cacheKey, mediaOriginId, modifiers } = payload

  logger.debug(`[MediaTransformer] Starting task: ${taskType}`, { mediaOriginId, cacheKey })

  const mediaId = encodeURI(mediaOriginId).replaceAll('/', '_')
  const sourcePath = `./static/source/${mediaId}`
  const storageSourceKey = `source/${mediaId}`

  await ensureDir('./static/source')

  try {
    if (!(await fs.hasItem(storageSourceKey))) {
      logger.info(`[MediaTransformer] Downloading source from storage: ${mediaOriginId}`)

      const { stream } = await s3GetFileStream(s3Drive, encodeURI(mediaOriginId), import.meta.env.MOTIA_MMEDIA_DRIVE_S3_ENDPOINT, import.meta.env.MOTIA_MMEDIA_DRIVE_S3_BUCKET)

      // Stream storage content directly to local disk
      await stream.pipeTo(Writable.toWeb(createWriteStream(sourcePath)))
    }

    let finalStreamPath: string
    let contentType: string
    let byteLength = 0

    // 3. Execution Branching
    if (taskType === 'transform:image') {
      const mimeType = mime.lookup(sourcePath)
      const isVideoSource = typeof mimeType === 'string' && mimeType.startsWith('video/')

      let processingInput = sourcePath
      if (isVideoSource) {
        logger.info(`[MediaTransformer:Image] Extracting thumbnail from video source`)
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
      // Video-specific logic: DASH output lives in its own folder per cacheKey
      const videoOutputDir = `./static/${cacheKey}`

      await mkdir(videoOutputDir, { recursive: true })
      const { mpdFile } = await transcodeVideo(sourcePath, videoOutputDir)

      finalStreamPath = mpdFile
      contentType = 'application/dash+xml'
      byteLength = (await stat(mpdFile)).size
    }

    if (taskType === 'transform:image') {
      byteLength = ((await fs.getMeta(cacheKey))?.size as number) || 0
    }

    const response = {
      streamPath: finalStreamPath,
      contentType,
      byteLength,
    }

    logger.info(`[MediaTransformer] Task successful`, response)

    await stateManager.set('media.result', traceId, {
      status: 'done',
      streamPath: response.streamPath,
      contentType,
      byteLength: response.byteLength,
    })
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error)
    if (errorMessage.includes('VipsJpeg: premature end of JPEG image')) {
      logger.warn(`[MediaTransformer] Corrupted source detected. Purging: ${storageSourceKey}`)
      await fs.removeItem(storageSourceKey)
    }

    logger.error(`[MediaTransformer] Fatal error during transformation`, error)

    // Only report failure to the API once the final retry has failed
    const attempts = ((await stateManager.get<number>('media.attempts', traceId)) ?? 0) + 1
    if (attempts > MAX_RETRIES) {
      await stateManager.set('media.result', traceId, { status: 'error' })
      await stateManager.delete('media.attempts', traceId)
    } else {
      await stateManager.set('media.attempts', traceId, attempts)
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
