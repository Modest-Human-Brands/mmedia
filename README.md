<h1 align="center">mmedia</h1>

<p align="center">
  <strong>Event-driven media processing microservice & live streaming engine built on the iii engine, Bun, FFmpeg, and LiveKit.</strong>
</p>

<p align="center">
  <a href="https://shirsendu-bairagi.betteruptime.com">
    <img src="https://uptime.betterstack.com/status-badges/v3/monitor/10aqw.svg" alt="Uptime Status" />
  </a>
  <a href="https://github.com/Modest-Human-Brands/mmedia/releases">
    <img src="https://img.shields.io/github/v/release/Modest-Human-Brands/mmedia?color=blue&label=version" alt="Latest Version" />
  </a>
  <a href="https://github.com/Modest-Human-Brands/mmedia/actions/workflows/integrate.yml">
    <img src="https://github.com/Modest-Human-Brands/mmedia/actions/workflows/integrate.yml/badge.svg" alt="CI" />
  </a>
  <a href="https://github.com/Modest-Human-Brands/mmedia/pkgs/container/mmedia">
    <img src="https://img.shields.io/badge/docker-ghcr.io-blue?logo=docker" alt="Docker Container" />
  </a>
  <a href="https://bun.sh">
    <img src="https://img.shields.io/badge/runtime-Bun%20%5E1.2.9-fbf0df?logo=bun" alt="Bun Runtime" />
  </a>
  <a href="https://github.com/Modest-Human-Brands/mmedia/blob/main/LICENSE">
    <img src="https://img.shields.io/badge/license-MIT-green.svg" alt="License: MIT" />
  </a>
</p>

---

## Overview

**mmedia** is a containerized, event-driven media processing and streaming microservice. It provides automated cloud storage ingestion (any S3-compatible storage), on-demand image optimization and video thumbnailing via IPX and Sharp, hardware-accelerated multi-codec DASH transcoding via FFmpeg, and scalable WebRTC-to-HLS live broadcasting powered by LiveKit SFU.

Built on the **iii** engine (HTTP, queue, state and cron workers; its config seeds live in `iii/config`), mmedia pairs persistent state storage and background worker queues with built-in health diagnostics. Queues are kept in memory and trace storage is off, so source URLs, which may carry signed tokens, never reach the disk.

### Features

- 🚀 **Hardware-Accelerated Transcoding**: Multi-codec DASH segmentation (AV1, HEVC, VP9, H.264) with runtime auto-detection for NVIDIA NVENC and Intel QSV hardware encoders, plus robust software fallbacks (`libsvtav1`, `libx265`, `libx264`).
- 📡 **WebRTC & LiveKit Live Ingestion**: Single-call orchestration for WHIP WebRTC ingress, real-time multi-bitrate HLS egress (1080p, 720p, 480p), automated master playlist (`master.m3u8`) assembly, and raw MP4 cloud archival.
- 🖼️ **On-the-Fly Image Optimization**: Fast image transformations (resizing, format conversion to WebP/AVIF, quality tuning) powered by IPX, with automatic frame extraction for video assets.
- ⚡ **Event-Driven Task Orchestration**: Reactive step execution with background queue processing (`media.process`, `media.transform`), concurrency controls, automatic retry policies, and state tracking.
- ☁️ **Cloud Native S3 Streaming**: Direct stream-based uploads and downloads via `aws4fetch` and `unstorage`, with an optional Cloudflare Worker webhook adapter.
- 🔍 **Deep Media Metadata & EXIF**: Automated technical format extraction (resolution, aspect ratio, codecs, bit depth, camera make/model, lens, GPS coordinates) via `exifr`, `image-meta`, and `ffprobe`.

---

## Architecture

