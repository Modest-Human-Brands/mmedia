// Video transform as MDrive uses it: start without waiting, follow the job, find the finished DASH folder.
// Mirrors a real upload: a 1080p, 24 fps H.264 .mov made in the mmedia container, encoded under the container's 2 GiB limit.

interface Context {
  mmedia: (path: string, init?: RequestInit, key?: string | null) => Promise<Response>
  check: (name: string, ok: boolean, detail?: unknown) => void
  waitFor: <T>(label: string, fn: () => Promise<T | undefined>, timeoutMs?: number) => Promise<T | undefined>
  exec: (script: string, opts?: { allowFail?: boolean }) => Promise<Buffer>
  s3Put: (bucket: string, key: string, body: Uint8Array | string, type: string) => Promise<Response>
  s3Head: (bucket: string, key: string) => Promise<boolean>
  s3HeadHeaders: (bucket: string, key: string) => Promise<Headers>
  s3List: (bucket: string, prefix?: string) => Promise<string[]>
  driveBucket: string
  cdnBucket: string
  ffmpegBytes: (args: string) => Promise<Buffer>
}

const json = { 'Content-Type': 'application/json' }

export default async function ({ mmedia, check, waitFor, exec, s3Put, s3Head, s3HeadHeaders, s3List, driveBucket, cdnBucket, ffmpegBytes }: Context) {
  console.log('\n---- transform video (job status, safe output) ----')

  const clip = await ffmpegBytes(
    '-f lavfi -i testsrc2=size=1920x1080:rate=24:duration=24 -f lavfi -i sine=frequency=440:duration=24 -c:a aac -c:v libx264 -preset ultrafast -pix_fmt yuv420p -movflags frag_keyframe+empty_moov -f mp4'
  )
  const name = 'video-0001-0001-0009-001'
  const source = `processed_e2e_${name}.mov`
  await s3Put(driveBucket, source, clip, 'video/quicktime')
  const cacheKey = `cache/video/${name}-secret`

  const started = await mmedia('/media/transform', {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ taskType: 'transform:video', wait: false, payload: { cacheKey, mediaOriginId: source, modifiers: {} } }),
  })
  const startedBody = (await started.json()) as { jobId?: string }
  check('wait:false answers 202 with a job id at once', started.status === 202 && !!startedBody.jobId, { status: started.status, body: startedBody })
  const jobId = startedBody.jobId!

  const seen: { status: string; progress?: number; etaSec?: number }[] = []
  const finished = await waitFor(
    'the video job to finish',
    async () => {
      const res = await mmedia(`/media/transform/${jobId}`)
      const body = (await res.json()) as { status: string; progress?: number; etaSec?: number; error?: string }
      seen.push(body)
      return body.status === 'done' || body.status === 'error' ? body : undefined
    },
    600_000
  )
  const percents = seen.filter((s) => s.status === 'processing').map((s) => s.progress ?? 0)
  check('job finishes as done', finished?.status === 'done', finished)
  check('progress was reported while encoding, rising to the end', percents.some((p) => p > 0) && percents.every((p, i) => i === 0 || p >= percents[i - 1]!), percents)
  check(
    'a time estimate came with the progress',
    seen.some((s) => typeof s.etaSec === 'number'),
    seen.slice(-3)
  )

  const keys = await s3List(cdnBucket, `${cacheKey}/`)
  check('manifest and segments are in the CDN bucket under the cache key', keys.includes(`${cacheKey}/${name}.mpd`) && keys.some((k) => k.endsWith('.m4s')), keys.slice(0, 6))
  check('manifest is published (last)', await s3Head(cdnBucket, `${cacheKey}/${name}.mpd`))

  const segment = keys.find((k) => k.endsWith('.m4s'))!
  const segmentHeaders = await s3HeadHeaders(cdnBucket, segment)
  const manifestHeaders = await s3HeadHeaders(cdnBucket, `${cacheKey}/${name}.mpd`)
  check('segments are published as long-lived immutable files', /immutable/.test(segmentHeaders.get('cache-control') ?? ''), segmentHeaders.get('cache-control'))
  check('the manifest is cached briefly', /max-age=300/.test(manifestHeaders.get('cache-control') ?? ''), manifestHeaders.get('cache-control'))

  const ladder = (await exec(`cd /app/static/${cacheKey} && ls ${name}_*_init.mp4 | wc -l`, { allowFail: true })).toString().trim()
  check('ladder is 1080p + 720p + 480p video and 2 audio tracks (5 streams)', ladder === '5', ladder)
  const frames = Number(
    (
      await exec(
        `cd /app/static/${cacheKey} && cat ${name}_0_init.mp4 $(ls ${name}_0_seg_*.m4s | sort -V) > /tmp/f.mp4 && ffprobe -v error -count_frames -select_streams v:0 -show_entries stream=nb_read_frames -of csv=p=0 /tmp/f.mp4`,
        { allowFail: true }
      )
    )
      .toString()
      .trim()
  )
  check('the source frame rate (24 fps = 576 frames) is kept, not forced to 30 (720)', frames >= 570 && frames <= 580, frames)
  const leftovers = (await exec('ls /app/static/cache/video | grep "\\.tmp-" || true', { allowFail: true })).toString().trim()
  check('no half-built folder is left behind', leftovers === '', leftovers)

  // A job that fails says why and leaves nothing at the cache key
  const bad = await mmedia('/media/transform', {
    method: 'POST',
    headers: json,
    body: JSON.stringify({ taskType: 'transform:video', wait: false, payload: { cacheKey: 'cache/video/missing-secret', mediaOriginId: 'processed_e2e_not-there.mov', modifiers: {} } }),
  })
  const badId = ((await bad.json()) as { jobId?: string }).jobId!
  const failed = await waitFor(
    'the failing job to report',
    async () => {
      const body = (await (await mmedia(`/media/transform/${badId}`)).json()) as { status: string; error?: string }
      return body.status === 'error' || body.status === 'done' ? body : undefined
    },
    120_000
  )
  check('a failing job reports an error with a short reason', failed?.status === 'error' && !!failed.error && failed.error.length <= 200, failed)
  const folder = (await exec('ls /app/static/cache/video | grep "missing-secret" || true', { allowFail: true })).toString().trim()
  check('a failed job leaves no folder at the cache key', folder === '', folder)
  check('an unknown job id is a 404', (await mmedia('/media/transform/00000000-0000-0000-0000-000000000000')).status === 404)
}
