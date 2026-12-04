let queue: Promise<unknown> = Promise.resolve()

/** One video encode at a time per process: a single job already fills the CPU, RAM and NVENC sessions. */
export default function encodeLock<T>(job: () => Promise<T>): Promise<T> {
  const result = queue.then(job)
  queue = result.catch(() => {})
  return result
}
