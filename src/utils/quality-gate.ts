import type { OptimizePreset } from './optimize-job'

const DEFAULT_MIN_SSIM = 0.98

/** SSIM a `lossless` (visually lossless) result must reach; other presets are not gated. */
export function minimumSsim(preset: OptimizePreset) {
  if (preset !== 'lossless') return
  const configured = Number(import.meta.env.MOTIA_MMEDIA_OPTIMIZE_MIN_SSIM)
  return configured > 0 && configured <= 1 ? configured : DEFAULT_MIN_SSIM
}

export const roundSsim = (value: number) => Math.floor(value * 10_000) / 10_000

export const NOT_VISUALLY_LOSSLESS = 'no visually lossless re-encode was smaller than the source'
