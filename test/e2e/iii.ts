// Checks that only matter on the iii engine: CORS, what reaches the disk, and a crash of the app process alone.

interface Context {
  mmedia: (path: string, init?: RequestInit, key?: string | null) => Promise<Response>
  check: (name: string, ok: boolean, detail?: unknown) => void
  waitFor: <T>(label: string, fn: () => Promise<T | undefined>, timeoutMs?: number) => Promise<T | undefined>
  exec: (script: string, opts?: { allowFail?: boolean }) => Promise<Buffer>
  driveStub: string
  baseUrl: string
  logs: () => Promise<string>
  restart: () => Promise<void>
}

const MARKER = 'e2eSecretMarker'

export default async function ({ mmedia, check, waitFor, exec, driveStub, baseUrl, logs, restart }: Context) {
  console.log('\n---- iii ----')
  const preflight = await fetch(`${baseUrl}/optimize`, {
    method: 'OPTIONS',
    headers: { Origin: 'http://app.test', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'x-api-key' },
  })
  check('CORS preflight is allowed from any origin', preflight.ok && preflight.headers.get('access-control-allow-origin') === '*', [preflight.status, Object.fromEntries(preflight.headers)])
  check('app log lines reach the container output', (await logs()).includes('mmedia iii worker registered'))

  const put = async (name: string, script: string) => {
    await fetch(`${driveStub}/files/${name}`, { method: 'PUT', body: await exec(script) })
    return `http://drive:3004/files/${name}`
  }
  // Takes minutes to encode
  const long = await put(
    'crash.mp4',
    'ffmpeg -v error -f lavfi -i testsrc2=size=1280x720:rate=30:duration=600 -c:v libx264 -preset ultrafast -pix_fmt yuv420p -f mp4 -movflags frag_keyframe+empty_moov -'
  )
  const still = await put('after-crash.png', 'ffmpeg -v error -f lavfi -i testsrc2=size=640x480 -frames:v 1 -f image2pipe -c:v png -')
  const create = async (url: string) =>
    ((await (await mmedia('/optimize', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url, preset: 'balanced' }) })).json()) as any).jobId as string
  const state = async (id: string) => (await (await mmedia(`/optimize/${id}`)).json()) as any
  const finished = (id: string, timeoutMs: number) =>
    waitFor(
      'job to finish',
      async () => {
        const job = await state(id)
        return ['completed', 'failed'].includes(job.status) ? job : undefined
      },
      timeoutMs
    )
  /** Files of the app or the engine that contain the marker carried in the source URLs */
  const leaks = async () => (await exec(`grep -rla ${MARKER} /app /root /tmp --exclude-dir=node_modules 2>/dev/null || true`)).toString().trim()

  // Two running and two waiting
  const ids: string[] = []
  for (let i = 0; i < 4; i++) ids.push(await create(`${long}?token=${MARKER}`))
  await waitFor('encoding', async () => ((await state(ids[0]!)).progress?.stage === 'encoding' ? true : undefined), 120_000)
  check('source URLs of running and waiting jobs are not on disk', (await leaks()) === '', await leaks())

  await exec('for f in /proc/[0-9]*; do tr "\\0" " " <$f/cmdline 2>/dev/null | grep -q "^bun src/iii/app.ts" && kill -9 ${f#/proc/}; done; true')
  const back = await waitFor('app to come back', async () => ((await fetch(`${baseUrl}/health`)).ok ? true : undefined), 60_000)
  check('a crashed app is started again', !!back)
  const lost = await Promise.all(ids.map((id) => finished(id, 100_000)))
  check(
    'jobs of a crashed app are marked failed, not run again',
    lost.every((job) => job?.status === 'failed' && String(job.error).includes('restart')),
    lost.map((job) => [job?.status, job?.error])
  )
  // Its encoders exit once their pipes break; iii does not reap them, so dead entries (state Z) may remain
  const encoders = async () => Number((await exec('grep -h "^[0-9]* (ffmpeg) [^Z]" /proc/[0-9]*/stat 2>/dev/null | wc -l')).toString())
  check('no encoder keeps running after the crash', !!(await waitFor('encoders to exit', async () => ((await encoders()) === 0 ? true : undefined), 30_000)), await encoders())
  const next = await finished(await create(`${still}?token=${MARKER}`), 60_000)
  check('new jobs work after the crash', next?.status === 'completed', next)

  await restart()
  check('source URLs are not on disk after a restart', (await leaks()) === '', await leaks())
  check('jobs survive a restart of the container', (await state(ids[0]!)).status === 'failed')
}
