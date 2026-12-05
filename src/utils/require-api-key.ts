import type { ApiMiddleware } from 'motia'
import hasValidApiKey from './api-key'
import './motia-log'

const requireApiKey: ApiMiddleware = async ({ request }, _ctx, next) => {
  if (!hasValidApiKey(request.headers)) return { status: 401, body: { error: 'Unauthorized' } }
  return next()
}

export default requireApiKey
