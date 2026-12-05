import { cron, type Handlers, type StepConfig } from 'motia'
import optimizeService from 'src/utils/motia-optimize'

export const config = {
  name: 'OptimizeSweep',
  description: 'Fails optimize jobs lost in a restart and deletes expired jobs with their files',
  flows: ['optimize-flow'],
  triggers: [cron('0 * * * * *')],
} as const satisfies StepConfig

export const handler: Handlers<typeof config> = async () => {
  await optimizeService.sweep()
}
