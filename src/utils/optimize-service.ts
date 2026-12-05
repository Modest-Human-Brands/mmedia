// The /optimize behaviour, independent of the runtime that serves it (Motia or iii).
import { randomUUID } from 'node:crypto'
import { readdir, rm, stat } from 'node:fs/promises'
import sharp from 'sharp'
import ensureDir from './ensure-dir'
import createJobControl from './job-control'
import { log } from './log'
import optimizeImage from './optimize-image'
import { isJobId, nameFromUrl, OPTIMIZE_DIRECTORY, OPTIMIZE_PRESETS, optimizeRequestSchema, PROCESS_ID, ttlMs, type OptimizeJob, type OptimizeProgress } from './optimize-job'
import optimizeVideo from './optimize-video'
import download, { checkUrl, PermanentError } from './safe-download'

export interface JobStore {
  get(jobId: string): Promise<OptimizeJob | null | undefined>
  set(job: OptimizeJob): Promise<unknown>
  delete(jobId: string): Promise<unknown>
  list(): Promise<OptimizeJob[]>
}

const PROGRESS_INTERVAL_MS = 2000

const removeFiles = (jobId: string) => rm(`${OPTIMIZE_DIRECTORY}/${jobId}`, { recursive: true, force: true })
const findJob = async (store: JobStore, jobId: string) => (isJobId(jobId) ? await store.get(jobId) : null)

