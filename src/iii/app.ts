// Entry of the app: registers every route, queue and job with the iii engine.
import { http } from '@iii-dev/helpers/http'
import { CallAction, registerWorker } from 'iii-sdk'
import { randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import checkApiKey from '../utils/api-key'
import healthReport from '../utils/health'
import { logEncoders } from '../utils/hw-encoders'
import type { KeyValueStore } from '../utils/key-value-store'
import { log } from '../utils/log'
import mediaMetadata from '../utils/media-metadata'
import { OPTIMIZE_STATE, type OptimizeJob } from '../utils/optimize-job'
import createOptimizeService from '../utils/optimize-service'
import { presign, presignRequestSchema } from '../utils/presign-service'
import createStreamService, { streamRequestSchema } from '../utils/stream-service'
import createTransformService, { TRANSFORM_MAX_RETRIES, transformRequestSchema, type TransformRequest } from '../utils/transform-service'
import createZipService, { ZIP_SCOPE, zipRequestSchema, type ZipJob, type ZipRequest } from '../utils/zip-service'
import createUploadService, { uploadEventSchema, type UploadJob } from '../utils/upload-service'

const QUEUES = { optimize: 'media-optimize', transform: 'media-transform', process: 'media-process', zip: 'media-zip' }
const RUN = 'optimize::run'

const worker = registerWorker(undefined, { workerName: 'mmedia' })
const call = <T = unknown>(function_id: string, payload: unknown) => worker.call<unknown, T>({ function_id, payload })
const enqueue = (function_id: string, queue: string, payload: unknown) => worker.call({ function_id, payload, action: CallAction.Enqueue({ queue }) })

const optimize = createOptimizeService(
  {
    get: (jobId) => call<OptimizeJob | null>('state::get', { scope: OPTIMIZE_STATE, key: jobId }),
    set: (job) => call('state::set', { scope: OPTIMIZE_STATE, key: job.jobId, value: job }),
    delete: (jobId) => call('state::delete', { scope: OPTIMIZE_STATE, key: jobId }),
    list: async () => (await call<OptimizeJob[] | null>('state::list', { scope: OPTIMIZE_STATE })) ?? [],
  },
  (message) => enqueue(RUN, QUEUES.optimize, message)
)

const state: KeyValueStore = {
  get: (scope, key) => call('state::get', { scope, key }),
  set: (scope, key, value) => call('state::set', { scope, key, value }),
  delete: (scope, key) => call('state::delete', { scope, key }),
}
const transform = createTransformService(state, (message) => enqueue('media::transform', QUEUES.transform, message))
const uploads = createUploadService((job) => enqueue('media::process', QUEUES.process, job))
const zips = createZipService(
  state,
  (message) => enqueue('zip::run', QUEUES.zip, message),
  async () => (await call<ZipJob[] | null>('state::list', { scope: ZIP_SCOPE })) ?? []
)
// Nothing follows from a stopped stream yet
const streams = createStreamService()

interface Request {
  path_params: Record<string, string>
  query_params?: Record<string, string>
  body: unknown
  headers: Record<string, string | string[]>
}

const invalid = (error: string) => ({ status: 400, body: { error } })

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

worker.registerFunction('auth::require-api-key', async (input: { request?: { headers?: Record<string, string | string[]> }; headers?: Record<string, string | string[]> }) => {
  const failure = checkApiKey(input.request?.headers ?? input.headers ?? {})
  return failure ? { action: 'respond', response: failure } : { action: 'continue' }
})

// Queues must exist before the routes that fill them. They live in memory (see iii/config): source URLs never reach
// the disk and a restart drops waiting jobs. Optimize jobs are then marked failed by the sweep.
worker.registerFunction(RUN, (message: { jobId: string; url: string }) => optimize.run(message))
worker.registerFunction('media::transform', ({ traceId, ...request }: TransformRequest & { traceId: string }) => transform.run(request, traceId))
worker.registerFunction('media::process', (job: UploadJob) => uploads.run(job))
worker.registerFunction('zip::run', (job: ZipRequest) => zips.run(job))
await Promise.all([
  call('queue::define', {
    queue: QUEUES.optimize,
    // Video encodes are serialised by the encode lock; the second slot lets images pass a long video.
    // The job enforces its own time limits, so the queue's limit only has to be far beyond them.
    config: { concurrency: 2, max_retries: 3, backoff_ms: 1000, timeout_ms: 7 * 24 * 3_600_000, redeliver_on_engine_restart: false },
  }),
  call('queue::define', { queue: QUEUES.transform, config: { concurrency: 2, max_retries: TRANSFORM_MAX_RETRIES, backoff_ms: 1000, timeout_ms: 3_600_000, redeliver_on_engine_restart: false } }),
  // A build never throws (it saves its failure on the job), so there is nothing to retry
  call('queue::define', { queue: QUEUES.zip, config: { concurrency: 2, max_retries: 0, backoff_ms: 1000, timeout_ms: 3_600_000, redeliver_on_engine_restart: false } }),
  call('queue::define', { queue: QUEUES.process, config: { concurrency: 1, max_retries: 3, backoff_ms: 1000, timeout_ms: 3_600_000, redeliver_on_engine_restart: false } }),
])

route('GET', '/health', 'health::check', async () => ({ status: 200, body: await healthReport() }), { open: true })
route('POST', '/optimize', 'optimize::create', ({ body }) => optimize.create(body))
route('GET', '/media/:mediaId/metadata', 'media::metadata', ({ path_params, headers }) => mediaMetadata(path_params.mediaId ?? '', headers))
route('POST', '/media/transform', 'media::request-transform', async ({ body }) => {
  const parsed = transformRequestSchema.safeParse(body)
  return parsed.success ? transform.request(parsed.data, randomUUID()) : invalid('Invalid transform request')
})
route('GET', '/media/transform/:jobId', 'media::transform-status', ({ path_params, query_params }) => transform.status(path_params.jobId ?? '', query_params?.ack === '1'))
route('POST', '/webhook/media/uploads', 'media::receive-upload', async ({ body }) =>
  uploadEventSchema.safeParse(body).success ? uploads.receive(body) : invalid('Invalid or missing S3-style Records payload')
)

route('POST', '/upload/presign', 'upload::presign', async ({ body }) => {
  const parsed = presignRequestSchema.safeParse(body)
  return parsed.success ? presign(parsed.data) : invalid(parsed.error.issues[0]?.message ?? 'Invalid presign request')
})

route('POST', '/zip', 'zip::create', async ({ body }) => {
  const parsed = zipRequestSchema.safeParse(body)
  return parsed.success ? zips.create(parsed.data) : invalid(parsed.error.issues[0]?.message ?? 'Invalid zip request')
})
route('GET', '/zip/:jobId', 'zip::status', ({ path_params }) => zips.status(path_params.jobId ?? ''))

route('GET', '/stream', 'stream::list', () => streams.list())
route('POST', '/stream/start', 'stream::start', async ({ body }) => {
  const parsed = streamRequestSchema.safeParse(body)
  return parsed.success ? streams.start(parsed.data) : invalid('slug and deviceId required')
})
route('POST', '/stream/stop', 'stream::stop', async ({ body }) => {
  const parsed = streamRequestSchema.safeParse(body)
  return parsed.success ? streams.stop(parsed.data) : invalid('slug and deviceId required')
})
route('GET', '/stream/:slug/:deviceId', 'stream::status', ({ path_params }) => streams.status(path_params.slug ?? '', path_params.deviceId ?? ''))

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

worker.registerFunction('zip::sweep', () => zips.sweep())
worker.observe({ function_id: 'cron::on-tick', args: { expression: '0 */10 * * * *' } }, 'zip::sweep')

worker.registerFunction('optimize::sweep', () => optimize.sweep())
worker.observe({ function_id: 'cron::on-tick', args: { expression: '0 * * * * *' } }, 'optimize::sweep')

// Safety net for lost or missing storage events: list upload/ every III_MMEDIA_UPLOAD_POLL_SECONDS (0 turns it off)
const pollSeconds = Number(process.env.III_MMEDIA_UPLOAD_POLL_SECONDS ?? 60)
if (Number.isFinite(pollSeconds) && pollSeconds > 0) {
  worker.registerFunction('upload::poll', () => uploads.poll())
  const expression = pollSeconds < 60 ? `*/${Math.floor(pollSeconds)} * * * * *` : `0 */${Math.round(pollSeconds / 60)} * * * *`
  worker.observe({ function_id: 'cron::on-tick', args: { expression } }, 'upload::poll')
}

// One line at startup: which hardware encoders this node can use
void logEncoders()
log.info('mmedia iii worker registered')
