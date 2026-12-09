import { execa } from 'execa'
import { log as logger } from './log'
import path from 'node:path'

import encodeLock from './encode-lock'
import { getFunctionalEncoders, logEncoders, markEncodersFailed } from './hw-encoders'
import { parseFrameRate, parseOutTimeSeconds, progressOf, type Progress } from './video-progress'

const SEGMENT_DURATION = 4

const VIDEO_VARIANTS = [
  { height: 1080, videoBitrate: '2000k' },
  { height: 720, videoBitrate: '1200k' },
  { height: 480, videoBitrate: '700k' },
]

const AUDIO_VARIANTS = [
  { bitrate: '192k', channels: 2 },
  { bitrate: '128k', channels: 2 },
]

const ALL_CODECS = [
  { name: 'av1', sw: 'libsvtav1', hw: ['av1_nvenc', 'av1_qsv'] },
  { name: 'hevc', sw: 'libx265', hw: ['hevc_nvenc', 'hevc_qsv'] },
  { name: 'vp9', sw: 'libvpx-vp9', hw: ['vp9_qsv'] },
  { name: 'avc', sw: 'libx264', hw: ['h264_nvenc', 'h264_qsv'] },
]

/**
 * Codecs of the ladder, from `III_MMEDIA_VIDEO_CODECS` (comma list of avc, hevc, vp9, av1). H.264 alone plays everywhere
 * and fits a small container; every extra codec multiplies the memory of the one ffmpeg process, so add them with care.
 */
export function selectCodecs(setting: string | undefined = process.env.III_MMEDIA_VIDEO_CODECS) {
  const wanted = new Set((setting ?? 'avc').split(',').map((name) => name.trim().toLowerCase()))
  const chosen = ALL_CODECS.filter((codec) => wanted.has(codec.name))
  return chosen.length > 0 ? chosen : ALL_CODECS.filter((codec) => codec.name === 'avc')
}

interface Source {
  height: number
  hasAudio: boolean
  /** Frames per second of the source, kept in the output */
  fps: number
  durationSec: number
}

/** Display height (rotation applied, as ffmpeg autorotates) and whether there is an audio track. */
async function probeSource(filePath: string): Promise<Source> {
  const { stdout } = await execa('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', filePath])
  const { streams, format } = JSON.parse(stdout) as {
    streams: { codec_type: string; width?: number; height?: number; avg_frame_rate?: string; duration?: string; side_data_list?: { rotation?: number }[] }[]
    format?: { duration?: string }
  }
  const video = streams.find((stream) => stream.codec_type === 'video')
  if (!video?.width || !video.height) throw new Error(`No video stream found in file: ${filePath}`)

  const rotation = video.side_data_list?.find((data) => data.rotation !== undefined)?.rotation ?? 0
  return {
    height: Math.abs(rotation) % 180 === 90 ? video.width : video.height,
    hasAudio: streams.some((stream) => stream.codec_type === 'audio'),
    fps: parseFrameRate(video.avg_frame_rate),
    durationSec: Number(format?.duration ?? video.duration) || 0,
  }
}

/** Ladder rungs that do not upscale the source; a source below the smallest rung keeps its own height. */
function selectVariants(sourceHeight: number) {
  const fitting = VIDEO_VARIANTS.filter((variant) => variant.height <= sourceHeight)
  if (fitting.length > 0) return fitting
  return [{ ...VIDEO_VARIANTS.at(-1)!, height: sourceHeight - (sourceHeight % 2) }]
}

