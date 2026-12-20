# The service: the iii engine, its workers and the app in one image.
FROM oven/bun:1-debian@sha256:5093ee12bc622d7a9bff71ead39a6f248e68d4161646ed6a208daa9464464709 AS deps

WORKDIR /app

COPY package.json bun.lock ./

RUN bun install --frozen-lockfile --production

FROM debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c AS iii-installer

RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates jq && rm -rf /var/lib/apt/lists/*

# The installer verifies the checksum of the binary it downloads
RUN curl -fsSL https://iii.dev/registry/install/iii/0.27.1.sh -o /tmp/install-iii.sh \
  && III_NON_INTERACTIVE=1 sh /tmp/install-iii.sh --non-interactive

FROM oven/bun:1-slim@sha256:87bb0c95059d336a4f0eeb75385e4035a6027e7323ac0d91587c2fa83e44123d AS runner

ARG VERSION
ARG BUILD_TIME

# ffmpeg/ffprobe are required for metadata extraction and video transcoding.
# NVENC is loaded at runtime from the host driver (NVIDIA Container Toolkit);
# QSV uses the Intel media driver with /dev/dri passed in. With neither, ffmpeg
# falls back to software encoders (libx264, libx265, libsvtav1, libvpx-vp9).
RUN apt-get update \
  && apt-get install -y --no-install-recommends ffmpeg intel-media-va-driver libva-drm2 ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=iii-installer /root/.local/bin/iii /usr/local/bin/iii

# No usage telemetry, and no payloads in traces
ENV III_NON_INTERACTIVE=1
ENV III_TELEMETRY_ENABLED=false
ENV III_DISABLE_TRACE_PAYLOADS=1

COPY worker-compose.yaml worker-compose.lock ./
# Fetch the engine workers now, so starting the container needs no network
RUN iii compose build --frozen --file worker-compose.yaml

COPY --from=deps /app/node_modules ./node_modules
COPY package.json tsconfig.json ./
COPY iii ./iii
COPY iii/config ./config
COPY src ./src

ENV NODE_ENV=production
ENV III_MMEDIA_APP_VERSION=$VERSION
ENV III_MMEDIA_APP_BUILD_TIME=$BUILD_TIME
ENV NVIDIA_VISIBLE_DEVICES=all
ENV NVIDIA_DRIVER_CAPABILITIES=compute,video,utility

EXPOSE 3111

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:3111/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["sh", "iii/start.sh"]
