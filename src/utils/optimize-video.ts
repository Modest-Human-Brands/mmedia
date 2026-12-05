import { rename, rm, stat } from 'node:fs/promises'

import { LOSSLESS_AUDIO, MAX_OPUS_CHANNELS, opusArgs, targetKbps } from './audio-codec'
import encodeLock from './encode-lock'
import { getFunctionalEncoders } from './hw-encoders'
import { JobLimitError, type JobControl } from './job-control'
import optimizeAudio from './optimize-audio'
import probeMedia, { SAFE_INPUT, videoStreams, type ProbeStream } from './media-probe'
import { minimumSsim, NOT_VISUALLY_LOSSLESS, roundSsim } from './quality-gate'
import runFfmpeg from './run-ffmpeg'
import { PermanentError } from './safe-download'
import type { OptimizeInput, OptimizeOutput, OptimizePreset } from './optimize-job'

type Encoder = 'av1_nvenc' | 'libsvtav1'

/**
 * Constant-quality values tried in order; only `lossless` has more than one, stepping up until it passes
 * the SSIM gate. NVENC values are matched to SVT-AV1's by measured SSIM.
 */
const QUALITY: Record<Encoder, Record<OptimizePreset, number[]>> = {
  libsvtav1: { lossless: [20, 16, 12], balanced: [30], compressed: [40] },
  av1_nvenc: { lossless: [22, 18, 14], balanced: [30], compressed: [40] },
}
const SVT_PRESET = '6'
/**
 * An attempt this far below the SSIM gate is not rescued by the encoder's remaining quality steps, so they are
 * skipped. About 1.7x the largest gap that a later step was measured to close.
 */
const HOPELESS_GAP: Record<Encoder, number> = { libsvtav1: 0.04, av1_nvenc: 0.08 }

const MP4_AUDIO = new Set(['aac', 'opus', 'mp3', 'ac3', 'eac3', 'alac', 'flac'])
const TEXT_SUBTITLES = new Set(['mov_text', 'subrip', 'webvtt'])

function sourceType(formatName: string) {
  if (formatName.includes('mp4')) return { format: 'mp4', contentType: 'video/mp4' }
  if (formatName.includes('matroska')) return { format: 'mkv', contentType: 'video/x-matroska' }
  if (formatName === 'avi') return { format: 'avi', contentType: 'video/x-msvideo' }
  if (formatName === 'mpegts') return { format: 'ts', contentType: 'video/mp2t' }
  if (formatName === 'flv') return { format: 'flv', contentType: 'video/x-flv' }
  if (formatName === 'asf') return { format: 'wmv', contentType: 'video/x-ms-wmv' }
  if (formatName === 'ogg') return { format: 'ogv', contentType: 'video/ogg' }
  return { format: 'mpg', contentType: 'video/mpeg' }
}

const rotationOf = (stream: ProbeStream) => stream.side_data_list?.find((data) => data.rotation !== undefined)?.rotation ?? 0

/** Why the AV1 encoder could not keep this source as it is, if so. */
function cannotKeep(video: ProbeStream, videoTracks: number, subtitles: ProbeStream[]) {
  const pixelFormat = video.pix_fmt ?? ''
  if (videoTracks > 1) return 'files with several video tracks are not converted'
  if (!['yuv420p', 'yuvj420p', 'yuv420p10le'].includes(pixelFormat)) return `the AV1 encoder cannot keep the ${pixelFormat || 'unknown'} pixel format`
  if (video.field_order && !['progressive', 'unknown'].includes(video.field_order)) return 'interlaced video is not converted'
  if (video.width! % 2 !== 0 || video.height! % 2 !== 0) return 'odd frame dimensions cannot be kept in 4:2:0'
  if (video.side_data_list?.some((data) => data.side_data_type?.includes('DOVI'))) return 'Dolby Vision metadata cannot be kept'
  if (subtitles.some((stream) => !TEXT_SUBTITLES.has(stream.codec_name ?? ''))) return 'a subtitle track cannot be carried into MP4'
}

