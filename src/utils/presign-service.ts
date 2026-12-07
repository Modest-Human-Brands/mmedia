// POST /upload/presign: signed PUT URLs for the drive bucket, so MDrive itself needs no write access to it.
import { z } from 'zod'
import s3Drive from './s3-drive'

export const MAX_PRESIGN_FILES = 100
const DEFAULT_EXPIRES_IN = 3600
const MAX_EXPIRES_IN = 24 * 3600

export const presignRequestSchema = z.object({
  files: z
    .array(
      z.object({
        // Only the upload area: what MMedia then moves to processed/
        key: z.string().regex(/^upload\/[^/\s]+\/[^/\s]+\/[^/\s]+$/, 'key must be upload/<orgSlug>/<projectKey>/<name>.<ext>'),
        mimeType: z.string().min(1),
      })
    )
    .min(1)
    .max(MAX_PRESIGN_FILES),
  expiresIn: z.number().int().min(60).max(MAX_EXPIRES_IN).default(DEFAULT_EXPIRES_IN),
})

export type PresignRequest = z.infer<typeof presignRequestSchema>

/** The origin the browser uses to reach the bucket (differs from the internal endpoint with a local store). */
const publicEndpoint = () => (import.meta.env.III_MMEDIA_DRIVE_S3_PUBLIC_ENDPOINT || import.meta.env.III_MMEDIA_DRIVE_S3_ENDPOINT || '').replace(/\/$/, '')

export async function presign({ files, expiresIn }: PresignRequest) {
  const bucketUrl = `${publicEndpoint()}/${import.meta.env.III_MMEDIA_DRIVE_S3_BUCKET}`

  const uploads = await Promise.all(
    files.map(async ({ key, mimeType }) => {
      const signed = await s3Drive.sign(new Request(`${bucketUrl}/${key}?X-Amz-Expires=${expiresIn}`, { method: 'PUT', headers: { 'Content-Type': mimeType } }), { aws: { signQuery: true } })
      return { key, uploadUrl: signed.url.toString() }
    })
  )

  return { status: 200 as const, body: { expiresIn, uploads } }
}
