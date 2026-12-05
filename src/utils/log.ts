// Logging for code shared by the Motia steps and the iii worker: each runtime may set its own target.
export interface Log {
  info(message: string, data?: Record<string, unknown>): void
  warn(message: string, data?: Record<string, unknown>): void
  error(message: string, data?: Record<string, unknown>): void
}

const line = (level: keyof Log) => (message: string, data?: Record<string, unknown>) => console[level](`[${level}] ${message}${data ? ` ${JSON.stringify(data)}` : ''}`)

let target: Log = { info: line('info'), warn: line('warn'), error: line('error') }

export const useLog = (log: Log) => {
  target = log
}

export const log: Log = {
  info: (message, data) => target.info(message, data),
  warn: (message, data) => target.warn(message, data),
  error: (message, data) => target.error(message, data),
}
