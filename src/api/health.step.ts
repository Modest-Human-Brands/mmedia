import { http, type Handlers, type StepConfig } from 'motia'
import { z } from 'zod'
import healthReport from 'src/utils/health'
import 'src/utils/motia-log'

export const config = {
  name: 'HealthCheck',
  description: 'Return Health Status',
  flows: ['health-check-flow'],
  triggers: [
    http('GET', '/health', {
      responseSchema: {
        200: z.object({
          status: z.string(),
          version: z.string().optional(),
          buildTime: z.string().optional(),
          node: z.string(),
          encoders: z
            .object({
              mode: z.string(),
              nvenc: z.array(z.string()),
              qsv: z.array(z.string()),
              failed: z.array(z.string()),
            })
            .optional(),
        }),
      },
    }),
  ],
  enqueues: [],
} as const satisfies StepConfig

export const handler: Handlers<typeof config> = async (_) => ({ status: 200, body: await healthReport() })
