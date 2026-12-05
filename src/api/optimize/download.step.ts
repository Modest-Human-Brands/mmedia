import { http, type Handlers, type StepConfig } from 'motia'
import { createReadStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { z } from 'zod'
import optimizeService from 'src/utils/motia-optimize'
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
  const result = await optimizeService.file(request.pathParams.jobId ?? '')
  if (result.error) return result.error

  response.status(200)
  response.headers(result.headers)
  await pipeline(createReadStream(result.path), response.stream)
  response.close()
}
