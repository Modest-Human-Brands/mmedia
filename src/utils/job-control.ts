// Time limits and progress of one running optimize job.
import { PermanentError } from './safe-download'
import type { OptimizeProgress } from './optimize-job'

/** The job hit a time limit: it fails, and no other encoder or quality step is tried. */
export class JobLimitError extends PermanentError {}

const positive = (value: string | undefined, fallback: number) => (Number(value) > 0 ? Number(value) : fallback)
// setTimeout cannot wait longer than this
const MAX_DELAY_MS = 2 ** 31 - 1

export const stallMinutes = () => positive(import.meta.env.MOTIA_MMEDIA_OPTIMIZE_STALL_MINUTES, 10)
export const maxHours = () => positive(import.meta.env.MOTIA_MMEDIA_OPTIMIZE_MAX_HOURS, 6)
export const stallMs = () => Math.min(stallMinutes() * 60_000, MAX_DELAY_MS)

export type JobControl = ReturnType<typeof createJobControl>

/** `signal` aborts once the job has been working longer than the total limit; time spent paused does not count. */
export default function createJobControl(report: (progress: OptimizeProgress) => void = () => {}) {
  const abort = new AbortController()
  const hours = maxHours()
  let remaining = Math.min(hours * 3_600_000, MAX_DELAY_MS)
  let startedAt: number | undefined
  let timer: ReturnType<typeof setTimeout> | undefined

  const resume = () => {
    if (startedAt !== undefined) return
    startedAt = Date.now()
    timer = setTimeout(() => abort.abort(new JobLimitError(`the job ran longer than the ${hours} hour limit`)), Math.max(remaining, 0))
  }
  const pause = () => {
    if (startedAt === undefined) return
    clearTimeout(timer)
    remaining -= Date.now() - startedAt
    startedAt = undefined
  }
  resume()

  return { signal: abort.signal, report, pause, resume, throwIfExpired: () => abort.signal.throwIfAborted() }
}