/** Builds the ffmpeg arguments for the given set of usable hardware encoders (empty set = software only). */
function buildArgs(absoluteFilePath: string, outputName: string, functionalHw: Set<string>, source: Source) {
  const variants = selectVariants(source.height)
  const CODECS = selectCodecs()
  const GOP_SIZE = Math.round(source.fps * SEGMENT_DURATION)
  const audioVariants = source.hasAudio ? AUDIO_VARIANTS : []
  const chosen: Record<string, string> = {}

  const ffmpegArgs: string[] = ['-y']

  // Use auto hardware accel for decoding if any HW encoders were found
  if (functionalHw.size > 0) ffmpegArgs.push('-hwaccel', 'auto')

  ffmpegArgs.push('-i', absoluteFilePath)

  const filterComplex: string[] = []
  for (const variant of variants) {
    const scaleOutLabel = `vscale_${variant.height}`
    filterComplex.push(`[0:v]scale=trunc(oh*a/2)*2:${variant.height}:flags=lanczos,fps=${source.fps}[${scaleOutLabel}]`)
    const splitOutputs = CODECS.map((c) => `[v${variant.height}_${c.name}]`).join('')
    filterComplex.push(`[${scaleOutLabel}]split=${CODECS.length}${splitOutputs}`)
  }
  ffmpegArgs.push('-filter_complex', filterComplex.join(';'))

  let outputStreamIndex = 0

  for (const variant of variants) {
    for (const codec of CODECS) {
      const currentIdx = outputStreamIndex
      const inputLabel = `[v${variant.height}_${codec.name}]`

      const encoder = codec.hw.find((h) => functionalHw.has(h)) || codec.sw
      chosen[codec.name] = encoder
      const isNvenc = encoder.includes('nvenc')
      const isQsv = encoder.includes('qsv')

      ffmpegArgs.push('-map', inputLabel, `-c:v:${currentIdx}`, encoder)

      // Align GOP for DASH (Keyframe every 4 seconds)
      ffmpegArgs.push(`-g:v:${currentIdx}`, `${GOP_SIZE}`, `-keyint_min:v:${currentIdx}`, `${GOP_SIZE}`)

      if (isNvenc) {
        ffmpegArgs.push(`-rc:v:${currentIdx}`, 'vbr', `-cq:v:${currentIdx}`, codec.name === 'avc' ? '23' : '28', `-preset:v:${currentIdx}`, 'p4')
        // av1_nvenc has no named profiles (passing "main" makes ffmpeg abort), so only set it for h264/hevc
        if (codec.name !== 'av1') ffmpegArgs.push(`-profile:v:${currentIdx}`, codec.name === 'hevc' ? 'main' : 'high')
      } else if (isQsv) {
        // Intel QSV specific bitrate control
        ffmpegArgs.push(`-global_quality:v:${currentIdx}`, '25', `-preset:v:${currentIdx}`, 'medium')
      } else {
        // Software Fallback
        ffmpegArgs.push(`-sc_threshold:v:${currentIdx}`, '0')
        if (codec.name === 'av1') {
          ffmpegArgs.push(`-crf:v:${currentIdx}`, '35', `-preset:v:${currentIdx}`, '8')
        } else {
          ffmpegArgs.push(`-b:v:${currentIdx}`, variant.videoBitrate, `-maxrate:v:${currentIdx}`, variant.videoBitrate, `-bufsize:v:${currentIdx}`, `${Number.parseInt(variant.videoBitrate) * 2}k`)
          if (codec.name === 'avc') ffmpegArgs.push(`-profile:v:${currentIdx}`, 'high', `-preset:v:${currentIdx}`, 'medium')
          if (codec.name === 'hevc') ffmpegArgs.push(`-tag:v:${currentIdx}`, 'hvc1', `-preset:v:${currentIdx}`, 'medium')
          if (codec.name === 'vp9') ffmpegArgs.push(`-deadline:v:${currentIdx}`, 'good', `-cpu-used:v:${currentIdx}`, '2')
        }
      }
      outputStreamIndex++
    }
  }

  // Audio streams. ffmpeg numbers the options of a type from 0 within that type (`a:0`, `a:1`), not by output position.
  for (const [audioIdx, audioVar] of audioVariants.entries()) {
    ffmpegArgs.push('-map', '0:a:0', `-c:a:${audioIdx}`, 'aac', `-b:a:${audioIdx}`, audioVar.bitrate, `-ac:a:${audioIdx}`, `${audioVar.channels}`, `-ar:a:${audioIdx}`, '48000')
    outputStreamIndex++
  }

  // Adaptation Sets
  const adaptationSets: string[] = []
  for (let i = 0; i < CODECS.length; i++) {
    const streams = variants.map((_, resIdx) => i + resIdx * CODECS.length)
    adaptationSets.push(`id=${i},streams=${streams.join(',')}`)
  }
  if (audioVariants.length > 0) {
    const audioIndices = audioVariants.map((_, i) => variants.length * CODECS.length + i)
    adaptationSets.push(`id=${CODECS.length},streams=${audioIndices.join(',')}`)
  }

  const mpdFileName = `${outputName}.mpd`
  ffmpegArgs.push(
    '-f',
    'dash',
    '-seg_duration',
    `${SEGMENT_DURATION}`,
    '-use_timeline',
    '1',
    '-use_template',
    '1',
    '-adaptation_sets',
    adaptationSets.join(' '),
    '-init_seg_name',
    `${outputName}_$RepresentationID$_init.mp4`,
    '-media_seg_name',
    `${outputName}_$RepresentationID$_seg_$Number$.m4s`,
    mpdFileName
  )

  return { ffmpegArgs, mpdFileName, chosen }
}

