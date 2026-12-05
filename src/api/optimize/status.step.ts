import { http, type Handlers, type StepConfig } from 'motia'
import { z } from 'zod'
import optimizeService from 'src/utils/motia-optimize'
import { OPTIMIZE_PRESETS, OPTIMIZE_STAGES } from 'src/utils/optimize-job'
import requireApiKey from 'src/utils/require-api-key'

export const config = {
  name: 'OptimizeStatus',
  description: 'State of one optimize job',
  flows: ['optimize-flow'],
  triggers: [
    http('GET', '/optimize/:jobId', {
      middleware: [requireApiKey],
      responseSchema: {
        200: z.object({
          jobId: z.string(),
          status: z.enum(['queued', 'processing', 'completed', 'failed']),
          preset: z.enum(OPTIMIZE_PRESETS),
          createdAt: z.string(),
          progress: z.object({ stage: z.enum(OPTIMIZE_STAGES), percent: z.number().optional() }).optional(),
          finishedAt: z.string().optional(),
          expiresAt: z.string().optional(),
          input: z
            .object({
              type: z.enum(['image', 'video', 'audio']),
              size: z.number(),
              format: z.string(),
              width: z.number().optional(),
              height: z.number().optional(),
              duration: z.number().optional(),
              frameRate: z.number().optional(),
              channels: z.number().optional(),
              sampleRate: z.number().optional(),
            })
            .optional(),
          output: z
            .object({
              size: z.number(),
              format: z.string(),
              contentType: z.string(),
              passthrough: z.boolean(),
              reason: z.string().optional(),
              notes: z.array(z.string()).optional(),
              encoder: z.string().optional(),
              quality: z.number().optional(),
              ssim: z.number().optional(),
            })
            .optional(),
          downloadUrl: z.string().optional(),
          error: z.string().optional(),
        }),
        401: z.object({ error: z.string() }),
        404: z.object({ error: z.string() }),
      },
    }),
  ],
} as const satisfies StepConfig

export const handler: Handlers<typeof config> = async ({ request }) => optimizeService.status(request.pathParams.jobId ?? '')
