import { cron, logger, stateManager, type Handlers, type StepConfig } from 'motia'
import { readdir, rm, stat } from 'node:fs/promises'
import { isJobId, OPTIMIZE_DIRECTORY, OPTIMIZE_STATE, PROCESS_ID, ttlMs, type OptimizeJob } from 'src/utils/optimize-job'

export const config = {
  name: 'OptimizeSweep',
  description: 'Fails optimize jobs lost in a restart and deletes expired jobs with their files',
  flows: ['optimize-flow'],
  triggers: [cron('0 * * * * *')],
} as const satisfies StepConfig

const removeFiles = (jobId: string) => rm(`${OPTIMIZE_DIRECTORY}/${jobId}`, { recursive: true, force: true })

export const handler: Handlers<typeof config> = async () => {
  const jobs = await stateManager.list<OptimizeJob>(OPTIMIZE_STATE)

  for (const job of jobs) {
    if (!job?.jobId || !isJobId(job.jobId)) continue

    if (job.status === 'queued' || job.status === 'processing') {
      if (job.owner === PROCESS_ID) continue
      await removeFiles(job.jobId)
      const { progress: _progress, ...lost } = job
      await stateManager.set(OPTIMIZE_STATE, job.jobId, { ...lost, status: 'failed', error: 'the job was interrupted by a restart; submit it again', finishedAt: new Date().toISOString() })
      logger.warn('Optimize job lost in a restart', { jobId: job.jobId })
    } else if (Date.now() - Date.parse(job.finishedAt ?? job.createdAt) >= ttlMs()) {
      // Files first: if this stops halfway, the record is still there to retry from
      await removeFiles(job.jobId)
      await stateManager.delete(OPTIMIZE_STATE, job.jobId)
      logger.info('Optimize job expired', { jobId: job.jobId })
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
