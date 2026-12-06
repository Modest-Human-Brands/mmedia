// GET /media/:mediaId/metadata, independent of the runtime that serves it.
import { createWriteStream } from 'node:fs'
import { rm } from 'node:fs/promises'
import { Writable } from 'node:stream'
import { z } from 'zod'
import ensureDir from './ensure-dir'
import getMediaMetadata from './get-media-metadata'
import { log } from './log'
import s3Drive from './s3-drive'
import s3GetAllFiles from './s3-get-all-files'
import s3GetFileStream from './s3-get-file-stream'

const THUMBNAIL_SIZE = '400x400'

export const mediaSchema = z.object({
  slug: z.string(),
  type: z.enum(['photo', 'video', 'audio']),
  title: z.string(),
  thumbnailUrl: z.string(),
  metadata: z.object({
    size: z.number(),
    bitDepth: z.union([z.string(), z.number()]).optional(),
    resolution: z.string().optional(),
    aspectRatio: z.string().optional(),
    fps: z.number().optional(),
    camera: z.string().optional(),
    lens: z.string().optional(),
    location: z
      .object({
        lat: z.number(),
        lng: z.number(),
      })
      .optional(),
  }),
})

export default async function mediaMetadata(mediaId: string, headers: Record<string, string | string[] | undefined>) {
  const header = Object.entries(headers).find(([name]) => name.toLowerCase() === 'x-org-id')?.[1]
  const orgId = Array.isArray(header) ? header[0] : header
  if (!orgId || !/^[\w-]+$/.test(orgId)) {
    return { status: 400 as const, body: { error: 'x-org-id header required' } }
  }

  log.info('Fetching media', { mediaId, orgId })

  let localPath: string | undefined

  try {
    const keys = await s3GetAllFiles(
      s3Drive,
      {
        endpoint: import.meta.env.MOTIA_MMEDIA_DRIVE_S3_ENDPOINT!,
        bucket: import.meta.env.MOTIA_MMEDIA_DRIVE_S3_BUCKET!,
      },
      { prefix: `processed/${orgId}/` }
    )

    // processed/<orgId>/<projectId>/<mediaId>.<ext>
    const key = keys.find((k) => {
      const filename = k.split('/').pop() || ''
      const dotIndex = filename.lastIndexOf('.')
      return (dotIndex > 0 ? filename.slice(0, dotIndex) : filename) === mediaId
    })

    if (!key) return { status: 404 as const, body: { error: `Media not found: ${mediaId}` } }

    const ext = key.slice(key.lastIndexOf('.'))
    localPath = `./static/metadata/${mediaId}${ext}`

    await ensureDir('./static/metadata')
    const { stream } = await s3GetFileStream(s3Drive, encodeURI(key), import.meta.env.MOTIA_MMEDIA_DRIVE_S3_ENDPOINT, import.meta.env.MOTIA_MMEDIA_DRIVE_S3_BUCKET)
    await stream.pipeTo(Writable.toWeb(createWriteStream(localPath)))

    const { kind, format, stream: mediaStream } = await getMediaMetadata(localPath)

    return {
      status: 200 as const,
      body: {
        slug: mediaId,
        type: kind,
        title: mediaId,
        thumbnailUrl: `${import.meta.env.MOTIA_MMEDIA_SITE_URL}/media/image/s_${THUMBNAIL_SIZE}/${mediaId}`,
        metadata: {
          size: format.size,
          bitDepth: format.bitDepth,
          resolution: format.resolution,
          aspectRatio: format.aspectRatio,
          fps: mediaStream?.frameRate,
          camera: format.camera,
          lens: format.lens,
          location: format.location,
        },
      },
    }
  } catch (error) {
    log.error('Failed to extract media metadata', { error: error instanceof Error ? error.message : String(error) })
    return { status: 500 as const, body: { error: 'Internal Server Error while extracting metadata' } }
  } finally {
    if (localPath) await rm(localPath, { force: true }).catch(() => {})
  }
}
