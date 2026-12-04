// Minimal MDrive stand-in: records every status callback so tests can assert on it.
type Call = { receivedAt: string; headers: { 'x-api-key': string | null }; body: any }

const calls: Call[] = []
const expectedKey = process.env.EXPECTED_API_KEY
// Source files for /optimize tests
const files = new Map<string, Uint8Array>()

Bun.serve({
  port: 3004,
  // Large source files for the long /optimize probe (Bun's default is 128 MB)
  maxRequestBodySize: 4 * 1024 ** 3,
  idleTimeout: 255,
  async fetch(req) {
    const { pathname } = new URL(req.url)

    if (req.method === 'PUT' && pathname === '/webhook/uploads/status') {
      if (req.headers.get('x-api-key') !== expectedKey) return Response.json({ error: 'Unauthorized' }, { status: 401 })
      calls.push({ receivedAt: new Date().toISOString(), headers: { 'x-api-key': req.headers.get('x-api-key') }, body: await req.json() })
      return Response.json({ ok: true })
    }
    if (req.method === 'GET' && pathname === '/calls') return Response.json(calls)
    if (req.method === 'DELETE' && pathname === '/calls') {
      calls.length = 0
      return Response.json({ ok: true })
    }
    if (pathname.startsWith('/files/')) {
      if (req.method === 'PUT') {
        files.set(pathname, new Uint8Array(await req.arrayBuffer()))
        return Response.json({ ok: true })
      }
      const file = files.get(pathname)
      if (file) return new Response(file)
    }
    if (pathname === '/redirect') return new Response(null, { status: 302, headers: { location: new URL(req.url).searchParams.get('to') ?? '/' } })
    return new Response('Not found', { status: 404 })
  },
})
console.log('drive stub listening on 3004')
