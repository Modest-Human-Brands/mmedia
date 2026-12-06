// POST /webhook/media/uploads and its worker, independent of the runtime that serves them.
import { createWriteStream } from 'node:fs'
import { Readable, Writable } from 'node:stream'
import { createStorage } from 'unstorage'
import fsDriver from 'unstorage/drivers/fs'
import s3Driver from 'unstorage/drivers/s3'
import { z } from 'zod'
import ensureDir from './ensure-dir'
import getMediaMetadata from './get-media-metadata'
import { log } from './log'
import notifyDrive from './notify-drive'
import s3Drive from './s3-drive'
import s3GetAllFiles from './s3-get-all-files'
import s3GetFileStream from './s3-get-file-stream'
import s3PutFileStream from './s3-put-file-stream'

const fs = createStorage({
  driver: fsDriver({ base: './static' }),
})

const s3DriveStorage = createStorage({
  driver: s3Driver({
    accessKeyId: process.env.MOTIA_MMEDIA_DRIVE_S3_ACCESS_KEY_ID!,
    secretAccessKey: process.env.MOTIA_MMEDIA_DRIVE_S3_SECRET_ACCESS_KEY!,
    endpoint: process.env.MOTIA_MMEDIA_DRIVE_S3_ENDPOINT!,
    bucket: process.env.MOTIA_MMEDIA_DRIVE_S3_BUCKET!,
    region: process.env.MOTIA_MMEDIA_DRIVE_S3_REGION || 'auto',
  }),
})

export const uploadEventSchema = z.object({ Records: z.array(z.object({ s3: z.any() })) })

export const uploadJobSchema = z.object({
  bucket: z.string(),
  sourceKey: z.string(),
  orgId: z.string(),
  projectId: z.string(),
  filename: z.string(),
})
export type UploadJob = z.infer<typeof uploadJobSchema>

export default function createUploadService(enqueue: (job: UploadJob) => Promise<unknown>) {
  async function receive(body: unknown) {
    const event = body as { Records?: { s3: { bucket: { name: string }; object: { key: string; size: number } } }[] } | null
    const record = event?.Records?.[0]
    if (!record) {
      return { status: 400 as const, body: { error: 'Invalid or missing S3-style Records payload' } }
    }

    const bucketName = record.s3.bucket.name
    const key = record.s3.object.key

    // Only react to uploads: writes under processed/ (our own output) must not re-trigger the pipeline
    const [prefix, orgId, projectId, filename] = key.split('/')
    if (prefix !== 'upload') {
      log.info('Ignoring object outside upload/', { key })
      return { status: 202 as const, body: { success: true, ignored: true, message: 'Ignored: not an upload key' } }
    }

    if (!orgId || !projectId || !filename) {
      return { status: 400 as const, body: { error: 'Key must be upload/<orgSlug>/<projectKey>/<name>.<ext>' } }
    }

    try {
      // Notify the central state webhook that the file was caught and verification processing has begun
      await notifyDrive({ filename, projectId, status: 'processing', progressPercent: 20, error: null, data: null })
    } catch (error_: any) {
      log.error('Failed to notify status webhook about initial processing entry state', { error: error_.message })
    }

    // Hand the file to the background worker
    await enqueue({ bucket: bucketName, sourceKey: key, orgId, projectId, filename })

    log.info('Successfully handed off file upload to background queues extraction step', { filename })

    return { status: 202 as const, body: { success: true, message: 'Dispatched optimization request' } }
  }

  /** Extracts the metadata of an upload and copies it to the processed/ prefix. Throws so the queue can retry. */
  async function run({ sourceKey, orgId, projectId, filename }: UploadJob) {
    // MDrive owns the file name; the processed object keeps it unchanged
    const destinationKey = `processed/${orgId}/${projectId}/${filename}`

    // Retries and duplicate storage events: skip the copy if a previous run already wrote the processed file
    const processedExists = (
      await s3GetAllFiles(
        s3Drive,
        {
          endpoint: import.meta.env.MOTIA_MMEDIA_DRIVE_S3_ENDPOINT!,
          bucket: import.meta.env.MOTIA_MMEDIA_DRIVE_S3_BUCKET!,
        },
        { prefix: destinationKey }
      )
    ).includes(destinationKey)

    const readKey = processedExists ? destinationKey : sourceKey
    const mediaId = encodeURI(readKey).replaceAll('/', '_')
    const sourcePath = `./static/source/${mediaId}`
    const storageSourceKey = `source/${mediaId}`

    try {
      await ensureDir('./static/source')

      const { stream } = await s3GetFileStream(s3Drive, encodeURI(readKey), import.meta.env.MOTIA_MMEDIA_DRIVE_S3_ENDPOINT, import.meta.env.MOTIA_MMEDIA_DRIVE_S3_BUCKET)

      await stream.pipeTo(Writable.toWeb(createWriteStream(sourcePath)))

      const metadata = await getMediaMetadata(sourcePath)
      log.info('Metadata extraction complete', { mediaKind: metadata.kind })

      // Webhook Notification: Phase 1 Complete (60%)
      await notifyDrive({ filename, projectId, status: 'processing', progressPercent: 60, error: null, data: { metadata } })

      if (!processedExists) {
        const fileBuffer = await fs.getItemRaw(storageSourceKey)
        const fileStream = Readable.toWeb(Readable.from(fileBuffer))

        await s3PutFileStream(s3Drive, destinationKey, fileStream, fileBuffer ? fileBuffer.byteLength : 0, {
          endpoint: import.meta.env.MOTIA_MMEDIA_DRIVE_S3_ENDPOINT,
          bucket: import.meta.env.MOTIA_MMEDIA_DRIVE_S3_BUCKET,
        })
      }

      // Webhook Notification: Phase 2 Complete (100%)
      await notifyDrive({ filename, projectId, status: 'completed', progressPercent: 100, error: null, data: null })

      // Remove the upload copy only after the callback succeeded, so a failed callback never leaves a processed file with no record
      await s3DriveStorage.del(sourceKey).catch((error_) => {
        log.error('Failed to delete upload copy after processing', { sourceKey, error: error_.message })
      })
    } catch (error: any) {
      console.error(error)

      // Notify status webhook about processing failure
      await notifyDrive({
        filename,
        projectId,
        status: 'failed',
        progressPercent: 100,
        error: error.message || 'Processing execution pipeline error failed.',
        data: null,
      }).catch((error_) => {
        log.error('Failed to notify status webhook about processing error state', { fetchErr: error_.message })
      })

      // Rethrow so the queue can retry
      throw error
    } finally {
      await fs.removeItem(storageSourceKey).catch(() => {})
    }
  }

  return { receive, run }
}
