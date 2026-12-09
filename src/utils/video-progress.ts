/** One `key=value` line of ffmpeg's `-progress` output; `out_time_us` is how much of the video has been written. */
export function parseOutTimeSeconds(line: string): number | undefined {
  const match = /^out_time_(?:us|ms)=(\d+)$/.exec(line.trim())
  // ffmpeg reports both in microseconds (the `_ms` name is a long-standing misnomer)
  return match ? Number(match[1]) / 1_000_000 : undefined
}

export interface Progress {
  /** 0 to 100 */
  percent: number
  /** Seconds left at the speed so far; undefined until there is enough to judge */
  etaSec?: number
}

/** Percent done and time left from the seconds encoded, the video length and the seconds spent so far. */
export function progressOf(encodedSec: number, durationSec: number, elapsedSec: number): Progress {
  if (!(durationSec > 0)) return { percent: 0 }
  const fraction = Math.min(1, Math.max(0, encodedSec / durationSec))
  const percent = Math.round(fraction * 100)
  if (fraction < 0.03 || elapsedSec < 3 || fraction >= 1) return { percent }
  return { percent, etaSec: Math.max(0, Math.round((elapsedSec / fraction) * (1 - fraction))) }
}

/** The ffmpeg frame rate of a stream ("24000/1001", "30") as a number, capped so a bogus rate cannot blow up the encode. */
export function parseFrameRate(rate: string | undefined, fallback = 30): number {
  const [top, bottom = '1'] = (rate ?? '').split('/')
  const value = Number(top) / Number(bottom)
  return Number.isFinite(value) && value >= 1 && value <= 120 ? value : fallback
}
