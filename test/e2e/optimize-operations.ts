// /optimize operations: progress, restart recovery, time limits and expiry. Restarts the mmedia container.

interface Context {
  mmedia: (path: string, init?: RequestInit, key?: string | null) => Promise<Response>
  check: (name: string, ok: boolean, detail?: unknown) => void
  waitFor: <T>(label: string, fn: () => Promise<T | undefined>, timeoutMs?: number) => Promise<T | undefined>
  exec: (script: string, opts?: { allowFail?: boolean }) => Promise<Buffer>
  driveStub: string
  /** Restarts the same container */
  restart: () => Promise<void>
  /** Replaces the container with one that has these extra environment variables */
  recreate: (env: Record<string, string>) => Promise<void>
}

export default async function ({ mmedia, check, waitFor, exec, driveStub, restart, recreate }: Context) {
  console.log('\n---- optimize (operations) ----')
  const put = async (name: string, script: string) => {
    await fetch(`${driveStub}/files/${name}`, { method: 'PUT', body: await exec(script) })
    return `http://drive:3004/files/${name}`
  }
  const create = async (url: string, preset = 'balanced') =>
    ((await (await mmedia('/optimize', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url, preset }) })).json()) as any).jobId as string
  const state = async (id: string) => (await (await mmedia(`/optimize/${id}`)).json()) as any
  const until = (label: string, id: string, ok: (job: any) => boolean, timeoutMs: number) =>
    waitFor(
      label,
      async () => {
        const job = await state(id)
        return ok(job) ? job : undefined
      },
      timeoutMs
    )
  const finished = (job: any) => job.status === 'completed' || job.status === 'failed'
  const encodingPast = (percent: number) => (job: any) => job.progress?.stage === 'encoding' && job.progress.percent > percent
  const filesOf = async (id: string) => (await exec(`ls /app/static/optimize/${id} 2>/dev/null || true`)).toString().trim()
  const ffmpegCount = async () => Number((await exec('grep -lx ffmpeg /proc/[0-9]*/comm 2>/dev/null | wc -l')).toString())

  const fixtures = async () => ({
    // Takes minutes to encode
    long: await put(
      'endless.mp4',
      'ffmpeg -v error -f lavfi -i testsrc2=size=1280x720:rate=30:duration=600 -c:v libx264 -preset ultrafast -pix_fmt yuv420p -f mp4 -movflags frag_keyframe+empty_moov -'
    ),
    short: await put('brief.mp4', 'ffmpeg -v error -f lavfi -i testsrc2=size=320x240:rate=25:duration=2 -c:v libx264 -crf 12 -pix_fmt yuv420p -f mp4 -movflags frag_keyframe+empty_moov -'),
    image: await put('still.png', 'ffmpeg -v error -f lavfi -i testsrc2=size=640x480 -frames:v 1 -f image2pipe -c:v png -'),
  })

  // These checks need encodes that outlast the limits, so they always use the software encoder
  await recreate({ E2E_HW_ACCEL: 'off' })

  // ---- Progress and restart ----
  let urls = await fixtures()
  const first = await create(urls.long)
  const early = await until('encoding progress', first, encodingPast(0), 120_000)
  check('progress reports the encoding stage with a percentage', !!early && early.status === 'processing' && early.progress.percent < 100, early)
  const later = early && (await until('progress to advance', first, encodingPast(early.progress.percent), 120_000))
  check('progress advances', !!later, later)

  const behind = await create(urls.long)
  const waiting = await until('second video waiting', behind, (job) => job.progress?.stage === 'waiting', 60_000)
  check('a video behind another reports waiting', !!waiting, waiting ?? (await state(behind)))
  const queued = [await create(urls.long), await create(urls.long)]
  // The sweep runs at the start of every minute: wait until it has run once while the jobs are alive
  await new Promise((resolve) => setTimeout(resolve, 63_000 - (Date.now() % 60_000)))
  const alive = await Promise.all([first, behind, ...queued].map((id) => state(id)))
  check(
    'the sweep leaves live jobs alone',
    alive.every((job) => job.status === 'queued' || job.status === 'processing'),
    alive.map((job) => [job.status, job.error])
  )

  await restart()
  const lost = await Promise.all([first, behind, ...queued].map((id) => until('lost job to fail', id, finished, 90_000)))
  check(
    'jobs lost in a restart are marked failed',
    lost.every((job) => job?.status === 'failed' && job.error.includes('restart') && !!job.expiresAt && !job.progress),
    lost
  )
  const leftovers = await Promise.all([first, behind, ...queued].map((id) => filesOf(id)))
  check(
    'files of lost jobs are removed',
    leftovers.every((files) => files === ''),
    leftovers
  )
  const after = await until('job after restart', await create(urls.image), finished, 60_000)
  check('new jobs work after a restart', after?.status === 'completed', after)

  // ---- Time limits and expiry: 15 s stall limit, 43 s total limit, 90 s lifetime ----
  await recreate({ E2E_OPTIMIZE_STALL_MINUTES: '0.25', E2E_OPTIMIZE_MAX_HOURS: '0.012', E2E_OPTIMIZE_TTL_HOURS: '0.025' })
  urls = await fixtures()

  const stuck = await create(urls.long)
  await until('encode to start', stuck, encodingPast(0), 60_000)
  const stoppedAt = Date.now()
  await exec('for f in /proc/[0-9]*/comm; do [ "$(cat $f 2>/dev/null)" = ffmpeg ] && p=${f%/comm} && kill -STOP ${p#/proc/}; done; true')
  const stalled = await until('stalled job to fail', stuck, finished, 60_000)
  check('a stalled encode fails the job', stalled?.status === 'failed' && String(stalled.error).includes('no progress'), stalled)
  console.log(`      stalled job failed after ${((Date.now() - stoppedAt) / 1000).toFixed(0)}s`)
  check('the stalled encoder is killed and its files removed', (await ffmpegCount()) === 0 && (await filesOf(stuck)) === '', [await ffmpegCount(), await filesOf(stuck)])

  const startedAt = Date.now()
  const slow = await create(urls.long)
  await until('slow job to start', slow, encodingPast(0), 60_000)
  const patient = await create(urls.short)
  const capped = await until('total limit', slow, finished, 100_000)
  check('a job over the total limit fails', capped?.status === 'failed' && String(capped.error).includes('hour limit'), capped)
  console.log(`      total limit hit after ${((Date.now() - startedAt) / 1000).toFixed(0)}s`)
  const waited = await until('waiting job', patient, finished, 60_000)
  check('time spent waiting for the encoder does not count against the limit', waited?.status === 'completed', waited)
  check('no encoder is left running', (await ffmpegCount()) === 0)

  const image = await create(urls.image)
  const completed = await until('image job', image, finished, 60_000)
  check(
    'a finished job states when it expires',
    completed?.status === 'completed' && Math.abs(Date.parse(completed.expiresAt) - Date.parse(completed.finishedAt) - 90_000) < 1000 && (await filesOf(image)) !== '',
    completed
  )
  const gone = await waitFor('expiry', async () => ((await mmedia(`/optimize/${image}`)).status === 404 ? true : undefined), 300_000)
  const download = (await mmedia(`/optimize/${image}/download`)).status
  check('an expired job and its files are gone', !!gone && download === 404 && (await filesOf(image)) === '', { gone, download, files: await filesOf(image) })
}
