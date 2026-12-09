import { describe, expect, it } from 'bun:test'
import { parseFrameRate, parseOutTimeSeconds, progressOf } from '../video-progress'

describe('video progress', () => {
  it('reads the encoded time from an ffmpeg progress line', () => {
    expect(parseOutTimeSeconds('out_time_us=12500000')).toBe(12.5)
    expect(parseOutTimeSeconds('out_time_ms=2000000')).toBe(2)
    expect(parseOutTimeSeconds('frame=300')).toBeUndefined()
    expect(parseOutTimeSeconds('out_time_us=N/A')).toBeUndefined()
  })

  it('gives percent and an estimate once there is enough to judge', () => {
    expect(progressOf(0, 60, 0)).toEqual({ percent: 0 })
    expect(progressOf(1, 100, 2)).toEqual({ percent: 1 })
    expect(progressOf(30, 60, 30)).toEqual({ percent: 50, etaSec: 30 })
    expect(progressOf(60, 60, 55)).toEqual({ percent: 100 })
    expect(progressOf(10, 0, 5)).toEqual({ percent: 0 })
  })

  it('reads frame rates and ignores nonsense', () => {
    expect(parseFrameRate('24/1')).toBe(24)
    expect(parseFrameRate('30000/1001')).toBeCloseTo(29.97, 2)
    expect(parseFrameRate('0/0')).toBe(30)
    expect(parseFrameRate(undefined, 25)).toBe(25)
    expect(parseFrameRate('1000/1')).toBe(30)
  })
})