export default function createOptimizeService(store: JobStore, enqueue: (message: { jobId: string; url: string }) => Promise<unknown>) {
  // A redelivered message must not start a second encode into the same directory
  const running = new Set<string>()

  async function create(body: unknown) {
    const parsed = optimizeRequestSchema.safeParse(body)
    if (!parsed.success) return { status: 400 as const, body: { error: `Body must be { url, preset } with preset one of ${OPTIMIZE_PRESETS.join(', ')}` } }
    const { url, preset } = parsed.data

    let source: URL
    try {
      source = (await checkUrl(url)).url
    } catch (error) {
      if (error instanceof PermanentError) return { status: 400 as const, body: { error: error.message } }
      throw error
    }

    const jobId = randomUUID()
    await store.set({ jobId, status: 'queued', preset, name: nameFromUrl(source), createdAt: new Date().toISOString(), owner: PROCESS_ID })
    // The URL travels only on the queue: it may carry a signed token
    await enqueue({ jobId, url })

    return { status: 202 as const, body: { jobId, status: 'queued' as const, statusUrl: `/optimize/${jobId}` } }
  }

  async function status(jobId: string) {
    const job = await findJob(store, jobId)
    if (!job) return { status: 404 as const, body: { error: 'Unknown job' } }

    const { status, preset, createdAt, progress, finishedAt, input, output, error } = job
    return {
      status: 200 as const,
      body: {
        jobId,
        status,
        preset,
        createdAt,
        progress: status === 'processing' ? progress : undefined,
        finishedAt,
        expiresAt: finishedAt && new Date(Date.parse(finishedAt) + ttlMs()).toISOString(),
        input,
        // The server-side path stays private
        output: output && {
          size: output.size,
          format: output.format,
          contentType: output.contentType,
          passthrough: output.passthrough,
          reason: output.reason,
          notes: output.notes,
          encoder: output.encoder,
          quality: output.quality,
          ssim: output.ssim,
        },
        downloadUrl: status === 'completed' ? `/optimize/${jobId}/download` : undefined,
        error,
      },
    }
  }

  /** The optimized file of a completed job with the headers to serve it, or the error to answer with. */
  async function file(jobId: string) {
    const job = await findJob(store, jobId)
    if (!job) return { error: { status: 404 as const, body: { error: 'Unknown job' } } }
    if (job.status !== 'completed' || !job.output) return { error: { status: 409 as const, body: { error: `Job is ${job.status}` } } }

    const found = await stat(job.output.path).catch(() => null)
    if (!found) return { error: { status: 404 as const, body: { error: 'The file is no longer available' } } }

    return {
      path: job.output.path,
      headers: {
        'content-type': job.output.contentType,
        'content-length': String(found.size),
        'content-disposition': `attachment; filename="${job.name}.${job.output.extension}"`,
      },
    }
  }

  /** Downloads the source and re-encodes it. */
  async function run({ jobId, url }: { jobId: string; url: string }) {
    const job = await store.get(jobId)
    if (!job || job.status === 'completed' || job.status === 'failed' || running.has(jobId)) return
    // Accepted by a process that is gone: such jobs are not resumed, the sweep marks them failed
    if (job.owner !== PROCESS_ID) return
    running.add(jobId)

    const directory = `${OPTIMIZE_DIRECTORY}/${jobId}`
    const processing: OptimizeJob = { ...job, status: 'processing' }
    // Writes are chained so a late progress update can never overwrite the final state
    let writes: Promise<unknown> = store.set(processing)
    let reported: { stage?: string; at: number } = { at: 0 }
    const report = (progress: OptimizeProgress) => {
      if (progress.stage === reported.stage && Date.now() - reported.at < PROGRESS_INTERVAL_MS) return
      reported = { stage: progress.stage, at: Date.now() }
      writes = writes.then(() => store.set({ ...processing, progress })).catch((error) => log.warn('Could not store progress', { jobId, error: String(error) }))
    }
    const control = createJobControl(report)
    const finish = async (result: Partial<OptimizeJob>) => {
      control.pause()
      await writes.catch(() => {})
      await store.set({ ...job, ...result, finishedAt: new Date().toISOString() })
    }

    try {
      await writes
      await ensureDir(directory)
      const sourcePath = `${directory}/source`
      report({ stage: 'downloading' })
      await download(url, sourcePath, { signal: control.signal, onProgress: (percent) => report({ stage: 'downloading', percent }) })

      const isImage = await sharp(sourcePath)
        .metadata()
        .then(
          () => true,
          () => false
        )
      const optimize = isImage ? optimizeImage : optimizeVideo
      const result = await optimize(sourcePath, directory, job.preset, control)
      await finish({ status: 'completed', ...result })
      log.info('Optimize job completed', { jobId, preset: job.preset, from: result.input.size, to: result.output.size, passthrough: result.output.passthrough })
    } catch (error) {
      // Downloads already retry inside the job, so any failure here is final
      const message = error instanceof Error ? error.message : String(error)
      log.error('Optimize job failed', { jobId, error: message })
      await removeFiles(jobId)
      await finish({ status: 'failed', error: message })
    } finally {
      control.pause()
      running.delete(jobId)
    }
  }

  /** Fails jobs lost in a restart and deletes expired jobs with their files. */
  async function sweep() {
    const jobs = await store.list()

    for (const job of jobs) {
      if (!job?.jobId || !isJobId(job.jobId)) continue

      if (job.status === 'queued' || job.status === 'processing') {
        if (job.owner === PROCESS_ID) continue
        await removeFiles(job.jobId)
        const { progress: _progress, ...lost } = job
        await store.set({ ...lost, status: 'failed', error: 'the job was interrupted by a restart; submit it again', finishedAt: new Date().toISOString() })
        log.warn('Optimize job lost in a restart', { jobId: job.jobId })
      } else if (Date.now() - Date.parse(job.finishedAt ?? job.createdAt) >= ttlMs()) {
        // Files first: if this stops halfway, the record is still there to retry from
        await removeFiles(job.jobId)
        await store.delete(job.jobId)
        log.info('Optimize job expired', { jobId: job.jobId })
      }
    }

    // Files whose record is gone, e.g. the state store was lost but the files were not
    const known = new Set(jobs.map((job) => job?.jobId))
    for (const name of await readdir(OPTIMIZE_DIRECTORY).catch(() => [] as string[])) {
      if (!isJobId(name) || known.has(name)) continue
      const info = await stat(`${OPTIMIZE_DIRECTORY}/${name}`).catch(() => null)
      if (info && Date.now() - info.mtimeMs >= ttlMs()) await removeFiles(name)
    }
  }

  return { create, status, file, run, sweep }
}