```mermaid
flowchart TD
    Client(["Client / CDN / Broadcaster"])

    subgraph MMedia ["mmedia Microservice (iii Engine :3111)"]
        direction TB
        Health["GET /health"]
        Metadata["GET /media/:mediaId/metadata"]
        TransformAPI["POST /media/transform"]
        Webhook["POST /webhook/media/uploads"]
        StreamAPI["LiveKit Routes (/stream, /stream/start, /stream/stop)"]

        subgraph Queues ["Background Task Queues"]
            QProcess["Queue: media.process"]
            QTransform["Queue: media.transform"]
        end

        StateStore[("KvStore / State Store (media.result)")]
    end

    subgraph Transcoders ["Media Processing Engines"]
        IPX["IPX / Sharp (Images & Thumbnails)"]
        FFmpeg["FFmpeg (Hardware NVENC/QSV + DASH)"]
    end

    subgraph External ["Cloud Infrastructure"]
        LiveKitSFU["LiveKit SFU (WHIP / Egress Workers)"]
        Storage[("S3-compatible storage (Drive & CDN)")]
        DriveWebhook["Central Drive Status Webhook"]
    end

    Client -->|HTTP REST| Health
    Client -->|Metadata Query| Metadata
    Client -->|Transcode Request| TransformAPI
    Client -->|WHIP WebRTC Ingest| LiveKitSFU
    Client -->|HLS Stream Consumption| Storage

    Webhook -->|Queue Task| QProcess
    TransformAPI -->|Queue & Poll| QTransform
    TransformAPI <-->|State Polling (28s)| StateStore

    QProcess -->|Extract Metadata & Standardize| Storage
    QProcess -->|Progress Reports| DriveWebhook

    QTransform -->|Process Image| IPX
    QTransform -->|Process DASH Video| FFmpeg
    QTransform -->|Update Result| StateStore

    StreamAPI -->|Manage Rooms & Ingress/Egress| LiveKitSFU
    LiveKitSFU -->|Egress MP4 & HLS Chunks| Storage
```

---

## Quickstart

### Prerequisites

