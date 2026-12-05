import { http, type Handlers, type StepConfig } from 'motia'
import { z } from 'zod'
import optimizeService from 'src/utils/motia-optimize'
import { optimizeRequestSchema } from 'src/utils/optimize-job'
import requireApiKey from 'src/utils/require-api-key'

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

export const handler: Handlers<typeof config> = async ({ request }) => optimizeService.create(request.body)
