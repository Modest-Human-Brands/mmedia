// The /stream routes, independent of the runtime that serves them.
import { AwsClient } from 'aws4fetch'
import {
  EgressClient,
  EncodedFileOutput,
  EncodedFileType,
  EncodingOptions,
  EncodingOptionsPreset,
  IngressClient,
  IngressInput,
  RoomServiceClient,
  S3Upload,
  SegmentedFileOutput,
  SegmentedFileProtocol,
} from 'livekit-server-sdk'
import { z } from 'zod'
import getHlsUrl from './get-hls-url'
import getRoomName from './get-room-name'
import { log } from './log'

export enum StreamStatus {
  Idle = 'idle',
  Starting = 'starting',
  Live = 'live',
  Paused = 'paused',
  Stopping = 'stopping',
  Stopped = 'stopped',
  Error = 'error',
  Processing = 'processing',
  Ready = 'ready',
}

export const streamSchema = z.object({
  slug: z.string(),
  deviceId: z.string(),
  status: z.enum(StreamStatus),
  streamUrl: z.string(),
  media: z.string(),
})

export const streamRequestSchema = z.object({ slug: z.string(), deviceId: z.string() })

const livekitUrl = process.env.LIVEKIT_URL || (import.meta.env.LIVEKIT_URL as string)
const apiKey = process.env.LIVEKIT_API_KEY || (import.meta.env.LIVEKIT_API_KEY as string)
const apiSecret = process.env.LIVEKIT_API_SECRET || (import.meta.env.LIVEKIT_API_SECRET as string)

const s3Bucket = process.env.MOTIA_MMEDIA_CDN_S3_BUCKET
const s3Region = process.env.MOTIA_MMEDIA_CDN_S3_REGION
const s3Endpoint = process.env.MOTIA_MMEDIA_CDN_S3_ENDPOINT
const s3AccessKey = process.env.MOTIA_MMEDIA_CDN_S3_ACCESS_KEY_ID
const s3Secret = process.env.MOTIA_MMEDIA_CDN_S3_SECRET_ACCESS_KEY

const roomService = new RoomServiceClient(livekitUrl, apiKey, apiSecret)
const ingressClient = new IngressClient(livekitUrl, apiKey, apiSecret)
const egressClient = new EgressClient(livekitUrl, apiKey, apiSecret)

// aws4fetch client — used only for manual S3 uploads (master.m3u8)
const aws = new AwsClient({
  accessKeyId: s3AccessKey!,
  secretAccessKey: s3Secret!,
  region: s3Region,
  service: 's3',
})

// Reused across all LiveKit egress outputs
function makeS3Upload(): S3Upload {
  return new S3Upload({
    accessKey: s3AccessKey,
    secret: s3Secret,
    bucket: s3Bucket,
    region: s3Region,
    endpoint: s3Endpoint,
    forcePathStyle: true,
  })
}

// ─── HLS quality ladder ───────────────────────────────────────────────────────
const HLS_QUALITIES = [
  {
    label: '480p',
    encoding: new EncodingOptions({
      width: 854,
      height: 480,
      framerate: 30,
      videoBitrate: 1500,
      audioBitrate: 128,
    }),
    bandwidth: 1_500_000,
    resolution: '854x480',
  },
  {
    label: '720p',
    encoding: EncodingOptionsPreset.H264_720P_30,
    bandwidth: 3_000_000,
    resolution: '1280x720',
  },
  {
    label: '1080p',
    encoding: EncodingOptionsPreset.H264_1080P_30,
    bandwidth: 4_500_000,
    resolution: '1920x1080',
  },
] as const

