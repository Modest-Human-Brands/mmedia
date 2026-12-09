interface ImportMetaEnv {
  readonly NODE_ENV: 'development' | 'production'
  readonly HOSTNAME: string

  // LiveKit (shared, unprefixed)
  readonly LIVEKIT_URL: string
  readonly LIVEKIT_API_KEY: string
  readonly LIVEKIT_API_SECRET: string

  readonly III_MMEDIA_HW_ACCEL?: string
  /** Hours a finished zip is kept before it is deleted (default 8) */
  readonly III_MMEDIA_ZIP_RETENTION_HOURS?: string
  /** Origin browsers use to PUT uploads when it differs from III_MMEDIA_DRIVE_S3_ENDPOINT */
  readonly III_MMEDIA_DRIVE_S3_PUBLIC_ENDPOINT?: string
  /** Seconds between scans of upload/ for objects no storage event announced (default 60, 0 = off) */
  readonly III_MMEDIA_UPLOAD_POLL_SECONDS?: string
  readonly III_MMEDIA_TEST_FAIL_HW?: string
  /** Comma-separated hosts that /optimize may fetch even though they are private */
  readonly III_MMEDIA_OPTIMIZE_ALLOW_HOSTS?: string
  /** SSIM the /optimize `lossless` preset must reach (default 0.98) */
  readonly III_MMEDIA_OPTIMIZE_MIN_SSIM?: string
  /** Minutes an /optimize encode may make no progress (default 10) */
  readonly III_MMEDIA_OPTIMIZE_STALL_MINUTES?: string
  /** Hours an /optimize job may work in total (default 6) */
  readonly III_MMEDIA_OPTIMIZE_MAX_HOURS?: string
  /** Hours a finished /optimize job and its files are kept (default 24) */
  readonly III_MMEDIA_OPTIMIZE_TTL_HOURS?: string

  readonly III_MMEDIA_APP_VERSION: string
  readonly III_MMEDIA_APP_BUILD_TIME: string

  // Service auth and endpoints
  readonly III_MMEDIA_API_KEY: string
  readonly III_MMEDIA_DRIVE_API_KEY: string
  readonly III_MMEDIA_SITE_URL: string
  readonly III_MMEDIA_DRIVE_URL: string
  readonly III_MMEDIA_CDN_HOST: string

  // S3 drive (origin media)
  readonly III_MMEDIA_DRIVE_S3_ENDPOINT: string
  readonly III_MMEDIA_DRIVE_S3_BUCKET: string
  readonly III_MMEDIA_DRIVE_S3_REGION: string
  readonly III_MMEDIA_DRIVE_S3_ACCESS_KEY_ID: string
  readonly III_MMEDIA_DRIVE_S3_SECRET_ACCESS_KEY: string

  // S3 CDN (transformed media and live streams)
  readonly III_MMEDIA_CDN_S3_ENDPOINT: string
  readonly III_MMEDIA_CDN_S3_BUCKET: string
  readonly III_MMEDIA_CDN_S3_REGION: string
  readonly III_MMEDIA_CDN_S3_ACCESS_KEY_ID: string
  readonly III_MMEDIA_CDN_S3_SECRET_ACCESS_KEY: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
