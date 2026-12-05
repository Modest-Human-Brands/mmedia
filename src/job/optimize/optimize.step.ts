import { logger, queue, stateManager, type Handlers, type StepConfig } from 'motia'
import { rm } from 'node:fs/promises'
import { z } from 'zod'
import ensureDir from 'src/utils/ensure-dir'
import sharp from 'sharp'
import createJobControl from 'src/utils/job-control'
import optimizeImage from 'src/utils/optimize-image'
import optimizeVideo from 'src/utils/optimize-video'
import { OPTIMIZE_DIRECTORY, OPTIMIZE_STATE, type OptimizeJob, type OptimizeProgress } from 'src/utils/optimize-job'
import download from 'src/utils/safe-download'

export const config = {
  name: 'OptimizeWorker',
  description: 'Downloads a source URL and re-encodes it; results stay on the local filesystem',
  flows: ['optimize-flow'],
  triggers: [
    queue('media.optimize', {
      // Video encodes are serialised by the encode lock; the second slot lets images pass a long video
      config: { maxRetries: 3, concurrency: 2 },
      input: z.object({ jobId: z.string(), url: z.string() }),
    }),
  ],
} as const satisfies StepConfig

// A redelivered message must not start a second encode into the same directory
const running = new Set<string>()
const PROGRESS_INTERVAL_MS = 2000

export const handler: Handlers<typeof config> = async (input) => {
  const { jobId, url } = input as { jobId: string; url: string }
  const job = await stateManager.get<OptimizeJob>(OPTIMIZE_STATE, jobId)
  if (!job || job.status === 'completed' || job.status === 'failed' || running.has(jobId)) return
  running.add(jobId)

  const directory = `${OPTIMIZE_DIRECTORY}/${jobId}`
  const processing: OptimizeJob = { ...job, status: 'processing' }
  // Writes are chained so a late progress update can never overwrite the final state
  let writes: Promise<unknown> = stateManager.set(OPTIMIZE_STATE, jobId, processing)
  let reported: { stage?: string; at: number } = { at: 0 }
  const report = (progress: OptimizeProgress) => {
    if (progress.stage === reported.stage && Date.now() - reported.at < PROGRESS_INTERVAL_MS) return
    reported = { stage: progress.stage, at: Date.now() }
    writes = writes.then(() => stateManager.set(OPTIMIZE_STATE, jobId, { ...processing, progress })).catch((error) => logger.warn('Could not store progress', { jobId, error: String(error) }))
  }
  const control = createJobControl(report)
  const finish = async (result: Partial<OptimizeJob>) => {
    control.pause()
    await writes.catch(() => {})
    await stateManager.set(OPTIMIZE_STATE, jobId, { ...job, ...result, finishedAt: new Date().toISOString() })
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
    logger.info('Optimize job completed', { jobId, preset: job.preset, from: result.input.size, to: result.output.size, passthrough: result.output.passthrough })
  } catch (error) {
    // Downloads already retry inside the job, so any failure here is final
    const message = error instanceof Error ? error.message : String(error)
    logger.error('Optimize job failed', { jobId, error: message })
    await rm(directory, { recursive: true, force: true })
    await finish({ status: 'failed', error: message })
  } finally {
    control.pause()
    running.delete(jobId)
  }
}