function encoderArgs(encoder: Encoder, quality: number, tenBit: boolean) {
  if (encoder === 'libsvtav1') return ['-c:v:0', encoder, '-preset', SVT_PRESET, '-crf', String(quality), '-pix_fmt', tenBit ? 'yuv420p10le' : 'yuv420p']
  return ['-c:v:0', encoder, '-preset', 'p6', '-rc', 'vbr', '-cq', String(quality), '-b:v:0', '0', '-pix_fmt', tenBit ? 'p010le' : 'yuv420p']
}

/** Mean SSIM of every frame of the output against the source (both autorotated). */
async function videoSsim(output: string, source: string, videoIndex: number, control: JobControl, duration?: number) {
  const graph = `[0:v:0]setpts=PTS-STARTPTS[a];[1:${videoIndex}]setpts=PTS-STARTPTS[b];[a][b]ssim`
  const { stderr } = await runFfmpeg(['-hide_banner', ...SAFE_INPUT, '-i', output, ...SAFE_INPUT, '-i', source, '-lavfi', graph, '-f', 'null', '-'], control, 'checking', duration)
  const match = /SSIM.*All:([\d.]+)/.exec(String(stderr))
  if (!match) throw new Error('could not measure SSIM')
  return Number(match[1])
}

function colourArgs(video: ProbeStream) {
  const args: string[] = []
  const range = video.pix_fmt === 'yuvj420p' ? 'pc' : video.color_range
  for (const [flag, value] of [
    ['-color_range', range],
    ['-colorspace', video.color_space],
    ['-color_trc', video.color_transfer],
    ['-color_primaries', video.color_primaries],
  ] as const) {
    if (value && value !== 'unknown') args.push(flag, value)
  }
  return args
}

/** Opus for lossy targets; tracks already at or below the target are copied so they never grow or degrade. */
function audioArgs(streams: ProbeStream[], preset: OptimizePreset) {
  return streams.flatMap((stream, i) => {
    const codec = stream.codec_name ?? ''
    const channels = stream.channels ?? 2
    const sourceKbps = Number(stream.bit_rate ?? 0) / 1000
    const map = ['-map', `0:${stream.index}`]
    const copy = [...map, `-c:a:${i}`, 'copy']

    if (preset === 'lossless' && LOSSLESS_AUDIO.test(codec)) return /^pcm_[su](8|16|24)/.test(codec) ? [...map, `-c:a:${i}`, 'flac'] : copy
    if (MP4_AUDIO.has(codec) && sourceKbps > 0 && sourceKbps <= targetKbps(preset, channels)) return copy
    if (channels > MAX_OPUS_CHANNELS) return copy

    return [...map, ...opusArgs(i, channels, preset)]
  })
}

/**
 * Re-encodes a video to a single AV1 MP4 with the source's resolution, frame timing, bit depth and
 * colour. When that cannot be kept, or the result is not smaller, the original becomes the output.
 */
