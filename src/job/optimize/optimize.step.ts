import { logger, queue, stateManager, type Handlers, type StepConfig } from 'motia'
import { rm } from 'node:fs/promises'
import { z } from 'zod'
import ensureDir from 'src/utils/ensure-dir'
import sharp from 'sharp'
import optimizeImage from 'src/utils/optimize-image'
import optimizeVideo from 'src/utils/optimize-video'
import { OPTIMIZE_STATE, type OptimizeJob } from 'src/utils/optimize-job'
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

export const handler: Handlers<typeof config> = async (input) => {
  const { jobId, url } = input as { jobId: string; url: string }
  const job = await stateManager.get<OptimizeJob>(OPTIMIZE_STATE, jobId)
  if (!job || job.status === 'completed' || running.has(jobId)) return
  running.add(jobId)

  const directory = `./static/optimize/${jobId}`
  await stateManager.set(OPTIMIZE_STATE, jobId, { ...job, status: 'processing' })

  try {
    await ensureDir(directory)
    const sourcePath = `${directory}/source`
    await download(url, sourcePath)

    const isImage = await sharp(sourcePath)
      .metadata()
      .then(
        () => true,
        () => false
      )
    const optimize = isImage ? optimizeImage : optimizeVideo
    const result = await optimize(sourcePath, directory, job.preset)
    await stateManager.set(OPTIMIZE_STATE, jobId, { ...job, status: 'completed', ...result })
    logger.info('Optimize job completed', { jobId, preset: job.preset, from: result.input.size, to: result.output.size, passthrough: result.output.passthrough })
  } catch (error) {
    // Downloads already retry inside the job, so any failure here is final
    const message = error instanceof Error ? error.message : String(error)
    logger.error('Optimize job failed', { jobId, error: message })
    await rm(directory, { recursive: true, force: true })
    await stateManager.set(OPTIMIZE_STATE, jobId, { ...job, status: 'failed', error: message })
  } finally {
    running.delete(jobId)
  }
}
