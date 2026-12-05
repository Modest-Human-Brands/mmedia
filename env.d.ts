interface ImportMetaEnv {
  readonly NODE_ENV: 'development' | 'production'
  readonly HOSTNAME: string

  // LiveKit (shared, unprefixed)
  readonly LIVEKIT_URL: string
  readonly LIVEKIT_API_KEY: string
  readonly LIVEKIT_API_SECRET: string

  readonly MOTIA_MMEDIA_HW_ACCEL?: string
  readonly MOTIA_MMEDIA_TEST_FAIL_HW?: string
  /** Comma-separated hosts that /optimize may fetch even though they are private */
  readonly MOTIA_MMEDIA_OPTIMIZE_ALLOW_HOSTS?: string
  /** SSIM the /optimize `lossless` preset must reach (default 0.98) */
  readonly MOTIA_MMEDIA_OPTIMIZE_MIN_SSIM?: string
  /** Minutes an /optimize encode may make no progress (default 10) */
  readonly MOTIA_MMEDIA_OPTIMIZE_STALL_MINUTES?: string
  /** Hours an /optimize job may work in total (default 6) */
  readonly MOTIA_MMEDIA_OPTIMIZE_MAX_HOURS?: string
  /** Hours a finished /optimize job and its files are kept (default 24) */
  readonly MOTIA_MMEDIA_OPTIMIZE_TTL_HOURS?: string

  readonly MOTIA_MMEDIA_APP_VERSION: string
  readonly MOTIA_MMEDIA_APP_BUILD_TIME: string

  // Service auth and endpoints
  readonly MOTIA_MMEDIA_API_KEY: string
  readonly MOTIA_MMEDIA_DRIVE_API_KEY: string
  readonly MOTIA_MMEDIA_SITE_URL: string
  readonly MOTIA_MMEDIA_DRIVE_URL: string
  readonly MOTIA_MMEDIA_CDN_HOST: string

  // S3 drive (origin media)
  readonly MOTIA_MMEDIA_DRIVE_S3_ENDPOINT: string
  readonly MOTIA_MMEDIA_DRIVE_S3_BUCKET: string
  readonly MOTIA_MMEDIA_DRIVE_S3_REGION: string
  readonly MOTIA_MMEDIA_DRIVE_S3_ACCESS_KEY_ID: string
  readonly MOTIA_MMEDIA_DRIVE_S3_SECRET_ACCESS_KEY: string

  // S3 CDN (transformed media and live streams)
  readonly MOTIA_MMEDIA_CDN_S3_ENDPOINT: string
  readonly MOTIA_MMEDIA_CDN_S3_BUCKET: string
  readonly MOTIA_MMEDIA_CDN_S3_REGION: string
  readonly MOTIA_MMEDIA_CDN_S3_ACCESS_KEY_ID: string
  readonly MOTIA_MMEDIA_CDN_S3_SECRET_ACCESS_KEY: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