export default async function optimizeVideo(sourcePath: string, directory: string, preset: OptimizePreset, control: JobControl) {
  const probe = await probeMedia(sourcePath)
  const { format, streams } = probe
  const videos = videoStreams(probe)
  const video = videos[0]
  if (!video?.width || !video.height) {
    if (streams.some((stream) => stream.codec_type === 'audio')) return optimizeAudio(sourcePath, directory, preset, probe, control)
    throw new PermanentError('unsupported media type')
  }

  const type = sourceType(format.format_name)
  const sourceSize = (await stat(sourcePath)).size
  const rotated = Math.abs(rotationOf(video)) % 180 === 90
  const [frames, seconds] = (video.avg_frame_rate ?? '').split('/').map(Number)
  const input: OptimizeInput = {
    type: 'video',
    size: sourceSize,
    format: type.format,
    width: rotated ? video.height : video.width,
    height: rotated ? video.width : video.height,
    duration: Number(format.duration) || undefined,
    frameRate: frames && seconds ? Math.round((frames / seconds) * 1000) / 1000 : undefined,
  }

  const keepOriginal = async (reason: string) => {
    const path = `${directory}/output.${type.format}`
    await rename(sourcePath, path)
    const output: OptimizeOutput = { path, size: sourceSize, format: type.format, contentType: type.contentType, extension: type.format, passthrough: true, reason }
    return { input, output }
  }

  const subtitles = streams.filter((stream) => stream.codec_type === 'subtitle')
  const reason = cannotKeep(video, videos.length, subtitles)
  if (reason) return keepOriginal(reason)

  const audio = streams.filter((stream) => stream.codec_type === 'audio')
  const covers = streams.filter((stream) => stream.disposition?.attached_pic)
  const notes = streams.some((stream) => stream.codec_type === 'data' || stream.codec_type === 'attachment') ? ['data or attachment tracks were not carried over'] : undefined

  const path = `${directory}/output.mp4`
  const buildArgs = (encoder: Encoder, quality: number) => [
    '-y',
    '-v',
    'error',
    ...SAFE_INPUT,
    '-i',
    sourcePath,
    '-map',
    `0:${video.index}`,
    ...audioArgs(audio, preset),
    ...subtitles.flatMap((stream) => ['-map', `0:${stream.index}`]),
    ...covers.flatMap((stream) => ['-map', `0:${stream.index}`]),
    '-map_metadata',
    '0',
    ...encoderArgs(encoder, quality, video.pix_fmt === 'yuv420p10le'),
    // Keep every source frame at its own timestamp
    '-fps_mode:v:0',
    'passthrough',
    ...colourArgs(video),
    ...(subtitles.length > 0 ? ['-c:s', 'mov_text'] : []),
    ...covers.flatMap((_, i) => [`-c:v:${i + 1}`, 'copy', `-disposition:v:${i + 1}`, 'attached_pic']),
    '-movflags',
    '+faststart',
    path,
  ]

  // NVENC when the node has it (see MOTIA_MMEDIA_HW_ACCEL), with software as the fallback
  const encoders: Encoder[] = (await getFunctionalEncoders()).has('av1_nvenc') ? ['av1_nvenc', 'libsvtav1'] : ['libsvtav1']
  const minimum = minimumSsim(preset)

  // Waiting for the encoder does not count against the job's time limit
  control.report({ stage: 'waiting' })
  control.pause()
  const best = await encodeLock(async () => {
    control.resume()
    for (const encoder of encoders) {
      for (const quality of QUALITY[encoder][preset]) {
        try {
          await runFfmpeg(buildArgs(encoder, quality), control, 'encoding', input.duration)
        } catch (error) {
          if (error instanceof JobLimitError) throw error
          // Hardware is not marked as failed here: some inputs are simply outside what NVENC accepts
          console.error(error)
          if (encoder === 'libsvtav1') throw new PermanentError('video encoding failed')
          break
        }
        const { size } = await stat(path)
        if (size >= sourceSize) break

        const ssim = minimum ? await videoSsim(path, sourcePath, video.index, control, input.duration) : undefined
        if (minimum && ssim! < minimum) {
          if (minimum - ssim! <= HOPELESS_GAP[encoder]) continue
          console.log(`optimize: ${encoder} q${quality} ssim ${roundSsim(ssim!)} is too far below ${minimum}, skipping its other quality steps`)
          break
        }
        return { encoder, quality, size, ssim: ssim && roundSsim(ssim) }
      }
    }
  })

  if (!best) {
    await rm(path, { force: true })
    return keepOriginal(minimum ? NOT_VISUALLY_LOSSLESS : 're-encoding would not make the file smaller')
  }

  await rm(sourcePath)
  const output: OptimizeOutput = {
    path,
    size: best.size,
    format: 'mp4',
    contentType: 'video/mp4',
    extension: 'mp4',
    passthrough: false,
    encoder: best.encoder,
    quality: best.quality,
    ssim: best.ssim,
    notes,
  }
  return { input, output }
}