- [Bun](https://bun.sh) (`^1.2.9` or higher, repo pinned to `1.4.2`) or [Node.js](https://nodejs.org) (`^22.11.0 || ^24.14.0`)
- [FFmpeg](https://ffmpeg.org) and `ffprobe` installed and present in your system `PATH`
- [iii](https://iii.dev) CLI installed (`bun run dev` only; the Docker image has it)
- S3-compatible storage credentials (R2, AWS S3, MinIO...) (and LiveKit server credentials for streaming)

### Running with Docker

Pre-built Docker images are published to the GitHub Container Registry:

```bash
# Pull the latest image
docker pull ghcr.io/modest-human-brands/mmedia:latest

# Run container with environment configuration
docker run -d \
  --name mmedia \
  --env-file .env.prod \
  -p 3111:3111 \
  -p 3114:3114 \
  ghcr.io/modest-human-brands/mmedia:latest
```

### Hardware encoding (GPU)

Video transcoding uses hardware encoders when the host provides them and falls back to software (`libx264`, `libx265`, `libsvtav1`, `libvpx-vp9`) otherwise. Encoders are probed once per process, logged at startup (`encoders: mode=auto nvenc=[...] qsv=[...]`) and reported by `GET /health`. If a hardware run fails, the job is retried once with software encoders and those hardware encoders are skipped until restart.

| Variable                  | Default | Description                                                                                  |
| ------------------------- | ------- | -------------------------------------------------------------------------------------------- |
| `III_MMEDIA_HW_ACCEL`     | `auto`  | `auto`, `off`, `nvenc` or `qsv`. Restricts which hardware encoders are considered.           |
| `III_MMEDIA_TEST_FAIL_HW` | unset   | Set to `1` to simulate a hardware failure and exercise the software fallback (testing only). |

NVIDIA GPU (needs the NVIDIA Container Toolkit on the host):

```bash
docker compose -f docker-compose.yml -f docker-compose.gpu.yml up -d
```

Intel QSV: pass the render device (`--device /dev/dri`, or uncomment `devices` in `docker-compose.yml`). Without either, the container runs on CPU. Images are always transformed on the CPU (Sharp/IPX).

### Local Development Setup

1. **Clone and install dependencies:**

   ```bash
   git clone https://github.com/Modest-Human-Brands/mmedia.git
   cd mmedia
   bun install --frozen-lockfile
   ```

2. **Configure environment variables:**

   Copy `.env.prod` or create `.env`:

   ```bash
   cp .env.prod .env
   ```

3. **Start the development server:**

   ```bash
   bun run dev
   ```

   This starts the `iii` engine with its workers and the app (`worker-compose.yaml`) on port `3111`.

---

## REST API Reference

The REST API runs on port `3111` by default (configurable in `iii/config/default-http.yaml`).

**Authentication:** every endpoint except `GET /health` requires an `x-api-key` header matching `III_MMEDIA_API_KEY`. Missing or wrong keys return `401` and an unset `III_MMEDIA_API_KEY` returns `503`, both in the shared error shape of the services: `{"errors": [{"field": "x-api-key", "message": "…", "code": "unauthorized"}]}` (`code` is `not_configured` for 503).

| Method | Endpoint                   | Function           | Description                                                            |
| ------ | -------------------------- | ------------------ | ---------------------------------------------------------------------- |
| `GET`  | `/health`                  | `HealthCheck`      | Health and node verification                                           |
| `GET`  | `/media/:mediaId/metadata` | `MediaGet`         | Retrieve technical EXIF/ffprobe metadata for a processed asset         |
| `POST` | `/media/transform`         | `MediaTransformer` | On-demand image/video transformation with synchronous wait             |
| `POST` | `/webhook/media/uploads`   | `WebhookHandler`   | Bucket upload notification receiver (S3)                               |
| `POST` | `/zip`                     | `ZipCreate`        | Start a zip of processed files in the drive bucket                     |
| `GET`  | `/zip/:jobId`              | `ZipStatus`        | State of a zip job                                                     |
| `POST` | `/upload/presign`          | `UploadPresign`    | Signed PUT URLs for `upload/...` keys, so MDrive needs no write access |
| `GET`  | `/stream`                  | `StreamAllStatus`  | List all active LiveKit broadcast rooms and statuses                   |
| `GET`  | `/stream/:slug/:deviceId`  | `StreamStatus`     | Query status and playback URLs for a specific stream                   |
| `POST` | `/stream/start`            | `StreamStart`      | Provision WHIP ingress, multi-quality HLS egress, and raw MP4 egress   |
| `POST` | `/stream/stop`             | `StreamStop`       | Terminate a live broadcast session and clean up LiveKit room           |

---

### Core & Health Layer

#### `GET /health`

Returns service health, version, build time, and host node name.

**Request:**

```bash
curl -X GET http://localhost:3111/health
```

**Response (`200 OK`):**

```json
{
  "status": "OK",
  "version": "0.1.10",
  "buildTime": "2026-10-16T12:00:00.000Z",
  "node": "worker-node-01",
  "encoders": {
    "mode": "auto",
    "nvenc": ["h264", "hevc", "av1"],
    "qsv": [],
    "failed": []
  }
}
```

`encoders` lists the hardware encoders found at startup (cached once per process). `failed` lists encoders that errored during a job and were switched to software until the next restart.

---

### Media Metadata Layer

#### `GET /media/:mediaId/metadata`

Finds the processed file in the Drive bucket under the caller's organization (`processed/<orgId>/<projectId>/<mediaId>.<ext>`), downloads it temporarily, and extracts technical metadata using `exifr` (images) or `ffprobe` (audio and video). Large files make this call slow.

**Request:**

```bash
curl -X GET http://localhost:3111/media/photo-00001-0002-0003-000/metadata \
  -H "x-api-key: $III_MMEDIA_API_KEY" \
  -H "x-org-id: org-1"
```

**Headers:**

- `x-org-id` (`string`, required): Organization id (letters, digits, `_` or `-`). Only files under `processed/<orgId>/` are searched.

**Path Parameters:**

- `mediaId` (`string`, required): Processed filename without extension (e.g. `photo-00001-0002-0003-000`).

**Response (`200 OK`):**

```json
{
  "slug": "photo-00001-0002-0003-000",
  "type": "photo",
  "title": "photo-00001-0002-0003-000",
  "thumbnailUrl": "https://site.example.com/media/image/s_400x400/photo-00001-0002-0003-000",
  "metadata": {
    "size": 4829104,
    "bitDepth": "8 bit",
    "resolution": "3024p",
    "aspectRatio": "4:3",
    "camera": "Apple iPhone 15 Pro",
    "lens": "iPhone 15 Pro back camera",
    "location": {
      "lat": 37.7749,
      "lng": -122.4194
    }
  }
}
```

`resolution` is the short side (a 4032x3024 or 3024x4032 photo is `3024p`). `fps` is included for video.

The `metadata` object that `media.process` reports to MDrive (`data.metadata` in the 60% status callback) has the shape `{ kind, format: { width, height, size, duration?, aspectRatio, resolution, ... }, exif?: { camera, lens, shutter, iso, colorProfile, location } }`. `shutter` is a label such as `"1/250"`; `iso` is a number. The flat `camera`, `lens` and `location` fields in `format` are kept for one release. `thumbnailUrl` is built from `III_MMEDIA_SITE_URL`.

**Error Responses:**

- `400 Bad Request`: `{"error": "x-org-id header required"}`
- `404 Not Found`: `{"error": "Media not found: <mediaId>"}`
- `500 Internal Server Error`: `{"error": "Internal Server Error while extracting metadata"}`

---

### Media Transformation Layer

#### `POST /media/transform`

Dispatches a synchronous-wait media transformation task. The handler stores a pending record in the state, enqueues a `media.transform` worker job, and polls for completion up to 28 seconds.

**Request:**

```bash
curl -X POST http://localhost:3111/media/transform \
  -H "x-api-key: $III_MMEDIA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "taskType": "transform:image",
    "payload": {
      "cacheKey": "cache/images/product-thumb.webp",
      "mediaOriginId": "uploads/org_1/prj_2/product.jpg",
      "modifiers": {
        "format": "webp",
        "width": "800",
        "quality": "80"
      }
    }
  }'
```

**Request Body Schema:**

| Field                   | Type                                       | Required | Description                                                                                   |
| ----------------------- | ------------------------------------------ | -------- | --------------------------------------------------------------------------------------------- |
| `taskType`              | `"transform:image"` \| `"transform:video"` | Yes      | Target transformation pipeline.                                                               |
| `payload.cacheKey`      | `string`                                   | Yes      | Storage cache path/key where processed artifact is written.                                   |
| `payload.mediaOriginId` | `string`                                   | Yes      | Source object key in cloud storage.                                                           |
| `payload.modifiers`     | `Record<string, string>`                   | Yes      | Key-value modifier map passed to IPX or FFmpeg (e.g. `format`, `width`, `height`, `quality`). |

**Response (`200 OK`):**

```json
{
  "streamPath": "./static/cache/images/product-thumb.webp",
  "contentType": "image/webp",
  "byteLength": 45120
}
```

For `transform:video`, DASH output is written to `./static/<cacheKey>/` and the response returns the manifest, e.g. `{"streamPath": "./static/<cacheKey>/<name>.mpd", "contentType": "application/dash+xml", "byteLength": <manifest size>}`.

**Error Responses:**

- `401 Unauthorized`: `{"errors": [{"field": "x-api-key", "message": "A valid x-api-key header is required.", "code": "unauthorized"}]}`
- `500 Internal Server Error`: `{"error": "Media transform failed"}` (returned only after the final retry fails)
- `504 Gateway Timeout`: `{"error": "Timed out waiting for media transform"}` (exceeded 30,000ms deadline)

---

### Upload Signing

#### `POST /upload/presign`

Signs PUT URLs for the drive bucket so MDrive can stay read-only on it. Body: `{ "files": [{ "key": "upload/<orgSlug>/<projectKey>/<name>.<ext>", "mimeType": "image/jpeg" }], "expiresIn": 3600 }` (1 to 100 files, 60 s to 24 h). Keys outside `upload/` are refused with `400`. The response is `{ expiresIn, uploads: [{ key, uploadUrl }] }`. URLs use `III_MMEDIA_DRIVE_S3_PUBLIC_ENDPOINT` when set, otherwise `III_MMEDIA_DRIVE_S3_ENDPOINT`.

### Zips

#### `POST /zip` and `GET /zip/:jobId`

MDrive asks for a zip of processed files; MMedia builds it, stores it under `zip/<orgSlug>/<projectKey>/<jobId>.zip` in the drive bucket and deletes it after `III_MMEDIA_ZIP_RETENTION_HOURS` (default 8). Body: `{ "jobId": "zip_ab12cd34ef56", "orgSlug", "projectKey", "files": [{ "name": "photo.jpg", "key": "processed/<orgSlug>/<projectKey>/photo.jpg" }] }` (1 to 100 files, 2 GB in total). `POST` answers `202` with the job; `GET` returns `{ jobId, state: preparing|ready|failed, fileCount, key, bytes, availableUntil, error }`. Sending the same `jobId` again returns the existing job.

### Storage Webhook Ingestion Layer

#### `POST /webhook/media/uploads`

Receives S3 bucket object-creation event notifications for keys shaped `upload/<orgSlug>/<projectKey>/<name>.<ext>`. MDrive owns `<name>` and MMedia never renames it. The handler notifies MDrive (`PUT /webhook/uploads/status` with `x-api-key: $III_MMEDIA_DRIVE_API_KEY`) that processing started and queues a `media.process` job, which copies the file to `processed/<orgSlug>/<projectKey>/<name>.<ext>`, reports 60% with extracted metadata and 100% when done, then deletes the upload copy.

Keys outside `upload/` (for example MMedia's own `processed/` writes) return `202` with `ignored: true` and are not queued. Limit the bucket event notification rule to the `upload/` prefix and object-create events. Every record of a batched payload is handled; keys are URL-decoded as S3 sends them (`+` is a space); `ObjectRemoved:*` records are ignored; a batch answers `202` when at least one record was usable and `400` when none was. Files no event announced are picked up by the upload poll (`III_MMEDIA_UPLOAD_POLL_SECONDS`), and an event for a file the poll already queued returns `202` with `deduplicated: true`.

**Request:**

```bash
curl -X POST http://localhost:3111/webhook/media/uploads \
  -H "x-api-key: $III_MMEDIA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "Records": [
      {
        "s3": {
          "bucket": { "name": "production-media-vault" },
          "object": {
            "key": "upload/org_1/prj_8f92a1b/photo-0003-0008-0001-001.jpg",
            "size": 5242880
          }
        }
      }
    ]
  }'
```

**Response (`202 Accepted`):**

```json
{
  "success": true,
  "message": "Dispatched optimization request"
}
```

Ignored key: `{"success": true, "ignored": true, "message": "Ignored: not an upload key"}`. Malformed key: `400 {"error": "Key must be upload/<orgSlug>/<projectKey>/<name>.<ext>"}`.

**Event sources:** the endpoint accepts any S3-style `Records` event (MinIO, AWS S3 notifications, or your own forwarder). The Cloudflare adapter below is optional.

**Cloudflare adapter (optional):**
`deploy/cloudflare/queue-consumer.js` is a Cloudflare Queue consumer that forwards R2 notifications to this endpoint:

```javascript
export default {
  async queue(batch, env) {
    for (const message of batch.messages) {
      await fetch(`${env.MMEDIA_URL}/webhook/media/uploads`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': env.API_KEY },
        body: JSON.stringify(message.body),
      })

      message.ack()
    }
  },
}
```

Set the worker secrets `MMEDIA_URL` (base URL of this service, no trailing slash) and `API_KEY` (same value as `III_MMEDIA_API_KEY`):

```bash
wrangler secret put MMEDIA_URL
wrangler secret put API_KEY
```

---

### Media Optimization Layer

Re-encodes any image, video or audio URL (it does not have to be in S3) into a single smaller file. Results stay on the service's local filesystem, not in S3. All three routes need `x-api-key`.

#### `POST /optimize`

```json
{ "url": "https://example.com/clip.mp4", "preset": "balanced" }
```

| Preset       | Result                                                                                                                     |
| ------------ | -------------------------------------------------------------------------------------------------------------------------- |
| `lossless`   | Visually lossless: images and video must reach SSIM 0.98 against the source. Lossless audio sources become bit-exact FLAC. |
| `balanced`   | A little detail lost for a larger saving.                                                                                  |
| `compressed` | Very small, visibly softer but acceptable.                                                                                 |

- Output: images become AVIF, videos a single AV1 MP4 (no adaptive streams), audio Opus or FLAC.
- Resolution, frame timing and channel count are kept. The one allowed change: Opus audio is 48 kHz.
- The output is never larger than the source. When it cannot be kept faithfully or would not shrink, the original is returned with `output.passthrough: true` and a `reason`.
- The URL must be `http` or `https` and resolve to a public address. There is no file size limit.

**Response `202`:** `{ "jobId": "...", "status": "queued", "statusUrl": "/optimize/..." }`. **`400`:** invalid body or URL.

#### `GET /optimize/:jobId`

`status` is `queued`, `processing`, `completed` or `failed`. While processing, `progress` is `{ "stage": "downloading" | "waiting" | "encoding" | "checking", "percent": 42 }`; the percentage belongs to the current stage only, restarts with each encoding attempt, and is absent when unknown (images, waiting for the video encoder). A completed job has `input`, `output` and `downloadUrl`; a failed one has `error`. Finished jobs carry `finishedAt` and `expiresAt`.

#### `GET /optimize/:jobId/download`

Streams the file. **`409`** while the job is not completed, **`404`** for an unknown or expired job.

#### Lifetime and limits

- A finished job and its files are deleted 24 hours after it finished; its routes then return `404`.
- A job fails when its encoder makes no progress for 10 minutes, or after 6 hours of work (time waiting for the video encoder does not count).
- The queue is not persisted: jobs that were queued or processing during a restart are marked `failed` within about a minute and must be submitted again.
- Job state and files live inside the container (`/app/data`, `/app/static`). Run a single instance; mount both paths as volumes to keep results when the container is recreated.

---

### Live Streaming Pipeline (LiveKit Core)

mmedia integrates directly with LiveKit SFU (`livekit-server-sdk`) to handle WebRTC ingest, multi-quality adaptive HLS egress, and raw archival.

#### `POST /stream/start`

Initiates an end-to-end streaming session for a given stream slug and device:

1. Creates a LiveKit WHIP Ingress (`IngressInput.WHIP_INPUT`).
2. Starts composite raw MP4 recording egress directly to S3 (`recordings/<slug>/<deviceId>/raw_<timestamp>.mp4`).
3. Starts 3 parallel room composite HLS egresses (480p, 720p, 1080p) sliced into 4-second segments.
4. Generates a multi-bitrate HLS master playlist (`master.m3u8`) and uploads it to S3 with `Cache-Control: no-cache`.

**Request:**

```bash
curl -X POST http://localhost:3111/stream/start \
  -H "x-api-key: $III_MMEDIA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "slug": "event-main",
    "deviceId": "cam-01"
  }'
```

**Response (`200 OK`):**

```json
{
  "slug": "event-main",
  "deviceId": "cam-01",
  "status": "starting",
  "streamUrl": "https://livekit.example.com/whip",
  "streamKey": "ing_live_key_sample123",
  "token": "",
  "media": "https://cdn.example.com/live/event-main/cam-01/hls/master.m3u8"
}
```

**HLS Quality Profiles Configured:**

| Quality   | Resolution | Framerate | Video Bitrate | Audio Bitrate | Output Path                                   |
| --------- | ---------- | --------- | ------------- | ------------- | --------------------------------------------- |
| **480p**  | 854x480    | 30 fps    | 1,500 kbps    | 128 kbps      | `live/<slug>/<deviceId>/hls/480p/index.m3u8`  |
| **720p**  | 1280x720   | 30 fps    | 3,000 kbps    | 128 kbps      | `live/<slug>/<deviceId>/hls/720p/index.m3u8`  |
| **1080p** | 1920x1080  | 30 fps    | 4,500 kbps    | 128 kbps      | `live/<slug>/<deviceId>/hls/1080p/index.m3u8` |

---

#### `GET /stream`

Lists all active broadcasting rooms from the LiveKit Room Service and computes current status.

**Request:**

```bash
curl -X GET http://localhost:3111/stream \
  -H "x-api-key: $III_MMEDIA_API_KEY"
```

**Response (`200 OK`):**

```json
[
  {
    "slug": "event-main",
    "deviceId": "cam-01",
    "status": "live",
    "streamUrl": "",
    "media": "https://cdn.example.com/live/event-main/cam-01/hls/master.m3u8"
  }
]
```

---

#### `GET /stream/:slug/:deviceId`

Fetches status and CDN playback URLs for a specific room (`<slug>_<deviceId>`).

**Request:**

```bash
curl -X GET http://localhost:3111/stream/event-main/cam-01 \
  -H "x-api-key: $III_MMEDIA_API_KEY"
```

**Response (`200 OK`):**

```json
{
  "slug": "event-main",
  "deviceId": "cam-01",
  "status": "live",
  "streamUrl": "",
  "media": "https://cdn.example.com/live/event-main/cam-01/hls/master.m3u8"
}
```

_Possible `status` values:_ `idle`, `starting`, `live`, `paused`, `stopping`, `stopped`, `error`, `processing`, `ready`.

---

#### `POST /stream/stop`

Forcibly closes the LiveKit room, disconnects all participants and egress pipelines, and emits a `stream.stopped` queue event.

**Request:**

```bash
curl -X POST http://localhost:3111/stream/stop \
  -H "x-api-key: $III_MMEDIA_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "slug": "event-main",
    "deviceId": "cam-01"
  }'
```

**Response (`200 OK`):**

```json
{
  "stopped": true,
  "slug": "event-main",
  "deviceId": "cam-01"
}
```

**Error Responses:**

- `400 Bad Request`: `{"error": "slug and deviceId required"}`
- `401 Unauthorized`: `{"errors": [{"field": "x-api-key", "message": "A valid x-api-key header is required.", "code": "unauthorized"}]}`
- `404 Not Found`: `{"error": "No active room found for event-main_cam-01"}`
- `502 Bad Gateway`: `{"error": "Stream service unavailable"}` (LiveKit unreachable or failed)

---

## Background Queues & Workflows

iii runs asynchronous jobs on dedicated in-memory queues, defined in `src/iii/app.ts`:

| Queue             | Concurrency | Retries | Function           | Description                                                                                                                                                                              |
| ----------------- | ----------- | ------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `media-process`   | `1`         | `3`     | `media::process`   | Downloads uploaded file from storage, extracts metadata, standardizes asset filename, uploads to `processed/` path, cleans up temporary source, and sends progress webhooks (60%, 100%). |
| `media-transform` | `2`         | `3`     | `media::transform` | Executes IPX image resizing/conversion or FFmpeg DASH transcoding, saves output to disk cache, and updates the state (`media.result`).                                                   |
| `media-optimize`  | `2`         | `3`     | `optimize::run`    | Downloads a URL and re-encodes it to local disk; one video encode at a time. `optimize::sweep` (cron, every minute) removes expired jobs and fails those lost in a restart.              |

---

## Configuration Reference

The service is configured via environment variables (loaded through `.env` in development or Docker environment injection in production). Storage is any S3-compatible service (Cloudflare R2, AWS S3, MinIO, ...). Every name starts with `III_MMEDIA_` (it was `MOTIA_MMEDIA_` before the move to iii: rename the variables in `.env`, `.env.prod` and wherever the deployment sets them). Use `region` `us-east-1` for servers that reject `auto`.

| Variable                                | Type     | Default         | Description                                                                                                                          |
| --------------------------------------- | -------- | --------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `NODE_ENV`                              | `string` | `"development"` | Application environment (`development` \| `production`).                                                                             |
| `HOSTNAME`                              | `string` | System hostname | Host node identifier reported by `/health`.                                                                                          |
| `III_MMEDIA_APP_VERSION`                | `string` | None            | App version injected into `/health` response.                                                                                        |
| `III_MMEDIA_APP_BUILD_TIME`             | `string` | None            | Build timestamp injected into `/health` response.                                                                                    |
| `III_MMEDIA_API_KEY`                    | `string` | Required        | Shared secret expected in the `x-api-key` request header (all routes except `/health`).                                              |
| `III_MMEDIA_DRIVE_API_KEY`              | `string` | Required        | Key MMedia sends as `x-api-key` on status callbacks to MDrive (same value as MDrive's `NITRO_MDRIVE_PRIVATE_SERVER_VALIDATION_KEY`). |
| `III_MMEDIA_DRIVE_URL`                  | `string` | Required        | Base URL of the MDrive service (notified at `/webhook/uploads/status`).                                                              |
| `III_MMEDIA_SITE_URL`                   | `string` | Required        | Public site URL used to build `thumbnailUrl` in the metadata response.                                                               |
| `III_MMEDIA_CDN_HOST`                   | `string` | Required        | Public CDN domain (e.g. `https://cdn.example.com`) for master HLS URLs.                                                              |
| `III_MMEDIA_DRIVE_S3_ENDPOINT`          | `string` | Required        | S3 API endpoint for the drive storage bucket.                                                                                        |
| `III_MMEDIA_DRIVE_S3_BUCKET`            | `string` | Required        | Bucket name containing uploads (`upload/`) and processed assets (`processed/`).                                                      |
| `III_MMEDIA_DRIVE_S3_ACCESS_KEY_ID`     | `string` | Required        | S3 access key ID for drive bucket operations.                                                                                        |
| `III_MMEDIA_DRIVE_S3_SECRET_ACCESS_KEY` | `string` | Required        | S3 secret access key for drive bucket operations.                                                                                    |
| `III_MMEDIA_DRIVE_S3_PUBLIC_ENDPOINT`   | `string` | `""`            | Origin browsers use for presigned uploads; empty uses the endpoint above.                                                            |
| `III_MMEDIA_DRIVE_S3_REGION`            | `string` | `"auto"`        | S3 region for drive bucket operations.                                                                                               |
| `III_MMEDIA_UPLOAD_POLL_SECONDS`        | `number` | `60`            | Seconds between scans of `upload/` that queue files no storage event announced. `0` turns it off.                                    |
| `III_MMEDIA_CDN_S3_ENDPOINT`            | `string` | Required        | S3 API endpoint for the public CDN cache bucket.                                                                                     |
| `III_MMEDIA_CDN_S3_BUCKET`              | `string` | Required        | Bucket name for CDN cache and live stream outputs.                                                                                   |
| `III_MMEDIA_CDN_S3_ACCESS_KEY_ID`       | `string` | Required        | S3 access key ID for CDN bucket operations.                                                                                          |
| `III_MMEDIA_CDN_S3_SECRET_ACCESS_KEY`   | `string` | Required        | S3 secret access key for CDN bucket operations.                                                                                      |
| `III_MMEDIA_CDN_S3_REGION`              | `string` | `"auto"`        | S3 region for CDN bucket operations.                                                                                                 |
| `LIVEKIT_URL`                           | `string` | Required        | LiveKit SFU server URL including scheme (e.g. `https://livekit.example.com`). Shared, unprefixed.                                    |
| `LIVEKIT_API_KEY`                       | `string` | Required        | LiveKit server API key. Shared, unprefixed.                                                                                          |
| `LIVEKIT_API_SECRET`                    | `string` | Required        | LiveKit server API secret. Shared, unprefixed.                                                                                       |
| `III_MMEDIA_HW_ACCEL`                   | `string` | `"auto"`        | Hardware encoder mode: `auto`, `off`, `nvenc` or `qsv`.                                                                              |
| `III_MMEDIA_TEST_FAIL_HW`               | `string` | None            | Set to `1` to simulate a hardware failure (testing only).                                                                            |
| `III_MMEDIA_OPTIMIZE_ALLOW_HOSTS`       | `string` | None            | Comma-separated hosts `/optimize` may fetch although they are private. Leave unset in production.                                    |
| `III_MMEDIA_OPTIMIZE_MIN_SSIM`          | `number` | `0.98`          | SSIM the `lossless` preset must reach.                                                                                               |
| `III_MMEDIA_OPTIMIZE_STALL_MINUTES`     | `number` | `10`            | Minutes an `/optimize` encode may make no progress.                                                                                  |
| `III_MMEDIA_OPTIMIZE_MAX_HOURS`         | `number` | `6`             | Hours an `/optimize` job may work in total.                                                                                          |
| `III_MMEDIA_OPTIMIZE_TTL_HOURS`         | `number` | `24`            | Hours a finished `/optimize` job and its files are kept.                                                                             |

---

## Development

<details>
<summary><strong>View Developer Commands & Scripts</strong></summary>

All scripts are executed using `bun`:

```bash
# Start the engine and the app locally (needs the iii CLI and a .env)
bun run dev

# Check types
bun run typecheck

# Start the engine and the app without .env
bun run start

# Run ESLint with auto-fix across codebase
bun run lint

# Format codebase using Prettier
bun run format

# Run Gitleaks secret detection
bun run detect

# Build Docker image locally
bun run docker:build

# Run local Docker container using .env.prod
bun run docker:start
```

### End-to-end test (fully local)

`bun run test:e2e` starts a local S3 server (RustFS), an MDrive stub and the real mmedia image from `test/e2e/docker-compose.yml`, then uploads synthetic files and checks the whole upload, metadata and transform path (auth, callbacks, `processed/` copy, idempotency, cleanup). No cloud service is contacted. Needs Docker. Set `E2E_KEEP=1` to leave the stack running afterwards, `E2E_OPS=1` to also check `/optimize` restart recovery, time limits and expiry (about 4 more minutes).

### Git Commit Conventions

This project enforces [Conventional Commits](https://www.conventionalcommits.org) using `@commitlint/cli` and `husky`:

- `feat:` New features
- `fix:` Bug fixes
- `refactor:` Code improvements without behavioral changes
- `chore:` Dependency and config updates
- `ci(release):` Version bumps and releases

</details>

---

## License

Published under the [MIT](https://github.com/Modest-Human-Brands/mmedia/blob/main/LICENSE) license.

<br>

<p align="center">
  <a href="https://github.com/Modest-Human-Brands/mmedia/graphs/contributors">
    <img src="https://contrib.rocks/image?repo=Modest-Human-Brands/mmedia" alt="Contributors" />
  </a>
</p>
