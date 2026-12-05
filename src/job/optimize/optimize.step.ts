import { queue, type Handlers, type StepConfig } from 'motia'
import { z } from 'zod'
import optimizeService from 'src/utils/motia-optimize'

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

export const handler: Handlers<typeof config> = async (input) => {
  await optimizeService.run(input as { jobId: string; url: string })
}
