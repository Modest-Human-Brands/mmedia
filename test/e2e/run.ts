// Fully local end-to-end test: RustFS (S3) + MDrive stub + the real mmedia image.
// Usage: bun run test:e2e
//   E2E_GPU=1            adds the repo's docker-compose.gpu.yml override (needs an NVIDIA GPU)
//   E2E_HW_ACCEL=        off (default) | auto | nvenc
//   E2E_PROBES=1         also runs the load and bad-input probes
//   E2E_OPS=1            also runs the /optimize restart, time limit and expiry checks (restarts mmedia; ~10 min)
//   E2E_KEEP=1           leaves the stack running
import { AwsClient } from 'aws4fetch'
import { unzipSync } from 'fflate'
import { join } from 'node:path'
import sharp from 'sharp'
import iiiChecks from './iii'
import optimizeChecks from './optimize'
import transformVideoChecks from './transform-video'
import operationChecks from './optimize-operations'

const dir = import.meta.dir
const GPU = process.env.E2E_GPU === '1'
const HW_ACCEL = process.env.E2E_HW_ACCEL || 'off'
const compose = ['docker', 'compose', '-f', join(dir, 'docker-compose.yml'), ...(GPU ? ['-f', join(dir, '../../docker-compose.gpu.yml')] : [])]
const EXPECT_NVENC = GPU && HW_ACCEL !== 'off'
// The default ladder is H.264 only (III_MMEDIA_VIDEO_CODECS); the other codecs are opt-in
const EXPECTED_ENCODERS = EXPECT_NVENC ? 'avc:h264_nvenc' : 'avc:libx264'

const MMEDIA = 'http://localhost:18111'
const S3 = 'http://localhost:19090'
const DRIVE_STUB = 'http://localhost:13004'
const API_KEY = 'e2e-mmedia-key'
const DRIVE_BUCKET = 'e2e-drive'
const CDN_BUCKET = 'e2e-cdn'

const ORG = 'e2e-org'
const PROJECT = 'e2e-proj'
const PHOTO = 'photo-0001-0001-0001-001.jpg'
const VIDEO = 'video-0001-0001-0002-001.mp4'
const AUDIO = 'audio-0001-0001-0003-001.wav'
const AUDIO_MP3 = 'audio-0001-0001-0004-001.mp3'
const MEDIA = [PHOTO, VIDEO, AUDIO, AUDIO_MP3]

const s3 = new AwsClient({ accessKeyId: 'e2e-access-key', secretAccessKey: 'e2e-secret-key', service: 's3', region: 'us-east-1' })

