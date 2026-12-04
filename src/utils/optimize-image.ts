import { rename, rm, stat } from 'node:fs/promises'
import sharp from 'sharp'

import { PermanentError } from './safe-download'
import type { OptimizeOutput, OptimizePreset } from './optimize-job'

const AVIF_QUALITY: Record<OptimizePreset, number> = { lossless: 85, balanced: 60, compressed: 40 }

const SOURCE_TYPES: Record<string, { contentType: string; extension: string }> = {
  jpeg: { contentType: 'image/jpeg', extension: 'jpg' },
  png: { contentType: 'image/png', extension: 'png' },
  webp: { contentType: 'image/webp', extension: 'webp' },
  gif: { contentType: 'image/gif', extension: 'gif' },
  tiff: { contentType: 'image/tiff', extension: 'tiff' },
  avif: { contentType: 'image/avif', extension: 'avif' },
}

/**
 * Re-encodes an image to AVIF at the same resolution. When AVIF cannot keep a property of the
 * source, or would not be smaller, the original file becomes the output (passthrough).
 */
export default async function optimizeImage(sourcePath: string, directory: string, preset: OptimizePreset) {
  const meta = await sharp(sourcePath)
    .metadata()
    .catch(() => {
      throw new PermanentError('unsupported media type: only images can be optimized in this version')
    })
  const format = meta.format === 'heif' && meta.compression === 'av1' ? 'avif' : (meta.format ?? '')
  const sourceType = SOURCE_TYPES[format]
  if (!sourceType || !meta.width || !meta.height) throw new PermanentError(`unsupported image format: ${format || 'unknown'}`)

  const sourceSize = (await stat(sourcePath)).size
  const rotated = (meta.orientation ?? 1) >= 5
  const input = { size: sourceSize, format, width: rotated ? meta.height : meta.width, height: rotated ? meta.width : meta.height }

  const keepOriginal = async (reason: string) => {
    const path = `${directory}/output.${sourceType.extension}`
    await rename(sourcePath, path)
    const output: OptimizeOutput = { path, size: sourceSize, format, contentType: sourceType.contentType, extension: sourceType.extension, passthrough: true, reason }
    return { input, output }
  }

  if ((meta.pages ?? 1) > 1) return keepOriginal('animated or multi-page images are not converted yet')
  if (meta.depth !== 'uchar') return keepOriginal('the AVIF encoder cannot keep a bit depth above 8')
  if (meta.space === 'cmyk') return keepOriginal('the AVIF encoder cannot keep CMYK colour')

  const path = `${directory}/output.avif`
  const info = await sharp(sourcePath).autoOrient().keepMetadata().avif({ quality: AVIF_QUALITY[preset], chromaSubsampling: '4:4:4', effort: 4 }).toFile(path)

  if (info.size >= sourceSize) {
    await rm(path)
    return keepOriginal('re-encoding would not make the file smaller')
  }

  await rm(sourcePath)
  const output: OptimizeOutput = { path, size: info.size, format: 'avif', contentType: 'image/avif', extension: 'avif', passthrough: false }
  return { input, output }
}
