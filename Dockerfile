# The service: the iii engine, its workers and the app in one image.
FROM oven/bun:1-debian@sha256:3dddea58e1f8f2240eca906b023fedb944f9a8352515a35309fd0c879fe00aaa AS deps

WORKDIR /app

COPY package.json bun.lock ./

RUN bun install --frozen-lockfile --production

FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e AS iii-installer

RUN apt-get update && apt-get install -y --no-install-recommends curl ca-certificates jq && rm -rf /var/lib/apt/lists/*

# The installer verifies the checksum of the binary it downloads
RUN curl -fsSL https://iii.dev/registry/install/iii/0.27.1.sh -o /tmp/install-iii.sh \
  && III_NON_INTERACTIVE=1 sh /tmp/install-iii.sh --non-interactive

FROM oven/bun:1-slim@sha256:b780593f3e10918cbdaec3d5a08d52224b9198069a65eb47812085c2ec007643 AS runner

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
