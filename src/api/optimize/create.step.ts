import { enqueue, stateManager, http, type Handlers, type StepConfig } from 'motia'
import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { nameFromUrl, PROCESS_ID, OPTIMIZE_PRESETS, OPTIMIZE_STATE, optimizeRequestSchema, type OptimizeJob } from 'src/utils/optimize-job'
import requireApiKey from 'src/utils/require-api-key'
import { checkUrl, PermanentError } from 'src/utils/safe-download'

export const config = {
  name: 'OptimizeCreate',
  description: 'Queues a re-encode of a media file fetched from any public URL',
  flows: ['optimize-flow'],
  triggers: [
    http('POST', '/optimize', {
      bodySchema: optimizeRequestSchema,
      middleware: [requireApiKey],
      responseSchema: {
        202: z.object({ jobId: z.string(), status: z.literal('queued'), statusUrl: z.string() }),
        400: z.object({ error: z.string() }),
        401: z.object({ error: z.string() }),
      },
    }),
  ],
  enqueues: ['media.optimize'],
} as const satisfies StepConfig

export const handler: Handlers<typeof config> = async ({ request }) => {
  const parsed = optimizeRequestSchema.safeParse(request.body)
  if (!parsed.success) return { status: 400, body: { error: `Body must be { url, preset } with preset one of ${OPTIMIZE_PRESETS.join(', ')}` } }
  const { url, preset } = parsed.data

  let source: URL
  try {
    source = (await checkUrl(url)).url
  } catch (error) {
    if (error instanceof PermanentError) return { status: 400, body: { error: error.message } }
    throw error
  }

  const jobId = randomUUID()
  const job: OptimizeJob = { jobId, status: 'queued', preset, name: nameFromUrl(source), createdAt: new Date().toISOString(), owner: PROCESS_ID }
  await stateManager.set(OPTIMIZE_STATE, jobId, job)
  // The URL travels only on the queue: it may carry a signed token
  await enqueue({ topic: 'media.optimize', data: { jobId, url } })

  return { status: 202, body: { jobId, status: 'queued' as const, statusUrl: `/optimize/${jobId}` } }
}
