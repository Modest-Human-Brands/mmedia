import { AwsClient } from 'aws4fetch'

/** Client for the CDN / transform bucket, where generated media is published. */
const s3CdnClientSingleton = () =>
  new AwsClient({
    accessKeyId: process.env.III_MMEDIA_CDN_S3_ACCESS_KEY_ID!,
    secretAccessKey: process.env.III_MMEDIA_CDN_S3_SECRET_ACCESS_KEY!,
    service: 's3',
    region: process.env.III_MMEDIA_CDN_S3_REGION || 'auto',
  })

const globalStore = globalThis as unknown as { s3CdnGlobal?: ReturnType<typeof s3CdnClientSingleton> }

const s3Cdn = globalStore.s3CdnGlobal ?? s3CdnClientSingleton()

export default s3Cdn

if (process.env.NODE_ENV !== 'production') globalStore.s3CdnGlobal = s3Cdn
