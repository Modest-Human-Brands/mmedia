import type { OptimizePreset } from './optimize-job'

/** Opus bitrate for a stereo track; scaled by channel count */
const STEREO_KBPS: Record<OptimizePreset, number> = { lossless: 192, balanced: 128, compressed: 64 }

export const LOSSLESS_AUDIO = /^(flac|alac|wavpack|ape|tta|mlp|truehd|pcm_[suf](8|16|24|32|64)(le|be)?)$/

/** libopus addresses at most 8 channels */
export const MAX_OPUS_CHANNELS = 8

export const targetKbps = (preset: OptimizePreset, channels: number) => Math.round((STEREO_KBPS[preset] * channels) / 2)

/** ffmpeg arguments that encode output audio track `track` to Opus at the preset's bitrate. */
export function opusArgs(track: number, channels: number, preset: OptimizePreset) {
  const surround = channels > 2 ? [`-mapping_family:a:${track}`, '1', `-filter:a:${track}`, 'aformat=channel_layouts=7.1|6.1|5.1|5.0|quad|3.0'] : []
  return [`-c:a:${track}`, 'libopus', `-b:a:${track}`, `${targetKbps(preset, channels)}k`, ...surround]
}
