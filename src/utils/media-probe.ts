import { execa } from 'execa'

import { PermanentError } from './safe-download'

// Only self-contained containers. Playlists (HLS, DASH, concat) could make ffmpeg read other files or URLs.
const DEMUXERS = 'mov,matroska,webm,avi,mpegts,flv,asf,mpeg,ogg,wav,w64,aiff,flac,mp3,aac'
export const SAFE_INPUT = ['-protocol_whitelist', 'file', '-format_whitelist', DEMUXERS]

export interface ProbeStream {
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
  sample_rate?: string
  sample_fmt?: string
  bits_per_raw_sample?: string
  color_range?: string
  color_space?: string
  color_transfer?: string
  color_primaries?: string
  disposition?: { attached_pic?: number }
  side_data_list?: { side_data_type?: string; rotation?: number }[]
}

export interface Probe {
  format: { format_name: string; duration?: string; bit_rate?: string }
  streams: ProbeStream[]
}

/** ffprobe of an untrusted downloaded file. */
export default async function probeMedia(path: string): Promise<Probe> {
  try {
    const { stdout } = await execa('ffprobe', ['-v', 'error', ...SAFE_INPUT, '-print_format', 'json', '-show_format', '-show_streams', path], { timeout: 60_000, killSignal: 'SIGKILL' })
    return JSON.parse(stdout)
  } catch {
    throw new PermanentError('unsupported media type')
  }
}

export const videoStreams = (probe: Probe) => probe.streams.filter((stream) => stream.codec_type === 'video' && !stream.disposition?.attached_pic)
