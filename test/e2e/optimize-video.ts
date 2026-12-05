// /optimize checks (video). Fixtures are made with the ffmpeg inside the mmedia container.

interface Context {
  mmedia: (path: string, init?: RequestInit, key?: string | null) => Promise<Response>
  check: (name: string, ok: boolean, detail?: unknown) => void
  waitFor: <T>(label: string, fn: () => Promise<T | undefined>, timeoutMs?: number) => Promise<T | undefined>
  exec: (script: string, opts?: { allowFail?: boolean }) => Promise<Buffer>
  put: (name: string, bytes: Uint8Array) => Promise<string>
  optimize: (url: string, preset: string, timeoutMs?: number) => Promise<any>
  expectNvenc: boolean
}

export default async function ({ mmedia, check, exec, put, optimize, expectNvenc }: Context) {
  const encoderName = expectNvenc ? 'av1_nvenc' : 'libsvtav1'
  console.log('\n---- optimize (video) ----')
  const make = async (name: string, args: string) => put(name, await exec(`ffmpeg -y -v error ${args} /tmp/${name} && cat /tmp/${name}`))
  const source = (size: string, seconds: number, rate = '30000/1001') => `-f lavfi -i testsrc2=size=${size}:rate=${rate}:duration=${seconds},noise=alls=6:allf=t`
  const tone = (rate: number, seconds: number) => `-f lavfi -i sine=frequency=440:sample_rate=${rate}:duration=${seconds}`
  const H264 = '-c:v libx264 -crf 12 -pix_fmt yuv420p'

  /** Streams of a finished job's output, read inside the container */
  const inspect = async (jobId: string) => {
    const out = await exec(`ffprobe -v error -count_frames -print_format json -show_format -show_streams /app/static/optimize/${jobId}/output.*`)
    const data = JSON.parse(out.toString())
    return { format: data.format, video: data.streams.find((s: any) => s.codec_type === 'video'), audio: data.streams.find((s: any) => s.codec_type === 'audio') }
  }
  const psnr = async (jobId: string, name: string) => {
    const out = await exec(`ffmpeg -nostats -i /app/static/optimize/${jobId}/output.mp4 -i /tmp/${name} -lavfi "[0:v][1:v]psnr" -f null - 2>&1 | grep -o "average:[0-9.]*"`)
    return Number(out.toString().split(':')[1])
  }

  const mainUrl = await make(
    'main.mp4',
    `-f lavfi -i testsrc2=size=640x360:rate=30000/1001:duration=3 ${tone(48_000, 3)} -ac 2 ${H264} -color_primaries bt709 -color_trc bt709 -colorspace bt709 -c:a aac -b:a 256k`
  )
  const results: Record<string, { size: number; psnr: number }> = {}
  for (const preset of ['lossless', 'balanced', 'compressed']) {
    const job = await optimize(mainUrl, preset)
    check(`optimize video ${preset}: completed as smaller MP4`, job.status === 'completed' && job.output?.format === 'mp4' && !job.output.passthrough && job.output.size < job.input.size, job)
    if (job.status !== 'completed') continue
    check(`optimize video ${preset}: encoded with ${encoderName}`, job.output.encoder === encoderName, job.output)
    if (preset === 'lossless') check('optimize video lossless passes the SSIM gate', job.output.ssim >= 0.98, job.output)
    const { format, video, audio } = await inspect(job.jobId)
    check(
      `optimize video ${preset}: single AV1 file, same resolution, frame rate, frame count and colour`,
      video.codec_name === 'av1' &&
        video.width === 640 &&
        video.height === 360 &&
        video.avg_frame_rate === '30000/1001' &&
        video.nb_read_frames === '90' &&
        video.color_space === 'bt709' &&
        format.format_name.includes('mp4'),
      video
    )
    check(`optimize video ${preset}: Opus stereo audio`, audio?.codec_name === 'opus' && audio.channels === 2, audio)
    const res = await mmedia(job.downloadUrl)
    const bytes = await res.arrayBuffer()
    check(`optimize video ${preset}: download`, res.status === 200 && res.headers.get('content-type') === 'video/mp4' && bytes.byteLength === job.output.size, {
      status: res.status,
      bytes: bytes.byteLength,
    })
    results[preset] = { size: job.output.size, psnr: await psnr(job.jobId, 'main.mp4') }
  }
  console.log(
    `      ${Object.entries(results)
      .map(([name, r]) => `${name} ${r.size} B @ ${r.psnr.toFixed(1)} dB`)
      .join('; ')}`
  )
  const { lossless, balanced, compressed } = results
  check(
    'optimize video presets are ordered by size and quality',
    !!compressed && compressed.size < balanced!.size && balanced!.size < lossless!.size && compressed.psnr < balanced!.psnr && balanced!.psnr < lossless!.psnr,
    results
  )
  check('optimize video lossless stays close to the source (PSNR >= 38 dB)', (lossless?.psnr ?? 0) >= 38, lossless)

  // 10-bit, mono 44.1 kHz audio (48 kHz is the one allowed change), Matroska input
  const deep = await optimize(await make('deep.mkv', `${source('320x240', 2, '25')} ${tone(44_100, 2)} -c:v libx264 -crf 12 -pix_fmt yuv420p10le -c:a pcm_s16le`), 'balanced')
  const deepInfo = deep.status === 'completed' ? await inspect(deep.jobId) : undefined
  check(
    'optimize video keeps 10-bit and mono (mkv in, mp4 out)',
    deep.output?.format === 'mp4' && deepInfo?.video.pix_fmt === 'yuv420p10le' && deepInfo.audio.codec_name === 'opus' && deepInfo.audio.channels === 1,
    { deep, deepInfo }
  )

  // Lossless preset with lossless audio stays lossless
  const flac = await optimize(`${deep.status === 'completed' ? 'http://drive:3004/files/deep.mkv' : ''}`, 'lossless')
  const flacInfo = flac.status === 'completed' ? await inspect(flac.jobId) : undefined
  check('optimize video lossless keeps PCM audio lossless (FLAC)', flac.output?.passthrough || flacInfo?.audio.codec_name === 'flac', { flac, audio: flacInfo?.audio })

  // 5.1 surround and a silent video
  const surround = await optimize(await make('surround.mp4', `${source('320x240', 2)} -f lavfi -i anullsrc=channel_layout=5.1:sample_rate=48000 -t 2 ${H264} -c:a ac3 -b:a 640k`), 'compressed')
  const surroundInfo = surround.status === 'completed' ? await inspect(surround.jobId) : undefined
  check('optimize video keeps 6 audio channels', surroundInfo?.audio.channels === 6, { surround, audio: surroundInfo?.audio })
  const silent = await optimize(await make('silent.mp4', `${source('320x240', 2)} ${H264}`), 'balanced')
  check('optimize video without audio', silent.status === 'completed' && !silent.output.passthrough, silent)

  // Rotated phone video: the displayed size must not change
  await make('landscape.mp4', `${source('640x360', 2)} ${H264}`)
  const portrait = await optimize(await make('portrait.mp4', '-display_rotation 90 -i /tmp/landscape.mp4 -c copy'), 'balanced')
  const portraitInfo = portrait.status === 'completed' ? await inspect(portrait.jobId) : undefined
  check('optimize video keeps the displayed orientation', portrait.input?.width === 360 && portrait.input.height === 640 && portraitInfo?.video.width === 360 && portraitInfo.video.height === 640, {
    portrait,
    video: portraitInfo?.video,
  })

  // Passthrough: a format the encoder cannot keep, and a source that would grow
  const full = await optimize(await make('full.mp4', `${source('320x240', 1)} -c:v libx264 -crf 12 -pix_fmt yuv444p`), 'balanced')
  check('optimize video leaves 4:4:4 untouched', full.output?.passthrough === true && String(full.output.reason).includes('yuv444p'), full)
  const smallUrl = await make('small.mp4', `${source('320x240', 2)} -c:v libx264 -crf 48 -pix_fmt yuv420p`)
  const small = await optimize(smallUrl, 'lossless')
  check('optimize video never returns a larger file (passthrough)', small.output?.passthrough === true && small.output.size === small.input.size && small.output.format === 'mp4', small)

  // Heavy grain cannot be reproduced closely: the gate must either reach the threshold or return the original
  const grain = await optimize(await make('grain.mp4', `-f lavfi -i testsrc2=size=320x240:rate=25:duration=2,noise=alls=30:allf=t ${H264}`), 'lossless', 300_000)
  check(
    'optimize video lossless never ships below the SSIM threshold',
    grain.status === 'completed' && (grain.output.passthrough ? String(grain.output.reason).includes('visually lossless') : grain.output.ssim >= 0.98),
    grain
  )
  console.log(`      grain: ${grain.output?.passthrough ? 'original returned' : `${grain.output?.encoder} q${grain.output?.quality} ssim ${grain.output?.ssim}`}`)

  // The early stop must not reject a source that only a later quality step can match
  const late = await optimize(await make('late.mp4', `-f lavfi -i testsrc2=size=640x360:rate=30:duration=2,noise=alls=18:allf=t ${H264}`), 'lossless', 300_000)
  check('optimize video lossless still reaches the threshold on a later step', late.output?.passthrough === false && late.output.ssim >= 0.98 && late.output.quality < 20, late)

  // Far below the threshold on the first attempt: give up early and return the original
  const hopeless = await optimize(await make('hopeless.mp4', `-f lavfi -i color=c=gray:size=640x360:rate=30:duration=2,noise=alls=10:allf=t ${H264}`), 'lossless', 300_000)
  check('optimize video lossless returns the original when hopeless', hopeless.output?.passthrough === true && String(hopeless.output.reason).includes('visually lossless'), hopeless)

  // Below NVENC's minimum frame size: software takes over without disabling the GPU
  const little = await optimize(await make('little.mp4', `${source('128x96', 1)} ${H264}`), 'balanced')
  check('optimize video tiny frame completes', little.status === 'completed', little)
  console.log(`      128x96: ${little.output?.encoder ?? 'original returned'}`)

  // Hostile and unsupported input
  const playlist = await put('evil.m3u8', Buffer.from('#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXTINF:10,\nfile:///etc/passwd\n#EXT-X-ENDLIST\n'))
  const evil = await optimize(playlist, 'balanced')
  check('optimize rejects a playlist input', evil.status === 'failed' && String(evil.error).includes('unsupported'), evil)
  const junk = await optimize(await put('junk.mp4', Buffer.from('not a video at all')), 'balanced')
  check('optimize rejects junk', junk.status === 'failed' && String(junk.error).includes('unsupported'), junk)

  // A long encode (minutes) must run once and finish; part of the probes
  if (process.env.E2E_PROBES === '1') {
    const started = Date.now()
    const pending = optimize(await make('long.mp4', `${source('1920x1080', 60, '30')} -c:v libx264 -preset ultrafast -crf 18 -pix_fmt yuv420p`), 'lossless', 900_000)
    // An image submitted behind it must not wait for the video
    await new Promise((resolve) => setTimeout(resolve, 3000))
    const imageStarted = Date.now()
    const image = await optimize(await put('behind.png', await exec('ffmpeg -v error -f lavfi -i testsrc2=size=640x480 -frames:v 1 -f image2pipe -c:v png -')), 'balanced')
    check('optimize image is not blocked by a long video', image.status === 'completed' && Date.now() - imageStarted < 30_000, image)
    const long = await pending
    const info = long.status === 'completed' ? await inspect(long.jobId) : undefined
    check('optimize long video completes once with every frame', long.status === 'completed' && (long.output.passthrough || info?.video.nb_read_frames === '1800'), {
      long,
      frames: info?.video.nb_read_frames,
    })
    if (long.status === 'completed') {
      const downloadStarted = Date.now()
      const res = await mmedia(long.downloadUrl)
      let received = 0
      for await (const chunk of res.body as any) received += chunk.length
      check('optimize large file downloads completely', res.status === 200 && received === long.output.size, { status: res.status, received, expected: long.output.size })
      console.log(`      downloaded ${received} B in ${((Date.now() - downloadStarted) / 1000).toFixed(1)}s`)
    }
    console.log(`      60 s 1080p took ${((Date.now() - started) / 1000).toFixed(0)}s; ${long.input?.size} B -> ${long.output?.size} B`)
  }
}
