import { readFile, rename, rm, stat, writeFile } from 'node:fs/promises'

import { LOSSLESS_AUDIO, MAX_OPUS_CHANNELS, opusArgs, targetKbps } from './audio-codec'
import { JobLimitError, type JobControl } from './job-control'
import { SAFE_INPUT, type Probe, type ProbeStream } from './media-probe'
import runFfmpeg from './run-ffmpeg'
import { PermanentError } from './safe-download'
import type { OptimizeInput, OptimizeOutput, OptimizePreset } from './optimize-job'

function sourceType(formatName: string) {
  if (formatName === 'wav' || formatName === 'w64') return { format: 'wav', contentType: 'audio/wav' }
  if (formatName === 'mp3') return { format: 'mp3', contentType: 'audio/mpeg' }
  if (formatName === 'flac') return { format: 'flac', contentType: 'audio/flac' }
  if (formatName === 'ogg') return { format: 'ogg', contentType: 'audio/ogg' }
  if (formatName === 'aac') return { format: 'aac', contentType: 'audio/aac' }
  if (formatName === 'aiff') return { format: 'aiff', contentType: 'audio/aiff' }
  if (formatName.includes('mp4')) return { format: 'm4a', contentType: 'audio/mp4' }
  if (formatName.includes('matroska')) return { format: 'mka', contentType: 'audio/x-matroska' }
  return { format: 'audio', contentType: 'application/octet-stream' }
}

/** FLAC stores integer samples of up to 24 bits; anything wider cannot stay bit-exact. */
function fitsFlac(stream: ProbeStream) {
  const codec = stream.codec_name ?? ''
  if (/^pcm_[su](16|24)/.test(codec)) return true
  if (codec === 'flac' || codec === 'alac') return Number(stream.bits_per_raw_sample ?? 16) <= 24
  return false
}

const escapeMetadata = (value: string) => value.replaceAll(/[#;=\\\n]/g, (character) => `\\${character}`)

/** Ogg has no picture stream: cover art travels as a base64 FLAC picture block inside the tags. */
async function writeCoverMetadata(sourcePath: string, cover: ProbeStream, directory: string, control: JobControl) {
  const imagePath = `${directory}/cover`
  await runFfmpeg(['-y', '-v', 'error', ...SAFE_INPUT, '-i', sourcePath, '-map', `0:${cover.index}`, '-frames:v', '1', '-c', 'copy', '-f', 'image2', '-update', '1', imagePath], control, 'encoding')
  const image = await readFile(imagePath)
  const mime = Buffer.from(cover.codec_name === 'png' ? 'image/png' : 'image/jpeg')
  const uint32 = (value: number) => {
    const buffer = Buffer.alloc(4)
    buffer.writeUInt32BE(value)
    return buffer
  }
  // type 3 = front cover, empty description, width, height, depth, palette size, data
  const block = Buffer.concat([uint32(3), uint32(mime.length), mime, uint32(0), uint32(cover.width ?? 0), uint32(cover.height ?? 0), uint32(24), uint32(0), uint32(image.length), image])
  const metadataPath = `${directory}/cover.ffmeta`
  await writeFile(metadataPath, `;FFMETADATA1\nMETADATA_BLOCK_PICTURE=${escapeMetadata(block.toString('base64'))}\n`)
  return metadataPath
}

/**
 * Re-encodes audio to Opus (48 kHz is the only property it may change), or to FLAC when a lossless
 * source is optimized with the lossless preset. Otherwise, or when the result is not smaller, the
 * original becomes the output.
 */
export default async function optimizeAudio(sourcePath: string, directory: string, preset: OptimizePreset, probe: Probe, control: JobControl) {
  const tracks = probe.streams.filter((stream) => stream.codec_type === 'audio')
  const track = tracks[0]
  if (!track) throw new PermanentError('unsupported media type')

  const type = sourceType(probe.format.format_name)
  const sourceSize = (await stat(sourcePath)).size
  const channels = track.channels ?? 2
  const codec = track.codec_name ?? ''
  const input: OptimizeInput = {
    type: 'audio',
    size: sourceSize,
    format: type.format,
    duration: Number(probe.format.duration) || undefined,
    channels,
    sampleRate: Number(track.sample_rate) || undefined,
  }

  const keepOriginal = async (reason: string) => {
    const path = `${directory}/output.${type.format}`
    await rename(sourcePath, path)
    const output: OptimizeOutput = { path, size: sourceSize, format: type.format, contentType: type.contentType, extension: type.format, passthrough: true, reason }
    return { input, output }
  }

  if (tracks.length > 1) return keepOriginal('files with several audio tracks are not converted')

  const toFlac = preset === 'lossless' && LOSSLESS_AUDIO.test(codec)
  if (toFlac && !fitsFlac(track)) return keepOriginal(`FLAC cannot keep ${codec} samples bit-exact`)
  if (!toFlac) {
    if (channels > MAX_OPUS_CHANNELS) return keepOriginal('Opus cannot keep more than 8 channels')
    const sourceKbps = Number(track.bit_rate ?? probe.format.bit_rate ?? 0) / 1000
    if (!LOSSLESS_AUDIO.test(codec) && sourceKbps > 0 && sourceKbps <= targetKbps(preset, channels)) return keepOriginal('the source is already at or below the preset bitrate')
  }

  const format = toFlac ? 'flac' : 'opus'
  const path = `${directory}/output.${format}`
  const cover = probe.streams.find((stream) => stream.disposition?.attached_pic)
  const notes: string[] = []

  const inputs = [...SAFE_INPUT, '-i', sourcePath]
  // Ogg sources keep their tags on the audio stream, other containers on the file
  const maps = ['-map', `0:${track.index}`, '-map_metadata', probe.format.format_name === 'ogg' ? '0:s:a:0' : '0']
  let codecArgs: string[]
  if (toFlac) {
    codecArgs = ['-c:a', 'flac', '-compression_level', '8']
    if (cover) maps.push('-map', `0:${cover.index}`, '-c:v', 'copy', '-disposition:v', 'attached_pic')
  } else {
    codecArgs = opusArgs(0, channels, preset)
    if (cover) {
      if (cover.codec_name === 'mjpeg' || cover.codec_name === 'png') {
        inputs.push('-f', 'ffmetadata', '-i', await writeCoverMetadata(sourcePath, cover, directory, control))
        maps.push('-map_metadata', '1')
      } else notes.push('cover art in this image format was not carried over')
    }
  }
  if (probe.streams.some((stream) => stream.codec_type === 'data' || stream.codec_type === 'subtitle')) notes.push('data or subtitle tracks were not carried over')

  try {
    await runFfmpeg(['-y', '-v', 'error', ...inputs, ...maps, ...codecArgs, path], control, 'encoding', input.duration)
  } catch (error) {
    if (error instanceof JobLimitError) throw error
    // The message would carry server paths; keep it in the log only
    console.error(error)
    throw new PermanentError('audio encoding failed')
  } finally {
    await Promise.all([rm(`${directory}/cover`, { force: true }), rm(`${directory}/cover.ffmeta`, { force: true })])
  }

  const size = (await stat(path)).size
  if (size >= sourceSize) {
    await rm(path)
    return keepOriginal('re-encoding would not make the file smaller')
  }

  await rm(sourcePath)
  const output: OptimizeOutput = { path, size, format, contentType: toFlac ? 'audio/flac' : 'audio/ogg', extension: format, passthrough: false, notes: notes.length > 0 ? notes : undefined }
  return { input, output }
}
