// The optimize service wired to Motia's state and queue, shared by the optimize steps.
import { enqueue, stateManager } from 'motia'
import './motia-log'
import { OPTIMIZE_STATE, type OptimizeJob } from './optimize-job'
import createOptimizeService from './optimize-service'

export default createOptimizeService(
  {
    get: (jobId) => stateManager.get<OptimizeJob>(OPTIMIZE_STATE, jobId),
    set: (job) => stateManager.set(OPTIMIZE_STATE, job.jobId, job),
    delete: (jobId) => stateManager.delete(OPTIMIZE_STATE, jobId),
    list: () => stateManager.list<OptimizeJob>(OPTIMIZE_STATE),
  },
  (data) => enqueue({ topic: 'media.optimize', data })
)
