import { execa } from 'execa'

import { JobLimitError, stallMinutes, stallMs, type JobControl } from './job-control'
import type { OptimizeStage } from './optimize-job'

/**
 * ffmpeg under the job's time limits: it is killed when its progress stops advancing for the stall limit
 * or when the job runs out of time. Reports how far through `duration` seconds it is.
 */
export default async function runFfmpeg(args: string[], control: JobControl, stage: OptimizeStage, duration?: number) {
  control.throwIfExpired()
  control.report({ stage, percent: duration ? 0 : undefined })

  const stalled = new AbortController()
  const watchdog = () => setTimeout(() => stalled.abort(new JobLimitError(`encoding made no progress for ${stallMinutes()} minutes`)), stallMs())
  let timer = watchdog()

  const subprocess = execa('ffmpeg', ['-nostats', '-progress', 'pipe:1', ...args], {
    cancelSignal: AbortSignal.any([control.signal, stalled.signal]),
    // A hung process may ignore a polite request to stop
    killSignal: 'SIGKILL',
    buffer: { stdout: false },
  })

  let pending = ''
  let position: Record<string, string> = {}
  let last = ''
  subprocess.stdout!.on('data', (chunk) => {
    const lines = (pending + chunk).split('\n')
    pending = lines.pop()!
    for (const line of lines) {
      const [key = '', value = ''] = line.trim().split('=')
      if (key !== 'progress') {
        position[key] = value
        continue
      }
      // ffmpeg keeps printing while stuck, so only a change in what it has produced counts
      const marker = `${position.frame} ${position.out_time_us} ${position.total_size}`
      if (marker !== last) {
        last = marker
        clearTimeout(timer)
        timer = watchdog()
        const seconds = Number(position.out_time_us) / 1_000_000
        if (duration && seconds >= 0) control.report({ stage, percent: Math.min(99, Math.floor((seconds / duration) * 100)) })
      }
      position = {}
    }
  })

  try {
    return await subprocess
  } catch (error) {
    control.throwIfExpired()
    stalled.signal.throwIfAborted()
    throw error
  } finally {
    clearTimeout(timer)
  }
}
