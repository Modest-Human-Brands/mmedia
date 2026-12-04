import { logger, queue, stateManager, type Handlers, type StepConfig } from 'motia'
import { rm } from 'node:fs/promises'
import { z } from 'zod'
import ensureDir from 'src/utils/ensure-dir'
import optimizeImage from 'src/utils/optimize-image'
import { OPTIMIZE_STATE, type OptimizeJob } from 'src/utils/optimize-job'
import download from 'src/utils/safe-download'

export const config = {
  name: 'OptimizeWorker',
  description: 'Downloads a source URL and re-encodes it; results stay on the local filesystem',
  flows: ['optimize-flow'],
  triggers: [
    queue('media.optimize', {
      config: { maxRetries: 3, concurrency: 1 },
      input: z.object({ jobId: z.string(), url: z.string() }),
    }),
  ],
} as const satisfies StepConfig

export const handler: Handlers<typeof config> = async (input) => {
  const { jobId, url } = input as { jobId: string; url: string }
  const job = await stateManager.get<OptimizeJob>(OPTIMIZE_STATE, jobId)
  if (!job || job.status === 'completed') return

  const directory = `./static/optimize/${jobId}`
  await stateManager.set(OPTIMIZE_STATE, jobId, { ...job, status: 'processing' })

  try {
    await ensureDir(directory)
    const sourcePath = `${directory}/source`
    await download(url, sourcePath)

    const result = await optimizeImage(sourcePath, directory, job.preset)
    await stateManager.set(OPTIMIZE_STATE, jobId, { ...job, status: 'completed', ...result })
    logger.info('Optimize job completed', { jobId, preset: job.preset, from: result.input.size, to: result.output.size, passthrough: result.output.passthrough })
  } catch (error) {
    // Downloads already retry inside the job, so any failure here is final
    const message = error instanceof Error ? error.message : String(error)
    logger.error('Optimize job failed', { jobId, error: message })
    await rm(directory, { recursive: true, force: true })
    await stateManager.set(OPTIMIZE_STATE, jobId, { ...job, status: 'failed', error: message })
  }
}
