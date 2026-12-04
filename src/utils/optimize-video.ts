import { execa } from 'execa'
import { rename, rm, stat } from 'node:fs/promises'

import encodeLock from './encode-lock'
import { PermanentError } from './safe-download'
import type { OptimizeInput, OptimizeOutput, OptimizePreset } from './optimize-job'

const VIDEO_CRF: Record<OptimizePreset, number> = { lossless: 20, balanced: 30, compressed: 40 }
/** Opus bitrate for a stereo track; scaled by channel count */
const AUDIO_KBPS: Record<OptimizePreset, number> = { lossless: 192, balanced: 128, compressed: 64 }
const SVT_PRESET = '6'

// Only self-contained containers. Playlists (HLS, DASH, concat) could make ffmpeg read other files or URLs.
const DEMUXERS = 'mov,matroska,webm,avi,mpegts,flv,asf,mpeg,ogg'
const SAFE_INPUT = ['-protocol_whitelist', 'file', '-format_whitelist', DEMUXERS]

const MP4_AUDIO = new Set(['aac', 'opus', 'mp3', 'ac3', 'eac3', 'alac', 'flac'])
const LOSSLESS_AUDIO = /^(flac|alac|pcm_[su](8|16|24)(le|be)?)$/
const TEXT_SUBTITLES = new Set(['mov_text', 'subrip', 'webvtt'])

interface ProbeStream {
  index: number
  codec_type: string
  codec_name?: string
  width?: number
  height?: number
  pix_fmt?: string
  field_order?: string
  avg_frame_rate?: string
  bit_rate?: string
  channels?: number
  color_range?: string
  color_space?: string
  color_transfer?: string
  color_primaries?: string
  disposition?: { attached_pic?: number }
  side_data_list?: { side_data_type?: string; rotation?: number }[]
}

interface Probe {
  format: { format_name: string; duration?: string }
  streams: ProbeStream[]
}

async function probe(path: string): Promise<Probe> {
  try {
    const { stdout } = await execa('ffprobe', ['-v', 'error', ...SAFE_INPUT, '-print_format', 'json', '-show_format', '-show_streams', path])
    return JSON.parse(stdout)
  } catch {
    throw new PermanentError('unsupported media type')
  }
}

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
    const targetKbps = Math.round((AUDIO_KBPS[preset] * channels) / 2)
    const sourceKbps = Number(stream.bit_rate ?? 0) / 1000
    const map = ['-map', `0:${stream.index}`]
    const copy = [...map, `-c:a:${i}`, 'copy']

    if (preset === 'lossless' && LOSSLESS_AUDIO.test(codec)) return codec.startsWith('pcm_') ? [...map, `-c:a:${i}`, 'flac'] : copy
    if (MP4_AUDIO.has(codec) && sourceKbps > 0 && sourceKbps <= targetKbps) return copy
    // libopus addresses at most 8 channels
    if (channels > 8) return copy

    const surround = channels > 2 ? [`-mapping_family:a:${i}`, '1', `-filter:a:${i}`, 'aformat=channel_layouts=7.1|6.1|5.1|5.0|quad|3.0'] : []
    return [...map, `-c:a:${i}`, 'libopus', `-b:a:${i}`, `${targetKbps}k`, ...surround]
  })
}

/**
 * Re-encodes a video to a single AV1 MP4 with the source's resolution, frame timing, bit depth and
 * colour. When that cannot be kept, or the result is not smaller, the original becomes the output.
 */
export default async function optimizeVideo(sourcePath: string, directory: string, preset: OptimizePreset) {
  const { format, streams } = await probe(sourcePath)
  const videos = streams.filter((stream) => stream.codec_type === 'video' && !stream.disposition?.attached_pic)
  const video = videos[0]
  if (!video?.width || !video.height) {
    if (streams.some((stream) => stream.codec_type === 'audio')) throw new PermanentError('unsupported media type: audio is not supported yet')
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
  const args = [
    '-y',
    '-nostats',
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
    '-c:v:0',
    'libsvtav1',
    '-preset',
    SVT_PRESET,
    '-crf',
    String(VIDEO_CRF[preset]),
    '-pix_fmt',
    video.pix_fmt === 'yuv420p10le' ? 'yuv420p10le' : 'yuv420p',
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

  try {
    await encodeLock(() => execa('ffmpeg', args))
  } catch (error) {
    // The message would carry server paths; keep it in the log only
    console.error(error)
    throw new PermanentError('video encoding failed')
  }

  const size = (await stat(path)).size
  if (size >= sourceSize) {
    await rm(path)
    return keepOriginal('re-encoding would not make the file smaller')
  }

  await rm(sourcePath)
  const output: OptimizeOutput = { path, size, format: 'mp4', contentType: 'video/mp4', extension: 'mp4', passthrough: false, notes }
  return { input, output }
}
