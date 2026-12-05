// /optimize checks (images). Sources are served by the drive stub, which mmedia reaches as http://drive:3004.
import sharp from 'sharp'
import audioChecks from './optimize-audio'
import videoChecks from './optimize-video'

interface Context {
  mmedia: (path: string, init?: RequestInit, key?: string | null) => Promise<Response>
  check: (name: string, ok: boolean, detail?: unknown) => void
  waitFor: <T>(label: string, fn: () => Promise<T | undefined>, timeoutMs?: number) => Promise<T | undefined>
  exec: (script: string, opts?: { allowFail?: boolean }) => Promise<Buffer>
  expectNvenc: boolean
  driveStub: string
}

const INTERNAL = 'http://drive:3004'

/** Peak signal-to-noise ratio between two images of the same size, in dB. */
async function psnr(a: Buffer, b: Buffer) {
  const [x, y] = await Promise.all([a, b].map((image) => sharp(image).removeAlpha().raw().toBuffer()))
  if (x!.length !== y!.length) return 0
  let sum = 0
  for (let i = 0; i < x!.length; i++) sum += (x![i]! - y![i]!) ** 2
  return sum === 0 ? 99 : 10 * Math.log10(255 ** 2 / (sum / x!.length))
}

export default async function ({ mmedia, check, waitFor, exec, driveStub, expectNvenc }: Context) {
  const put = async (name: string, bytes: Uint8Array) => {
    await fetch(`${driveStub}/files/${name}`, { method: 'PUT', body: bytes })
    return `${INTERNAL}/files/${name}`
  }
  const create = (body: unknown, key?: string | null) => mmedia('/optimize', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }, key)
  const optimize = async (url: string, preset: string, timeoutMs = 120_000) => {
    const res = await create({ url, preset })
    const created = (await res.json()) as any
    if (res.status !== 202) return { status: 'rejected', error: created }
    const job = await waitFor(
      `optimize ${preset}`,
      async () => {
        const state = (await (await mmedia(`/optimize/${created.jobId}`)).json()) as any
        return ['completed', 'failed'].includes(state.status) ? state : undefined
      },
      timeoutMs
    )
    return (job ?? { status: 'timeout' }) as any
  }
  const fetchResult = async (job: any) => {
    const res = await mmedia(job.downloadUrl)
    return { res, bytes: Buffer.from(await res.arrayBuffer()) }
  }

  console.log('\n---- optimize (images) ----')
  const texture = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 60 } } })
    .blur(1.5)
    .png()
    .toBuffer()
  const jpeg = await sharp(texture)
    .withExif({ IFD0: { Make: 'TestCam' } })
    .jpeg({ quality: 97, chromaSubsampling: '4:4:4' })
    .toBuffer()
  const jpegUrl = await put('holiday%20photo.jpg', jpeg)

  const results: Record<string, { size: number; psnr: number }> = {}
  for (const preset of ['lossless', 'balanced', 'compressed']) {
    const job = await optimize(jpegUrl, preset)
    check(`optimize jpeg ${preset}: completed as smaller AVIF`, job.status === 'completed' && job.output?.format === 'avif' && !job.output.passthrough && job.output.size < jpeg.length, job)
    if (job.status !== 'completed') continue
    const { res, bytes } = await fetchResult(job)
    const meta = await sharp(bytes).metadata()
    check(
      `optimize jpeg ${preset}: download headers and size`,
      res.status === 200 &&
        res.headers.get('content-type') === 'image/avif' &&
        /attachment; filename=".+\.avif"/.test(res.headers.get('content-disposition') ?? '') &&
        bytes.length === job.output.size,
      { status: res.status, headers: Object.fromEntries(res.headers), bytes: bytes.length }
    )
    if (preset === 'lossless') check('optimize jpeg lossless passes the SSIM gate', job.output.ssim >= 0.98, job.output)
    check(`optimize jpeg ${preset}: resolution and EXIF kept`, meta.width === 800 && meta.height === 600 && !!meta.exif?.includes('TestCam'), {
      width: meta.width,
      height: meta.height,
      exif: !!meta.exif,
    })
    results[preset] = { size: bytes.length, psnr: await psnr(jpeg, bytes) }
  }
  console.log(
    `      source ${jpeg.length} B; ${Object.entries(results)
      .map(([name, r]) => `${name} ${r.size} B @ ${r.psnr.toFixed(1)} dB`)
      .join('; ')}`
  )
  const { lossless, balanced, compressed } = results
  check(
    'optimize presets are ordered by size and quality',
    !!compressed && compressed.size < balanced!.size && balanced!.size < lossless!.size && compressed.psnr < balanced!.psnr && balanced!.psnr < lossless!.psnr,
    results
  )
  check('optimize lossless stays close to the source (PSNR >= 38 dB)', (lossless?.psnr ?? 0) >= 38, lossless)

  // Transparency
  const alpha = await sharp(texture).ensureAlpha(0.5).png().toBuffer()
  const alphaJob = await optimize(await put('alpha.png', alpha), 'balanced')
  const alphaMeta = alphaJob.status === 'completed' ? await sharp((await fetchResult(alphaJob)).bytes).metadata() : undefined
  check('optimize png keeps the alpha channel', alphaMeta?.hasAlpha === true, alphaJob)

  // EXIF orientation: the displayed size must not change
  const portrait = await sharp(texture).withMetadata({ orientation: 6 }).jpeg({ quality: 97 }).toBuffer()
  const portraitJob = await optimize(await put('portrait.jpg', portrait), 'balanced')
  const portraitMeta = portraitJob.status === 'completed' ? await sharp((await fetchResult(portraitJob)).bytes).metadata() : undefined
  check('optimize keeps the displayed orientation', portraitMeta?.width === 600 && portraitMeta?.height === 800 && (portraitMeta.orientation ?? 1) === 1, {
    job: portraitJob,
    meta: portraitMeta && [portraitMeta.width, portraitMeta.height, portraitMeta.orientation],
  })

  // Never larger: an already tiny AVIF comes back untouched
  const tiny = await sharp(texture).avif({ quality: 10 }).toBuffer()
  const tinyJob = await optimize(await put('tiny.avif', tiny), 'lossless')
  check('optimize never returns a larger file (passthrough)', tinyJob.output?.passthrough === true && tinyJob.output.size === tiny.length && (await fetchResult(tinyJob)).bytes.equals(tiny), tinyJob)

  // 16-bit sources keep their bit depth by not being converted
  const deep = await sharp(texture).toColourspace('rgb16').png().toBuffer()
  const deepJob = await optimize(await put('deep.png', deep), 'compressed')
  check('optimize leaves a 16-bit image untouched', deepJob.output?.passthrough === true && deepJob.output.format === 'png', deepJob)

  // Failures
  const missing = await optimize(`${INTERNAL}/files/missing.jpg`, 'balanced')
  check('optimize missing source fails', missing.status === 'failed' && String(missing.error).includes('404'), missing)
  const redirected = await optimize(`${INTERNAL}/redirect?to=${encodeURIComponent('http://169.254.169.254/latest')}`, 'balanced')
  check('optimize blocks a redirect to a private address', redirected.status === 'failed' && String(redirected.error).includes('private'), redirected)
  const relative = await optimize(`${INTERNAL}/redirect?to=${encodeURIComponent('/files/holiday%20photo.jpg')}`, 'compressed')
  check('optimize follows an allowed redirect', relative.status === 'completed', relative)

  for (const url of [
    'http://169.254.169.254/latest/meta-data',
    'http://127.0.0.1:3111/health',
    'http://[::1]/x',
    'http://[::ffff:127.0.0.1]/x',
    'http://localhost/x',
    'http://2130706433/x',
    'http://s3:9000/e2e-drive',
    'file:///etc/passwd',
  ]) {
    const res = await create({ url, preset: 'balanced' })
    check(`optimize rejects ${url}`, res.status === 400, { status: res.status, body: await res.text() })
  }
  check('optimize unknown preset -> 400', (await create({ url: jpegUrl, preset: 'tiny' })).status === 400)
  check('optimize without api key -> 401', (await create({ url: jpegUrl, preset: 'balanced' }, null)).status === 401)
  const unknown = '00000000-0000-4000-8000-000000000000'
  check('optimize unknown job -> 404', (await mmedia(`/optimize/${unknown}`)).status === 404 && (await mmedia(`/optimize/${unknown}/download`)).status === 404)
  check('optimize download without api key -> 401', (await mmedia(`/optimize/${unknown}/download`, {}, null)).status === 401)

  await videoChecks({ mmedia, check, waitFor, exec, put, optimize, expectNvenc })
  await audioChecks({ mmedia, check, exec, put, optimize })

  // A real public HTTPS source exercises the address-pinned TLS path (needs internet access)
  if (process.env.E2E_PUBLIC_URL) {
    const live = await optimize(process.env.E2E_PUBLIC_URL, 'balanced')
    check('optimize fetches a public https URL', live.status === 'completed', live)
  }
}
