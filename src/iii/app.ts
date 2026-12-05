// Entry of the iii worker. Motia still serves production; routes move here one cycle at a time.
import { http } from '@iii-dev/helpers/http'
import { CallAction, registerWorker } from 'iii-sdk'
import { createReadStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import hasValidApiKey from '../utils/api-key'
import healthReport from '../utils/health'
import { log } from '../utils/log'
import { OPTIMIZE_STATE, type OptimizeJob } from '../utils/optimize-job'
import createOptimizeService from '../utils/optimize-service'

const QUEUE = 'media-optimize'
const RUN = 'optimize::run'

const worker = registerWorker(undefined, { workerName: 'mmedia' })
const call = <T = unknown>(function_id: string, payload: unknown) => worker.call<unknown, T>({ function_id, payload })

const optimize = createOptimizeService(
  {
    get: (jobId) => call<OptimizeJob | null>('state::get', { scope: OPTIMIZE_STATE, key: jobId }),
    set: (job) => call('state::set', { scope: OPTIMIZE_STATE, key: job.jobId, value: job }),
    delete: (jobId) => call('state::delete', { scope: OPTIMIZE_STATE, key: jobId }),
    list: async () => (await call<OptimizeJob[] | null>('state::list', { scope: OPTIMIZE_STATE })) ?? [],
  },
  (message) => worker.call({ function_id: RUN, payload: message, action: CallAction.Enqueue({ queue: QUEUE }) })
)

interface Request {
  path_params: Record<string, string>
  body: unknown
}

const failure = (id: string, error: unknown) => {
  log.error('Request failed', { handler: id, error: error instanceof Error ? error.message : String(error) })
  return { status_code: 500, body: { error: 'Internal error' } }
}

function route(method: string, path: string, id: string, handler: (request: Request) => Promise<{ status: number; body: unknown }>, { open = false } = {}) {
  worker.registerFunction(id, async (request: Request) => {
    try {
      const { status, body } = await handler(request)
      return { status_code: status, body }
    } catch (error) {
      return failure(id, error)
    }
  })
  observe(method, path, id, open)
}

function observe(method: string, path: string, id: string, open = false) {
  worker.observe({ function_id: 'http::on-request', args: { method, path, middleware_function_ids: open ? [] : ['auth::require-api-key'] } }, id)
}

worker.registerFunction('auth::require-api-key', async (input: { request?: { headers?: Record<string, string | string[]> }; headers?: Record<string, string | string[]> }) =>
  hasValidApiKey(input.request?.headers ?? input.headers ?? {}) ? { action: 'continue' } : { action: 'respond', response: { status_code: 401, body: { error: 'Unauthorized' } } }
)

// Jobs. The queue must exist before the route that fills it. It lives in memory (see iii/config): the source URL
// never reaches the disk and a restart drops waiting jobs, which the sweep then marks failed.
worker.registerFunction(RUN, (message: { jobId: string; url: string }) => optimize.run(message))
await call('queue::define', {
  queue: QUEUE,
  // Video encodes are serialised by the encode lock; the second slot lets images pass a long video.
  // The job enforces its own time limits, so the queue's limit only has to be far beyond them.
  config: { concurrency: 2, max_retries: 3, backoff_ms: 1000, timeout_ms: 7 * 24 * 3_600_000, redeliver_on_engine_restart: false },
})

route('GET', '/health', 'health::check', async () => ({ status: 200, body: await healthReport() }), { open: true })
route('POST', '/optimize', 'optimize::create', ({ body }) => optimize.create(body))
route('GET', '/optimize/:jobId', 'optimize::status', ({ path_params }) => optimize.status(path_params.jobId ?? ''))

worker.registerFunction(
  'optimize::download',
  http(async (request, response) => {
    try {
      const result = await optimize.file((request.path_params as Record<string, string>).jobId ?? '')
      if (result.error) return { status_code: result.error.status, body: result.error.body }

      await response.status(200)
      await response.headers(result.headers)
      await pipeline(createReadStream(result.path), response.stream)
    } catch (error) {
      return failure('optimize::download', error)
    }
  })
)
observe('GET', '/optimize/:jobId/download', 'optimize::download')

worker.registerFunction('optimize::sweep', () => optimize.sweep())
worker.observe({ function_id: 'cron::on-tick', args: { expression: '0 * * * * *' } }, 'optimize::sweep')

log.info('mmedia iii worker registered')
