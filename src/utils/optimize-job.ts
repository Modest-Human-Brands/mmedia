import { randomUUID } from 'node:crypto'
import { z } from 'zod'

export const OPTIMIZE_PRESETS = ['compressed', 'balanced', 'lossless'] as const
export type OptimizePreset = (typeof OPTIMIZE_PRESETS)[number]

export const OPTIMIZE_STATE = 'optimize.jobs'
export const OPTIMIZE_DIRECTORY = './static/optimize'

/** Identifies this server process: the queue does not survive it, so neither do its unfinished jobs. */
export const PROCESS_ID = randomUUID()

export const OPTIMIZE_STAGES = ['downloading', 'waiting', 'encoding', 'checking'] as const
export type OptimizeStage = (typeof OPTIMIZE_STAGES)[number]

export interface OptimizeProgress {
  stage: OptimizeStage
  /** Of the current stage only: it restarts with each stage and each encoding attempt */
  percent?: number
}

/** How long a finished job and its files are kept. */
export const ttlMs = () => (Number(import.meta.env.MOTIA_MMEDIA_OPTIMIZE_TTL_HOURS) > 0 ? Number(import.meta.env.MOTIA_MMEDIA_OPTIMIZE_TTL_HOURS) : 24) * 3_600_000

export const optimizeRequestSchema = z.object({ url: z.string().min(1), preset: z.enum(OPTIMIZE_PRESETS) })

export interface OptimizeInput {
  type: 'image' | 'video' | 'audio'
  size: number
  format: string
  width?: number
  height?: number
  duration?: number
  frameRate?: number
  channels?: number
  sampleRate?: number
}

export interface OptimizeOutput {
  path: string
  size: number
  format: string
  contentType: string
  extension: string
  passthrough: boolean
  reason?: string
  encoder?: string
  /** Encoder constant-quality value used */
  quality?: number
  /** Measured similarity to the source, for the gated `lossless` preset */
  ssim?: number
  /** Anything from the source that the output does not carry */
  notes?: string[]
}

export interface OptimizeJob {
  jobId: string
  status: 'queued' | 'processing' | 'completed' | 'failed'
  preset: OptimizePreset
  name: string
  createdAt: string
  /** Process that accepted the job */
  owner?: string
  progress?: OptimizeProgress
  finishedAt?: string
  input?: OptimizeInput
  output?: OptimizeOutput
  error?: string
}

export const isJobId = (value: string) => z.uuid().safeParse(value).success

/** Download file name taken from the source URL, limited to safe characters. */
export function nameFromUrl(url: URL) {
  const last = url.pathname.replace(/\/+$/, '').split('/').pop() ?? ''
  const base = last
    .replace(/\.[^.]*$/, '')
    .replaceAll(/[^\w-]+/g, '-')
    .replaceAll(/^-+|-+$/g, '')
    .slice(0, 80)
  return base || 'optimized'
}
