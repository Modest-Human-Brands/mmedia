// Logging. iii keeps a worker's output in a file; iii/start.sh repeats it on the container output.
export interface Log {
  info(message: string, data?: Record<string, unknown>): void
  warn(message: string, data?: Record<string, unknown>): void
  error(message: string, data?: Record<string, unknown>): void
}

const line = (level: keyof Log) => (message: string, data?: Record<string, unknown>) => console[level](`[${level}] ${message}${data ? ` ${JSON.stringify(data)}` : ''}`)

export const log: Log = { info: line('info'), warn: line('warn'), error: line('error') }
