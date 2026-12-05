import sharp from 'sharp'

const WINDOW = 8
const C1 = (0.01 * 255) ** 2
const C2 = (0.03 * 255) ** 2

const pixels = (path: string | Buffer) => sharp(path).autoOrient().toColourspace('srgb').raw({ depth: 'uchar' }).toBuffer({ resolveWithObject: true })

/** Mean structural similarity (8x8 windows) of the worst channel; 1 means identical. */
export default async function imageSsim(a: string | Buffer, b: string | Buffer) {
  const [x, y] = await Promise.all([pixels(a), pixels(b)])
  const { width, height, channels } = x.info
  if (y.info.width !== width || y.info.height !== height || y.info.channels !== channels) return 0

  let worst = 1
  for (let channel = 0; channel < channels; channel++) {
    let sum = 0
    let windows = 0
    for (let top = 0; top < height; top += WINDOW) {
      for (let left = 0; left < width; left += WINDOW) {
        let meanA = 0
        let meanB = 0
        let squareA = 0
        let squareB = 0
        let product = 0
        let count = 0
        for (let row = top; row < Math.min(top + WINDOW, height); row++) {
          for (let column = left; column < Math.min(left + WINDOW, width); column++) {
            const offset = (row * width + column) * channels + channel
            const p = x.data[offset]!
            const q = y.data[offset]!
            meanA += p
            meanB += q
            squareA += p * p
            squareB += q * q
            product += p * q
            count++
          }
        }
        meanA /= count
        meanB /= count
        const varianceA = squareA / count - meanA ** 2
        const varianceB = squareB / count - meanB ** 2
        const covariance = product / count - meanA * meanB
        sum += ((2 * meanA * meanB + C1) * (2 * covariance + C2)) / ((meanA ** 2 + meanB ** 2 + C1) * (varianceA + varianceB + C2))
        windows++
      }
    }
    worst = Math.min(worst, sum / windows)
  }
  return worst
}
