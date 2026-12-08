import { ofetch } from 'ofetch'

/**
 * The service's one outbound HTTP client (ofetch): JSON bodies and answers are handled for you,
 * `query` builds the query string and a non-2xx answer throws FetchError. ofetch's default retry
 * is kept (one retry, GET/HEAD only); there is no default timeout, so pass `timeout` per call.
 *
 * Not used, on purpose: S3/R2 calls (signed by aws4fetch) and `safe-download.ts`, which pins the
 * checked IP address, follows redirects by hand and streams to disk with Bun-only TLS options.
 */
const http = ofetch.create({})

export default http