export default async function (filePath: string, outputDir: string, onProgress?: (progress: Progress) => void) {
  if (!filePath || typeof filePath !== 'string') throw new Error('Invalid filePath')

  const absoluteFilePath = path.resolve(filePath)
  const outputName = path.basename(filePath.split('_').at(-1)!, path.extname(filePath))

  return encodeLock(() => encode(absoluteFilePath, outputName, outputDir, onProgress))
}

async function encode(absoluteFilePath: string, outputName: string, outputDir: string, onProgress?: (progress: Progress) => void) {
  const source = await probeSource(absoluteFilePath)

  // Hardware is tried first when available; a failed hardware run is retried once in software
  const hardware = await getFunctionalEncoders()
  const attempts = hardware.size > 0 ? [hardware, new Set<string>()] : [new Set<string>()]
  let suspects: string[] = []

  for (const [index, encoders] of attempts.entries()) {
    const { ffmpegArgs, mpdFileName, chosen } = buildArgs(absoluteFilePath, outputName, encoders, source)
    const usedHardware = Object.values(chosen).filter((encoder) => encoders.has(encoder))

    await logEncoders(
      Object.entries(chosen)
        .map(([codec, encoder]) => `${codec}:${encoder}`)
        .join(',')
    )

    try {
      // Test hook: simulate a hardware encoder failure to exercise the software fallback
      if (import.meta.env.III_MMEDIA_TEST_FAIL_HW === '1' && usedHardware.length > 0) {
        throw new Error('Simulated hardware encoder failure')
      }

      const startedAt = Date.now()
      const child = execa('ffmpeg', ['-hide_banner', '-loglevel', 'warning', '-progress', 'pipe:1', '-nostats', ...ffmpegArgs], { cwd: outputDir, buffer: { stdout: false } })
      if (onProgress) {
        let lastReport = 0
        child.stdout?.on('data', (chunk: Buffer) => {
          for (const line of chunk.toString().split('\n')) {
            const encoded = parseOutTimeSeconds(line)
            if (encoded === undefined || Date.now() - lastReport < 2000) continue
            lastReport = Date.now()
            onProgress(progressOf(encoded, source.durationSec, (Date.now() - startedAt) / 1000))
          }
        })
      }
      await child
      // Software succeeded where hardware failed, so the hardware (not the input) was at fault
      markEncodersFailed(suspects)
      return { success: true, mpdFile: path.join(outputDir, mpdFileName) }
    } catch (error) {
      if (usedHardware.length === 0 || index === attempts.length - 1) {
        console.error('❌ FFmpeg fatal error:', error)
        throw error
      }

      logger.warn(`Hardware encode failed (${usedHardware.join(', ')}); retrying with software encoders`, { error: error instanceof Error ? error.message.slice(-500) : String(error) })
      suspects = usedHardware
    }
  }

  throw new Error('Video transcode failed')
}
