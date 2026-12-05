import { rename, rm, stat } from 'node:fs/promises'
import sharp from 'sharp'

import imageSsim from './image-ssim'
import { minimumSsim, NOT_VISUALLY_LOSSLESS, roundSsim } from './quality-gate'
import { stallMs, type JobControl } from './job-control'
import { PermanentError } from './safe-download'
import type { OptimizeOutput, OptimizePreset } from './optimize-job'

/** Qualities tried in order; only `lossless` has more than one, stepping up until it passes the SSIM gate */
const AVIF_QUALITY: Record<OptimizePreset, number[]> = { lossless: [85, 90, 95], balanced: [60], compressed: [40] }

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
export default async function optimizeImage(sourcePath: string, directory: string, preset: OptimizePreset, control: JobControl) {
  const meta = await sharp(sourcePath)
    .metadata()
    .catch(() => {
      throw new PermanentError('unsupported media type')
    })
  const format = meta.format === 'heif' && meta.compression === 'av1' ? 'avif' : (meta.format ?? '')
  const sourceType = SOURCE_TYPES[format]
  if (!sourceType || !meta.width || !meta.height) throw new PermanentError(`unsupported image format: ${format || 'unknown'}`)

  const sourceSize = (await stat(sourcePath)).size
  const rotated = (meta.orientation ?? 1) >= 5
  const input = { type: 'image' as const, size: sourceSize, format, width: rotated ? meta.height : meta.width, height: rotated ? meta.width : meta.height }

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
  const minimum = minimumSsim(preset)
  for (const quality of AVIF_QUALITY[preset]) {
    control.throwIfExpired()
    control.report({ stage: 'encoding' })
    const info = await sharp(sourcePath)
      .autoOrient()
      .keepMetadata()
      .avif({ quality, chromaSubsampling: '4:4:4', effort: 4 })
      // sharp reports no progress, so the stall limit bounds each whole encode
      .timeout({ seconds: Math.ceil(stallMs() / 1000) })
      .toFile(path)
    // Higher qualities are only larger, so stop at the first result that does not shrink the file
    if (info.size >= sourceSize) {
      await rm(path)
      return keepOriginal(minimum ? NOT_VISUALLY_LOSSLESS : 're-encoding would not make the file smaller')
    }

    if (minimum) control.report({ stage: 'checking' })
    const ssim = minimum ? await imageSsim(sourcePath, path) : undefined
    if (minimum && ssim! < minimum) continue

    await rm(sourcePath)
    const output: OptimizeOutput = {
      path,
      size: info.size,
      format: 'avif',
      contentType: 'image/avif',
      extension: 'avif',
      passthrough: false,
      encoder: 'libaom',
      quality,
      ssim: ssim && roundSsim(ssim),
    }
    return { input, output }
  }

  await rm(path)
  return keepOriginal(NOT_VISUALLY_LOSSLESS)
}