/** `stopped` is told about every stream that was stopped, for whatever follows from it. */
export default function createStreamService(stopped: (data: { slug: string; deviceId: string }) => Promise<unknown> = async () => {}) {
  async function status(slug: string, deviceId: string) {
    const roomName = getRoomName(slug, deviceId)

    try {
      const rooms = await roomService.listRooms([roomName])
      const room = rooms.find((r) => r.name === roomName)

      let status = StreamStatus.Idle

      if (room) {
        status = room.numParticipants > 0 ? StreamStatus.Live : StreamStatus.Starting
      } else {
        status = StreamStatus.Stopped
      }

      log.info(`LiveKit Room ${roomName} → ${status}`)

      return { status: 200 as const, body: { slug, deviceId, status, streamUrl: '', media: getHlsUrl(slug, deviceId) } }
    } catch (error_) {
      log.error(`Failed to fetch room status: ${error_}`)
      return { status: 502 as const, body: { error: 'Stream service unavailable' } }
    }
  }

  async function list() {
    try {
      const rooms = await roomService.listRooms()

      const streams = rooms
        .filter((room) => room.name.includes('_'))
        .map((room) => {
          // Room name is `${slug}_${deviceId}`; the deviceId is everything after the last underscore
          const separator = room.name.lastIndexOf('_')
          const slug = room.name.slice(0, separator)
          const deviceId = room.name.slice(separator + 1)

          let status = StreamStatus.Idle
          if (room.numParticipants > 0) {
            status = StreamStatus.Live
          } else if (room.creationTime > 0) {
            status = StreamStatus.Starting
          }

          return { slug, deviceId, status, streamUrl: '', media: getHlsUrl(slug, deviceId) }
        })

      log.info(`Active LiveKit Rooms: ${streams.map((s) => `${s.slug} - ${s.status}`).join(', ')}`)

      return { status: 200 as const, body: streams }
    } catch (error) {
      log.error('Failed to list LiveKit rooms', { error: String(error) })
      return { status: 502 as const, body: { error: 'Stream service unavailable' } }
    }
  }

  async function start({ slug, deviceId }: z.infer<typeof streamRequestSchema>) {
    if (!slug || !deviceId) {
      return { status: 400 as const, body: { error: 'slug and deviceId required' } }
    }

    const roomName = getRoomName(slug, deviceId)

    try {
      // ── 1. Create LiveKit Ingress ─────────────────────────────────────────────
      const ingress = await ingressClient.createIngress(IngressInput.WHIP_INPUT, {
        roomName,
        participantIdentity: `${roomName}_publisher`,
      })

      // ── 2. Raw MP4 egress → S3 ───────────────────────────────────────────────
      const sequence = Math.floor(Date.now() / 1000)
      const rawMp4Key = `recordings/${slug}/${deviceId}/raw_${sequence}.mp4`

      const mp4Egress = egressClient.startRoomCompositeEgress(roomName, {
        file: new EncodedFileOutput({
          fileType: EncodedFileType.MP4,
          filepath: rawMp4Key,
          output: { case: 's3', value: makeS3Upload() },
        }),
      })

      const hlsEgresses = HLS_QUALITIES.map(({ label, encoding }) => {
        const segmentOutput = new SegmentedFileOutput({
          protocol: SegmentedFileProtocol.HLS_PROTOCOL,
          filenamePrefix: `live/${slug}/${deviceId}/hls/${label}/seg`,
          playlistName: 'index.m3u8',
          livePlaylistName: 'live.m3u8',
          segmentDuration: 4,
          output: { case: 's3', value: makeS3Upload() },
        })
        return egressClient.startRoomCompositeEgress(roomName, { segments: segmentOutput }, { encodingOptions: encoding })
      })

      // ── 4. Upload master.m3u8 to S3 via aws4fetch ─────────────────────────────
      const cdnBase = process.env.MOTIA_MMEDIA_CDN_HOST
      const masterPlaylist = [
        '#EXTM3U',
        '#EXT-X-VERSION:3',
        '',
        ...HLS_QUALITIES.map(({ label, bandwidth, resolution }) => `#EXT-X-STREAM-INF:BANDWIDTH=${bandwidth},RESOLUTION=${resolution}\n${cdnBase}/live/${slug}/${deviceId}/hls/${label}/index.m3u8`),
      ].join('\n')

      const masterKey = `live/${slug}/${deviceId}/hls/master.m3u8`
      const masterUpload = aws.fetch(`${s3Endpoint}/${s3Bucket}/${masterKey}`, {
        method: 'PUT',
        body: masterPlaylist,
        headers: {
          'Content-Type': 'application/vnd.apple.mpegurl',
          'Cache-Control': 'no-cache', // master.m3u8 should never be CDN-cached
        },
      })

      // Fire everything at once
      const [rawResult, ...hlsAndMaster] = await Promise.all([mp4Egress, ...hlsEgresses, masterUpload])

      const masterResponse = hlsAndMaster.at(-1) as Response
      if (!masterResponse.ok) throw new Error(`master.m3u8 upload failed: ${masterResponse.status} ${masterResponse.statusText}`)

      const hlsResults = hlsAndMaster.slice(0, HLS_QUALITIES.length)

      log.info(`Raw MP4 egress started: ${rawResult.egressId} → s3://${s3Bucket}/${rawMp4Key}`)
      for (const [i, r] of hlsResults.entries()) {
        log.info(`HLS ${HLS_QUALITIES[i]!.label} egress started: ${(r as Awaited<ReturnType<typeof egressClient.startRoomCompositeEgress>>).egressId}`)
      }
      log.info(`master.m3u8 uploaded → s3://${s3Bucket}/${masterKey}`)

      return {
        status: 200 as const,
        body: {
          slug,
          deviceId,
          status: StreamStatus.Starting,
          streamUrl: ingress.url ?? '',
          streamKey: ingress.streamKey ?? '',
          media: getHlsUrl(slug, deviceId),
        },
      }
    } catch (error) {
      log.error('Failed to start stream with LiveKit', { error: String(error) })
      return { status: 502 as const, body: { error: 'Could not initialize stream session' } }
    }
  }

  async function stop({ slug, deviceId }: z.infer<typeof streamRequestSchema>) {
    if (!slug || !deviceId) {
      return { status: 400 as const, body: { error: 'slug and deviceId required' } }
    }

    const roomName = getRoomName(slug, deviceId)

    try {
      // This forcibly disconnects all publishers and subscribers
      await roomService.deleteRoom(roomName)

      log.info(`LiveKit Room deleted: ${roomName}`)

      await stopped({ slug, deviceId })

      return { status: 200 as const, body: { stopped: true, slug, deviceId } }
    } catch (error: any) {
      // LiveKit throws an error if the room is not found
      if (error?.message?.includes('not found')) {
        return { status: 404 as const, body: { error: `No active room found for ${roomName}` } }
      }

      log.error(`Failed to stop LiveKit room ${roomName}`, { error: String(error) })
      return { status: 502 as const, body: { error: 'Stream service unavailable' } }
    }
  }

  return { status, list, start, stop }
}
