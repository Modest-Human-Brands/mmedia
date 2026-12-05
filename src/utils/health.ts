import { describeEncoders } from './hw-encoders'

export default async function healthReport() {
  return {
    status: 'OK',
    version: import.meta.env.MOTIA_MMEDIA_APP_VERSION,
    buildTime: import.meta.env.MOTIA_MMEDIA_APP_BUILD_TIME,
    // com.docker.compose.service || com.docker.swarm.task.name
    node: import.meta.env.HOSTNAME || 'unknown-node',
    encoders: await describeEncoders().catch(() => undefined),
  }
}