const startedAt = Date.now()
let failures = 0
function check(name: string, ok: boolean, detail?: unknown) {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${ok || detail === undefined ? '' : `  -> ${JSON.stringify(detail)}`}`)
  if (!ok) failures++
}

async function run(cmd: string[], opts: { allowFail?: boolean } = {}) {
  const proc = Bun.spawn(cmd, { stdout: 'pipe', stderr: 'pipe', env: process.env })
  const [out, err, code] = await Promise.all([new Response(proc.stdout).arrayBuffer(), new Response(proc.stderr).text(), proc.exited])
  if (code !== 0 && !opts.allowFail) throw new Error(`${cmd.join(' ')} failed (${code}): ${err.slice(-800)}`)
  return Buffer.from(out)
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function waitFor<T>(label: string, fn: () => Promise<T | undefined>, timeoutMs = 60_000): Promise<T | undefined> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const value = await fn()
      if (value !== undefined) return value
    } catch {
      /* keep waiting */
    }
    await sleep(500)
  }
  console.log(`timeout waiting for ${label}`)
}

const mmedia = (path: string, init: RequestInit = {}, key: string | null = API_KEY) =>
  fetch(`${MMEDIA}${path}`, { ...init, headers: { ...(key ? { 'x-api-key': key } : {}), ...(init.headers as Record<string, string>) } })

const s3Put = (bucket: string, key: string, body: Uint8Array | string, type: string) => s3.fetch(`${S3}/${bucket}/${key}`, { method: 'PUT', body, headers: { 'Content-Type': type } })
const s3HeadHeaders = async (bucket: string, key: string) => (await s3.fetch(`${S3}/${bucket}/${key}`, { method: 'HEAD' })).headers
const s3Head = async (bucket: string, key: string) => (await s3.fetch(`${S3}/${bucket}/${key}`, { method: 'HEAD' })).ok

async function s3List(bucket: string, prefix = ''): Promise<string[]> {
  const res = await s3.fetch(`${S3}/${bucket}?list-type=2&prefix=${encodeURIComponent(prefix)}`)
  const xml = await res.text()
  return [...xml.matchAll(/<Key>([^<]+)<\/Key>/g)].map((m) => m[1]!)
}

const event = (key: string) => ({ Records: [{ s3: { bucket: { name: DRIVE_BUCKET }, object: { key, size: 1 } } }] })
const stubCalls = async () => (await (await fetch(`${DRIVE_STUB}/calls`)).json()) as { headers: Record<string, string>; body: any }[]
const callsFor = async (filename: string) => (await stubCalls()).filter((c) => c.body.filename === filename).map((c) => c.body)

const exec = (script: string, opts: { allowFail?: boolean } = {}) => run([...compose, 'exec', '-T', 'mmedia', 'sh', '-c', script], opts)
const ffmpegBytes = (args: string) => exec(`ffmpeg -v error ${args} -`)
const videoArgs = (size: string, seconds: number, audio = true) =>
  `-f lavfi -i testsrc=size=${size}:rate=24:duration=${seconds} ${audio ? `-f lavfi -i sine=frequency=440:duration=${seconds} -c:a aac` : ''} -c:v libx264 -pix_fmt yuv420p -movflags frag_keyframe+empty_moov -f mp4`
const mmediaLogs = async () => (await run([...compose, 'logs', '--no-color', 'mmedia'], { allowFail: true })).toString()
const getHealth = async () => (await (await fetch(`${MMEDIA}/health`)).json()) as any

async function transformVideo(source: string, cacheKey: string) {
  const started = Date.now()
  let res: Response
  try {
    res = await mmedia('/media/transform', {
      signal: AbortSignal.timeout(90_000),
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskType: 'transform:video', payload: { cacheKey, mediaOriginId: source, modifiers: {} } }),
    })
  } catch (error) {
    // No HTTP response at all: the server did not even return its own 504
    return { status: 0, body: {} as any, text: String(error), seconds: (Date.now() - started) / 1000 }
  }
  const text = await res.text()
  let body: any = {}
  try {
    body = JSON.parse(text)
  } catch {
    /* non-JSON error body */
  }
  return { status: res.status, body, text: text.slice(0, 300), seconds: (Date.now() - started) / 1000 }
}

/** Samples the host GPU encoder load and the container CPU load while a job runs. */
async function withLoadSampling<T>(job: Promise<T>) {
  let running = true
  let maxEncoder = 0
  let maxCpu = 0
  let maxMemGiB = 0
  const gpu = (async () => {
    while (running) {
      const out = await run(['nvidia-smi', '--query-gpu=utilization.encoder', '--format=csv,noheader,nounits'], { allowFail: true }).catch(() => Buffer.from('0'))
      maxEncoder = Math.max(maxEncoder, Number.parseInt(out.toString()) || 0)
      await sleep(200)
    }
  })()
  const cpu = (async () => {
    while (running) {
      const out = await run(['docker', 'stats', '--no-stream', '--format', '{{.CPUPerc}};{{.MemUsage}}', 'mmedia-e2e-mmedia-1'], { allowFail: true })
      const [cpuText = '', memUsage = ''] = out.toString().split(';')
      const memText = memUsage.split('/')[0]!
      maxCpu = Math.max(maxCpu, Number.parseFloat(cpuText) || 0)
      maxMemGiB = Math.max(maxMemGiB, (Number.parseFloat(memText) || 0) / (memText.includes('GiB') ? 1 : 1024))
    }
  })()
  const result = await job
  running = false
  await Promise.all([gpu, cpu])
  return { result, maxEncoder, maxCpu, maxMemGiB }
}

/** Decodes every DASH representation inside the container and returns "codec,height" (or "codec") per stream. */
async function inspectDash(outputDir: string, name: string) {
  const script = `cd /app/static/${outputDir} || exit 1
for i in $(ls ${name}_*_init.mp4 | sed 's/.*_\\([0-9]*\\)_init.mp4/\\1/' | sort -n); do
  cat ${name}_\${i}_init.mp4 $(ls ${name}_\${i}_seg_*.m4s | sort -V) > /tmp/rep.mp4 || { echo "$i missing"; continue; }
  info=$(ffprobe -v error -show_entries stream=codec_name,height -of csv=p=0 /tmp/rep.mp4 | head -1)
  errors=$(ffmpeg -v error -i /tmp/rep.mp4 -f null - 2>&1 | head -2)
  if [ -n "$errors" ]; then echo "$i $info DECODE_ERROR"; else echo "$i $info"; fi
done`
  return (await exec(script, { allowFail: true })).toString().trim().split('\n')
}

async function waitIdle() {
  const started = Date.now()
  await waitFor(
    'ffmpeg to finish in the background',
    async () =>
      (await exec('pgrep -x ffmpeg >/dev/null 2>&1 || grep -lx ffmpeg /proc/[0-9]*/comm >/dev/null 2>&1 && echo busy || echo idle', { allowFail: true })).toString().includes('idle')
        ? true
        : undefined,
    600_000
  )
  console.log(`      ffmpeg idle after a further ${((Date.now() - started) / 1000).toFixed(0)}s`)
}

async function probes() {
  console.log('\n---- probes ----')
  console.log('      probe 1: concurrent transforms')
  // Two video jobs at once (the queue allows concurrency 2)
  const clip = await ffmpegBytes(videoArgs('640x360', 2))
  await s3Put(DRIVE_BUCKET, 'pa.mp4', clip, 'video/mp4')
  await s3Put(DRIVE_BUCKET, 'pb.mp4', clip, 'video/mp4')
  const pair = await Promise.all([transformVideo('pa.mp4', 'video/dash/pa'), transformVideo('pb.mp4', 'video/dash/pb')])
  check(
    'probe: two concurrent video transforms -> 200',
    pair.every((r) => r.status === 200),
    pair.map((r) => ({ status: r.status, seconds: r.seconds }))
  )
  console.log(`      took ${pair.map((r) => `${r.seconds.toFixed(1)}s`).join(' and ')}`)
  await waitIdle()
  let health = await getHealth()
  check('probe: concurrency did not disable any hardware encoder', health.encoders.failed.length === 0, health.encoders)

  console.log('      probe 2: 10 s 1080p clip')
  // A more realistic clip against the 28 s API wait
  await s3Put(DRIVE_BUCKET, 'long.mp4', await ffmpegBytes(videoArgs('1920x1080', 10)), 'video/mp4')
  const long = await transformVideo('long.mp4', 'video/dash/long')
  check('probe: 10 s 1080p clip finishes within the API wait', long.status === 200, { status: long.status, seconds: long.seconds })
  console.log(`      status ${long.status} after ${long.seconds.toFixed(1)}s`)
  await waitIdle()

  console.log('      probe 3: video without audio')
  // A video without an audio track
  await s3Put(DRIVE_BUCKET, 'silent.mp4', await ffmpegBytes(videoArgs('640x360', 2, false)), 'video/mp4')
  const silent = await transformVideo('silent.mp4', 'video/dash/silent')
  check('probe: video without audio transforms', silent.status === 200, { status: silent.status, body: silent.text })
  await sleep(3000)
  health = await getHealth()
  check('probe: a bad input does not disable hardware encoders', health.encoders.failed.length === 0, health.encoders)
}

const untilHealthy = async () => {
  const healthy = await waitFor('mmedia /health', async () => ((await fetch(`${MMEDIA}/health`)).ok ? true : undefined), 120_000)
  if (!healthy) throw new Error('mmedia did not become healthy')
}

async function operations() {
  await operationChecks({
    mmedia,
    check,
    waitFor,
    exec,
    driveStub: DRIVE_STUB,
    restart: async () => {
      await run([...compose, 'restart', 'mmedia'])
      await untilHealthy()
    },
    recreate: async (env) => {
      Object.assign(process.env, env)
      await run([...compose, 'up', '-d', '--no-deps', 'mmedia'])
      await untilHealthy()
    },
  })
}

async function health() {
  const report = await getHealth()
  check('health is public and reports encoders', String(report.status).toLowerCase() === 'ok' && !!report.encoders, report)
  check('health encoder list matches the mode', EXPECT_NVENC ? report.encoders.nvenc.length === 3 : report.encoders.nvenc.length === 0, report.encoders)
  console.log(`      encoders: ${JSON.stringify(report.encoders)}`)
}

async function optimize() {
  await optimizeChecks({ mmedia, check, waitFor, exec, driveStub: DRIVE_STUB, expectNvenc: EXPECT_NVENC })
  check('optimize skips the remaining quality steps of a hopeless encode', (await mmediaLogs()).includes('libsvtav1 q20 ssim'))
  const after = await getHealth()
  check('optimize jobs did not disable a hardware encoder', after.encoders.failed.length === 0, after.encoders)
}

const json = { 'Content-Type': 'application/json' }

/** LiveKit is not part of the stack, so the stream routes can only show how they answer when it is unreachable. */
async function streamChecks() {
  console.log('\n---- stream (LiveKit unreachable) ----')
  check('stream list without api key -> 401', (await mmedia('/stream', {}, null)).status === 401)
  const unavailable = async (label: string, path: string, init?: RequestInit, expected = 'Stream service unavailable') => {
    const res = await mmedia(path, init)
    const body = (await res.json()) as any
    check(`${label} -> 502`, res.status === 502 && body.error === expected, { status: res.status, body })
  }
  await unavailable('stream list', '/stream')
  await unavailable('stream status', '/stream/slug/device')
  await unavailable('stream start', '/stream/start', { method: 'POST', headers: json, body: JSON.stringify({ slug: 'slug', deviceId: 'device' }) }, 'Could not initialize stream session')
  await unavailable('stream stop', '/stream/stop', { method: 'POST', headers: json, body: JSON.stringify({ slug: 'slug', deviceId: 'device' }) })
  check('stream start without a device -> 400', (await mmedia('/stream/start', { method: 'POST', headers: json, body: JSON.stringify({ slug: 'slug' }) })).status === 400)
}

async function iii() {
  await iiiChecks({
    mmedia,
    check,
    waitFor,
    exec,
    driveStub: DRIVE_STUB,
    baseUrl: MMEDIA,
    logs: mmediaLogs,
    restart: async () => {
      await run([...compose, 'restart', 'mmedia'])
      await untilHealthy()
    },
  })
}

async function main() {
  console.log(`Mode: GPU override=${GPU ? 'yes' : 'no'}, III_MMEDIA_HW_ACCEL=${HW_ACCEL}, expected encoders=${EXPECTED_ENCODERS}`)
  console.log('Starting stack (builds the mmedia image)...')
  await run([...compose, 'up', '-d', '--build'])

  await untilHealthy()
  // RustFS starts with no buckets; creating one that already exists (data persists in ./static/rustfs) is fine
  for (const bucket of [DRIVE_BUCKET, CDN_BUCKET]) {
    await waitFor(`bucket ${bucket}`, async () => ([200, 409].includes((await s3.fetch(`${S3}/${bucket}`, { method: 'PUT' })).status) ? true : undefined), 60_000)
    for (const key of await s3List(bucket)) await s3.fetch(`${S3}/${bucket}/${key}`, { method: 'DELETE' })
  }
  await fetch(`${DRIVE_STUB}/calls`, { method: 'DELETE' })

  // ---- Fixtures (synthetic) ----
  const photo = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#cc3333' } })
    .withExif({ IFD0: { Make: 'TestCam', Model: 'X1' } })
    .jpeg()
    .toBuffer()
  const video = await ffmpegBytes(videoArgs('640x360', 2))
  const wav = await ffmpegBytes('-f lavfi -i sine=frequency=440:sample_rate=48000:duration=3 -ac 2 -f wav')
  const mp3 = await ffmpegBytes('-f lavfi -i sine=frequency=330:sample_rate=44100:duration=3 -ac 2 -c:a libmp3lame -f mp3')
  check(
    'fixtures generated',
    [photo, video, wav, mp3].every((f) => f.length > 0),
    [photo.length, video.length, wav.length, mp3.length]
  )

  const uploadKey = (name: string) => `upload/${ORG}/${PROJECT}/${name}`
  const processedKey = (name: string) => `processed/${ORG}/${PROJECT}/${name}`

  // ---- Auth and routing negatives ----
  check('webhook without api key -> 401', (await mmedia('/webhook/media/uploads', { method: 'POST', body: '{}' }, null)).status === 401)
  check('webhook with wrong api key -> 401', (await mmedia('/webhook/media/uploads', { method: 'POST', body: '{}' }, 'nope')).status === 401)
  const ignored = await mmedia('/webhook/media/uploads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(event(processedKey(PHOTO))) })
  const ignoredBody = (await ignored.json()) as any
  check('processed/ key is ignored (202, ignored)', ignored.status === 202 && ignoredBody.ignored === true, ignoredBody)
  check('no callback for ignored key', (await stubCalls()).length === 0)

  // ---- Presigned uploads (MDrive signs nothing itself) ----
  const presignBody = (files: unknown) => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ files }) })
  check('presign without api key -> 401', (await mmedia('/upload/presign', presignBody([]), null)).status === 401)
  check('presign refuses keys outside upload/', (await mmedia('/upload/presign', presignBody([{ key: processedKey(PHOTO), mimeType: 'image/jpeg' }]))).status === 400)
  const presigned = await mmedia('/upload/presign', presignBody([{ key: uploadKey('photo-0009-0009-0009-001.jpg'), mimeType: 'image/jpeg' }]))
  const presignedBody = (await presigned.json()) as any
  const signedUrl: string | undefined = presignedBody.uploads?.[0]?.uploadUrl
  check('presign returns a signed URL on the public endpoint', presigned.status === 200 && !!signedUrl?.startsWith(S3) && signedUrl.includes('X-Amz-Signature'), presignedBody)
  if (signedUrl) {
    const put = await fetch(signedUrl, { method: 'PUT', headers: { 'Content-Type': 'image/jpeg' }, body: photo })
    check('browser-style PUT to the presigned URL works', put.ok, put.status)
    check('uploaded object exists', await s3Head(DRIVE_BUCKET, uploadKey('photo-0009-0009-0009-001.jpg')))
    await s3.fetch(`${S3}/${DRIVE_BUCKET}/${uploadKey('photo-0009-0009-0009-001.jpg')}`, { method: 'DELETE' })
  }

  // ---- Upload + process ----
  await s3Put(DRIVE_BUCKET, uploadKey(PHOTO), photo, 'image/jpeg')
  await s3Put(DRIVE_BUCKET, uploadKey(VIDEO), video, 'video/mp4')
  await s3Put(DRIVE_BUCKET, uploadKey(AUDIO), wav, 'audio/wav')
  await s3Put(DRIVE_BUCKET, uploadKey(AUDIO_MP3), mp3, 'audio/mpeg')

  for (const name of MEDIA) {
    const res = await mmedia('/webhook/media/uploads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(event(uploadKey(name))) })
    check(`webhook accepted: ${name}`, res.status === 202, res.status)
  }

  for (const name of MEDIA) {
    const done = await waitFor(`completed callback for ${name}`, async () => ((await callsFor(name)).some((c) => c.status === 'completed') ? true : undefined))
    const calls = await callsFor(name)
    const seq = calls.map((c) => `${c.status}:${c.progressPercent}`)
    check(`${name}: callbacks processing:20 -> processing:60 -> completed:100`, !!done && seq.join(',') === 'processing:20,processing:60,completed:100', seq)
    check(
      `${name}: projectId + mediaId null`,
      calls.every((c) => c.projectId === PROJECT && c.mediaId === null)
    )

    const at60 = calls.find((c) => c.progressPercent === 60)
    check(`${name}: 60% carries metadata`, !!at60?.data?.metadata?.kind, at60?.data?.metadata?.kind)
    if (name === PHOTO) {
      const m = at60?.data?.metadata
      check(`${name}: width/height extracted`, m?.format?.width === 800 && m?.format?.height === 600, m?.format)
      check(`${name}: exif camera extracted`, String(m?.exif?.camera ?? '').includes('TestCam'), m?.exif)
    } else if (name === VIDEO) {
      const m = at60?.data?.metadata
      check(`${name}: video stream info`, m?.kind === 'video' && m?.stream?.codecName === 'h264' && m?.format?.width === 640 && m?.format?.height === 360, m)
    } else {
      const m = at60?.data?.metadata
      const rate = name === AUDIO ? 48_000 : 44_100
      check(`${name}: audio stream info`, m?.kind === 'audio' && m?.stream?.channels === 2 && m?.stream?.sampleRate === rate && Math.abs(m?.format?.duration - 3) < 0.2, m)
    }
  }

  const processed = await s3List(DRIVE_BUCKET, 'processed/')
  const remainingUploads = await s3List(DRIVE_BUCKET, 'upload/')
  check(
    'processed/ copies exist with unchanged names',
    MEDIA.every((name) => processed.includes(processedKey(name))),
    processed
  )
  check('upload/ copies removed', remainingUploads.length === 0, remainingUploads)

  // ---- Zips (MDrive never writes to the drive bucket) ----
  const zipBody = (extra: Record<string, unknown> = {}) => ({
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jobId: 'zip_e2etest0001',
      orgSlug: ORG,
      projectKey: PROJECT,
      files: [
        { name: PHOTO, key: processedKey(PHOTO) },
        { name: VIDEO, key: processedKey(VIDEO) },
      ],
      ...extra,
    }),
  })
  check('zip without api key -> 401', (await mmedia('/zip', zipBody(), null)).status === 401)
  check('zip refuses a key outside the project', (await mmedia('/zip', zipBody({ files: [{ name: 'x.jpg', key: `processed/other-org/${PROJECT}/x.jpg` }] }))).status === 400)
  check('zip status of an unknown job -> 404', (await mmedia('/zip/zip_unknown000')).status === 404)
  const zipStarted = await mmedia('/zip', zipBody())
  check('zip accepted (202)', zipStarted.status === 202, zipStarted.status)
  const zipDone = await waitFor('zip ready', async () => {
    const job = (await (await mmedia('/zip/zip_e2etest0001')).json()) as any
    return job.state === 'ready' || job.state === 'failed' ? job : undefined
  })
  check('zip becomes ready with a key and a deadline', zipDone?.state === 'ready' && zipDone.key === `zip/${ORG}/${PROJECT}/zip_e2etest0001.zip` && !!zipDone.availableUntil, zipDone)
  if (zipDone?.key) {
    const zipRes = await s3.fetch(`${S3}/${DRIVE_BUCKET}/${zipDone.key}`)
    const entries = Object.keys(unzipSync(new Uint8Array(await zipRes.arrayBuffer())))
    check('zip holds both files under their names', entries.sort().join(',') === [PHOTO, VIDEO].sort().join(','), entries)
  }
  check('the same job id again returns the job', ((await (await mmedia('/zip', zipBody())).json()) as any).state === 'ready')

  // ---- Duplicate event is idempotent ----
  await mmedia('/webhook/media/uploads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(event(uploadKey(PHOTO))) })
  await sleep(1500)
  check('duplicate event keeps processed copy', await s3Head(DRIVE_BUCKET, processedKey(PHOTO)))
  const dupCalls = await callsFor(PHOTO)
  check(
    'duplicate event ends in completed, never failed',
    dupCalls.at(-1)?.status === 'completed' && !dupCalls.some((c) => c.status === 'failed'),
    dupCalls.map((c) => c.status)
  )

  // ---- Upload with no storage event: the poll finds it ----
  const POLLED = 'photo-0010-0010-0010-001.jpg'
  await s3Put(DRIVE_BUCKET, uploadKey(POLLED), photo, 'image/jpeg')
  await waitFor('completed callback for a polled upload', async () => ((await callsFor(POLLED)).some((c) => c.status === 'completed') ? true : undefined), 30_000)
  const polledSeq = (await callsFor(POLLED)).map((c) => `${c.status}:${c.progressPercent}`)
  check('poll processes an upload no event announced', polledSeq.join(' -> ') === 'processing:20 -> processing:60 -> completed:100', polledSeq)
  check('polled upload has a processed copy', await s3Head(DRIVE_BUCKET, processedKey(POLLED)))
  await sleep(6000)
  check('later polls do not process it again', (await callsFor(POLLED)).length === polledSeq.length)
  const lateEvent = await mmedia('/webhook/media/uploads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(event(uploadKey(POLLED))) })
  check('an event for an object the poll already queued is accepted', lateEvent.status === 202, lateEvent.status)

  // ---- Webhook: batched records, encoded keys, deleted objects ----
  const BATCH = ['photo-0011-0011-0011-001.jpg', 'photo-0012-0012-0012-001.jpg']
  for (const name of BATCH) await s3Put(DRIVE_BUCKET, uploadKey(name), photo, 'image/jpeg')
  const record = (key: string, eventName?: string) => ({ eventName, s3: { bucket: { name: DRIVE_BUCKET }, object: { key, size: 1 } } })
  const batch = await mmedia('/webhook/media/uploads', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    // the second key arrives URL-encoded, as S3 sends it
    body: JSON.stringify({ Records: [record(uploadKey(BATCH[0])), record(uploadKey(BATCH[1]).replace('photo-', 'photo%2D'))] }),
  })
  check('webhook batch accepted', batch.status === 202, batch.status)
  for (const name of BATCH) {
    await waitFor(`completed callback for ${name}`, async () => ((await callsFor(name)).some((c) => c.status === 'completed') ? true : undefined), 30_000)
    const seq = (await callsFor(name)).map((c) => `${c.status}:${c.progressPercent}`)
    check(`batch record processed once: ${name}`, seq.join(' -> ') === 'processing:20 -> processing:60 -> completed:100', seq)
    check(`batch record has a processed copy: ${name}`, await s3Head(DRIVE_BUCKET, processedKey(name)))
  }
  const removed = await mmedia('/webhook/media/uploads', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ Records: [record(uploadKey('photo-0013-0013-0013-001.jpg'), 'ObjectRemoved:Delete')] }),
  })
  check('deleted-object event is ignored', removed.status === 202 && ((await removed.json()) as any).ignored === true)
  check(
    'malformed record -> 400',
    (await mmedia('/webhook/media/uploads', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ Records: [{ s3: {} }] }) })).status === 400
  )

  // ---- Metadata route ----
  const mediaId = PHOTO.replace(/\.jpg$/, '')
  const meta = await mmedia(`/media/${mediaId}/metadata`, { headers: { 'x-org-id': ORG } })
  const metaBody = (await meta.json()) as any
  check('GET metadata -> 200', meta.status === 200, metaBody)
  check('metadata shape', metaBody?.type === 'photo' && metaBody?.metadata?.resolution === '600p' && String(metaBody?.thumbnailUrl).startsWith('http://site.test/media/image/'), metaBody)
  check('metadata missing org header -> 400', (await mmedia(`/media/${mediaId}/metadata`)).status === 400)
  check('metadata unknown id -> 404', (await mmedia('/media/photo-9999-9999-9999-999/metadata', { headers: { 'x-org-id': ORG } })).status === 404)
  check('metadata without api key -> 401', (await mmedia(`/media/${mediaId}/metadata`, { headers: { 'x-org-id': ORG } }, null)).status === 401)

  for (const [name, bytes, type] of [
    [VIDEO, video, 'video'],
    [AUDIO, wav, 'audio'],
    [AUDIO_MP3, mp3, 'audio'],
  ] as const) {
    const res = await mmedia(`/media/${name.replace(/\.\w+$/, '')}/metadata`, { headers: { 'x-org-id': ORG } })
    const body = (await res.json()) as any
    check(`GET metadata ${type} (${name.split('.').pop()}) -> 200`, res.status === 200 && body.type === type && body.metadata?.size === bytes.length, { status: res.status, body })
  }

  // ---- Transform (image) ----
  await s3Put(DRIVE_BUCKET, 'sample.jpg', photo, 'image/jpeg')
  const tImg = await mmedia('/media/transform', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ taskType: 'transform:image', payload: { cacheKey: 'image/s_100x100/sample.webp', mediaOriginId: 'sample.jpg', modifiers: { s: '100x100', format: 'webp' } } }),
  })
  const tImgBody = (await tImg.json()) as any
  check('transform image -> 200 with real byteLength', tImg.status === 200 && tImgBody.contentType?.includes('image/') && tImgBody.byteLength > 0, tImgBody)

  // ---- Transform (video, DASH) ----
  await s3Put(DRIVE_BUCKET, 'sample.mp4', video, 'video/mp4')
  const { result: tVid, maxEncoder, maxCpu, maxMemGiB } = await withLoadSampling(transformVideo('sample.mp4', 'video/dash/sample'))
  check('transform video -> 200 DASH manifest', tVid.status === 200 && String(tVid.body.contentType).includes('dash') && tVid.body.byteLength > 0, { status: tVid.status, body: tVid.text })
  console.log(`      took ${tVid.seconds.toFixed(1)}s, peak GPU encoder load ${maxEncoder}%, peak container CPU ${maxCpu}%, peak memory ${maxMemGiB.toFixed(1)} GiB`)

  const reps = await inspectDash('video/dash/sample', 'sample')
  const expectedReps = ['h264,360', 'aac', 'aac']
  check('DASH: source-height H.264 video + 2 audio, all decode cleanly', reps.length === 3 && reps.every((line, i) => line === `${i} ${expectedReps[i]}`), reps)

  const logs = await mmediaLogs()
  const chosen = [...logs.matchAll(/chosen=(\S+)/g)].at(-1)?.[1]
  check('encoders used match the selected mode', chosen === EXPECTED_ENCODERS, chosen)
  check('no hardware -> software fallback happened', !logs.includes('retrying with software'))
  if (EXPECT_NVENC) check('host GPU encoder was busy during the job', maxEncoder > 0, maxEncoder)

  await health()
  await optimize()
  await transformVideoChecks({ mmedia, check, waitFor, exec, s3Put, s3Head, s3HeadHeaders, s3List, driveBucket: DRIVE_BUCKET, cdnBucket: CDN_BUCKET, ffmpegBytes })
  await streamChecks()

  if (process.env.E2E_PROBES === '1') await probes()
  await iii()
  if (process.env.E2E_OPS === '1') await operations()

  // ---- Cleanup of test objects ----
  for (const [bucket, prefix] of [
    [DRIVE_BUCKET, ''],
    [CDN_BUCKET, ''],
  ] as const) {
    for (const key of await s3List(bucket, prefix)) await s3.fetch(`${S3}/${bucket}/${key}`, { method: 'DELETE' })
  }
  check('buckets empty after cleanup', (await s3List(DRIVE_BUCKET)).length === 0 && (await s3List(CDN_BUCKET)).length === 0)
}

let fatal: unknown
try {
  await main()
} catch (error) {
  fatal = error
  console.error(error)
  const logs = await run([...compose, 'logs', '--tail', '60', 'mmedia'], { allowFail: true })
  console.error(logs.toString())
}

if (process.env.E2E_LOG_FILE) await Bun.write(process.env.E2E_LOG_FILE, await mmediaLogs())
if (!process.env.E2E_KEEP) await run([...compose, 'down', '-v'], { allowFail: true })

console.log(`
Took ${((Date.now() - startedAt) / 60_000).toFixed(1)} min`)
console.log(failures || fatal ? `\n${failures} check(s) failed${fatal ? ' (+ fatal error)' : ''}` : '\nAll checks passed')
process.exitCode = failures || fatal ? 1 : 0
