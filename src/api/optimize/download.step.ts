import { stateManager, http, type Handlers, type StepConfig } from 'motia'
import { createReadStream } from 'node:fs'
import { stat } from 'node:fs/promises'
import { pipeline } from 'node:stream/promises'
import { z } from 'zod'
import { isJobId, OPTIMIZE_STATE, type OptimizeJob } from 'src/utils/optimize-job'
import requireApiKey from 'src/utils/require-api-key'

export const config = {
  name: 'OptimizeDownload',
  description: 'Streams the optimized file of a completed job',
  flows: ['optimize-flow'],
  triggers: [
    http('GET', '/optimize/:jobId/download', {
      middleware: [requireApiKey],
      responseSchema: {
        401: z.object({ error: z.string() }),
        404: z.object({ error: z.string() }),
        409: z.object({ error: z.string() }),
      },
    }),
  ],
} as const satisfies StepConfig

export const handler: Handlers<typeof config> = async ({ request, response }) => {
  const jobId = request.pathParams.jobId ?? ''
  const job = isJobId(jobId) ? await stateManager.get<OptimizeJob>(OPTIMIZE_STATE, jobId) : null
  if (!job) return { status: 404, body: { error: 'Unknown job' } }
  if (job.status !== 'completed' || !job.output) return { status: 409, body: { error: `Job is ${job.status}` } }

  const file = await stat(job.output.path).catch(() => null)
  if (!file) return { status: 404, body: { error: 'The file is no longer available' } }

  response.status(200)
  response.headers({
    'content-type': job.output.contentType,
    'content-length': String(file.size),
    'content-disposition': `attachment; filename="${job.name}.${job.output.extension}"`,
  })
  await pipeline(createReadStream(job.output.path), response.stream)
  response.close()
}
