// /optimize checks (audio). Fixtures are made with the ffmpeg inside the mmedia container.

interface Context {
  mmedia: (path: string, init?: RequestInit, key?: string | null) => Promise<Response>
  check: (name: string, ok: boolean, detail?: unknown) => void
  exec: (script: string, opts?: { allowFail?: boolean }) => Promise<Buffer>
  put: (name: string, bytes: Uint8Array) => Promise<string>
  optimize: (url: string, preset: string, timeoutMs?: number) => Promise<any>
}

export default async function ({ mmedia, check, exec, put, optimize }: Context) {
  console.log('\n---- optimize (audio) ----')
  const make = async (name: string, args: string) => put(name, await exec(`ffmpeg -y -v error ${args} /tmp/${name} && cat /tmp/${name}`))
  const music = (rate: number, seconds: number, channels = 2) =>
    `-f lavfi -i "sine=frequency=440:sample_rate=${rate}:duration=${seconds}" -f lavfi -i "anoisesrc=color=pink:amplitude=0.1:sample_rate=${rate}:duration=${seconds}" -filter_complex amix=inputs=2 -ac ${channels}`

  const inspect = async (jobId: string) => {
    const out = await exec(`ffprobe -v error -print_format json -show_format -show_streams /app/static/optimize/${jobId}/output.*`)
    const data = JSON.parse(out.toString())
    const audio = data.streams.find((s: any) => s.codec_type === 'audio')
    const tags = Object.fromEntries(Object.entries({ ...data.format.tags, ...audio?.tags }).map(([key, value]) => [key.toLowerCase(), value]))
    return { duration: Number(data.format.duration), audio, cover: data.streams.find((s: any) => s.disposition?.attached_pic), tags }
  }
  /** Hash of the decoded samples: equal hashes mean bit-exact audio */
  const pcmHash = async (path: string, format: string) => (await exec(`ffmpeg -v error -i ${path} -map 0:a -f ${format} - | md5sum`)).toString().split(' ')[0]
  const done = (job: any) => (job.status === 'completed' ? inspect(job.jobId) : Promise.resolve(undefined))

  const wavUrl = await make('track.wav', `${music(44_100, 4)} -c:a pcm_s16le -metadata title="Test Song" -metadata artist="Tester"`)
  const sizes: Record<string, number> = {}
  for (const preset of ['lossless', 'balanced', 'compressed']) {
    const job = await optimize(wavUrl, preset)
    const format = preset === 'lossless' ? 'flac' : 'opus'
    check(
      `optimize audio wav ${preset}: completed as smaller ${format}`,
      job.status === 'completed' && job.output?.format === format && !job.output.passthrough && job.output.size < job.input.size,
      job
    )
    const info = await done(job)
    if (!info) continue
    check(
      `optimize audio wav ${preset}: stereo, duration, tags${preset === 'lossless' ? ', 44.1 kHz' : ', 48 kHz'}`,
      info.audio.channels === 2 &&
        Math.abs(info.duration - 4) < 0.05 &&
        info.tags.title === 'Test Song' &&
        info.tags.artist === 'Tester' &&
        info.audio.sample_rate === (preset === 'lossless' ? '44100' : '48000'),
      info
    )
    if (preset === 'lossless') {
      const [source, output] = [await pcmHash('/tmp/track.wav', 's16le'), await pcmHash(`/app/static/optimize/${job.jobId}/output.flac`, 's16le')]
      check('optimize audio lossless is bit-exact', source === output, { source, output })
    }
    const res = await mmedia(job.downloadUrl)
    const bytes = await res.arrayBuffer()
    check(
      `optimize audio wav ${preset}: download`,
      res.status === 200 && res.headers.get('content-type') === (format === 'flac' ? 'audio/flac' : 'audio/ogg') && bytes.byteLength === job.output.size,
      { status: res.status, bytes: bytes.byteLength }
    )
    sizes[preset] = job.output.size
  }
  console.log(
    `      ${Object.entries(sizes)
      .map(([name, size]) => `${name} ${size} B`)
      .join('; ')}`
  )
  check('optimize audio presets are ordered by size', sizes.compressed! < sizes.balanced! && sizes.balanced! < sizes.lossless!, sizes)

  // 24-bit stays 24-bit and bit-exact
  const hires = await optimize(await make('hires.wav', `${music(96_000, 2)} -c:a pcm_s24le`), 'lossless')
  const hiresInfo = await done(hires)
  check(
    'optimize audio lossless keeps 24-bit 96 kHz bit-exact',
    hiresInfo?.audio.codec_name === 'flac' &&
      hiresInfo.audio.sample_rate === '96000' &&
      hiresInfo.audio.bits_per_raw_sample === '24' &&
      (await pcmHash('/tmp/hires.wav', 's24le')) === (await pcmHash(`/app/static/optimize/${hires.jobId}/output.flac`, 's24le')),
    { hires, hiresInfo }
  )
  const float = await optimize(await make('float.wav', `${music(48_000, 1)} -c:a pcm_f32le`), 'lossless')
  check('optimize audio leaves 32-bit float untouched on lossless', float.output?.passthrough === true && String(float.output.reason).includes('FLAC'), float)

  // Cover art survives both targets
  await exec('ffmpeg -y -v error -f lavfi -i testsrc2=size=600x600 -frames:v 1 /tmp/cover.jpg')
  const covered = await make(
    'covered.mp3',
    `${music(44_100, 3)} -i /tmp/cover.jpg -map "[out]" -map 2 -c:v copy -disposition:v attached_pic -c:a libmp3lame -b:a 320k -id3v2_version 3 -metadata title="Covered"`.replace(
      'amix=inputs=2',
      '"amix=inputs=2[out]"'
    )
  )
  const coveredOpus = await optimize(covered, 'balanced')
  const coveredInfo = await done(coveredOpus)
  check(
    'optimize audio mp3 -> opus keeps cover art and title',
    coveredInfo?.audio.codec_name === 'opus' && coveredInfo.cover?.width === 600 && coveredInfo.tags.title === 'Covered' && !coveredOpus.output.notes,
    { coveredOpus, coveredInfo }
  )
  const coveredFlac = await optimize(
    await make(
      'covered.flac',
      `${music(48_000, 3)} -i /tmp/cover.jpg -map "[out]" -map 2 -c:v copy -disposition:v attached_pic -c:a flac -compression_level 0`.replace('amix=inputs=2', '"amix=inputs=2[out]"')
    ),
    'lossless'
  )
  const flacInfo = await done(coveredFlac)
  check('optimize audio flac lossless keeps cover art', coveredFlac.output?.passthrough === false && flacInfo?.cover?.width === 600, { coveredFlac, flacInfo })

  // Mono and surround
  const mono = await done(await optimize(await make('mono.wav', `${music(48_000, 2, 1)} -c:a pcm_s16le`), 'balanced'))
  check('optimize audio keeps mono', mono?.audio.channels === 1, mono)
  const surround = await done(
    await optimize(await make('surround.wav', '-f lavfi -i anoisesrc=amplitude=0.1:sample_rate=48000:duration=2 -af "pan=5.1|c0=c0|c1=c0|c2=c0|c3=c0|c4=c0|c5=c0" -c:a pcm_s16le'), 'compressed')
  )
  check('optimize audio keeps 6 channels', surround?.audio.channels === 6, surround)

  // Ogg tags live on the stream
  const ogg = await done(await optimize(await make('song.ogg', `${music(48_000, 3)} -c:a libvorbis -b:a 320k -metadata title="Ogg Song"`), 'compressed'))
  check('optimize audio ogg keeps tags', ogg?.audio.codec_name === 'opus' && ogg.tags.title === 'Ogg Song', ogg)

  // Never larger / never re-encoded for nothing
  const low = await optimize(await make('low.mp3', `${music(44_100, 2)} -c:a libmp3lame -b:a 64k`), 'balanced')
  check('optimize audio leaves an already small source untouched', low.output?.passthrough === true && low.output.format === 'mp3' && low.output.size === low.input.size, low)
}
