FROM node:24-trixie-slim AS runtime
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 libssl3t64 \
    && rm -rf /var/lib/apt/lists/*

FROM runtime AS qwen
COPY scripts/install-qwen.mjs /tmp/install-qwen.mjs
# Install into a fresh directory. If a pinned asset is unavailable the main
# bot can still ship, with no partial model or executable in the image.
RUN mkdir /qwen && (node /tmp/install-qwen.mjs /qwen || \
    echo 'WARNING: Qwen unavailable. Building NextPin without local AI fallback.' >&2)

FROM node:24-bookworm-slim AS speech
COPY scripts/install-tinyasr.mjs /tmp/install-tinyasr.mjs
RUN node /tmp/install-tinyasr.mjs /tinyasr

FROM node:24-bookworm-slim AS build
WORKDIR /opt/nextpin
COPY package.json package-lock.json ./
RUN npm ci --include=dev --no-audit --no-fund
COPY index.html tsconfig.json vite.config.ts ./
COPY public ./public
COPY src ./src
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM runtime
# BotHost mounts the project over /app. Keep the built app outside that mount.
WORKDIR /opt/nextpin
ENV NODE_ENV=production \
    TINYASR_DIR=/opt/nextpin/tinyasr \
    QWEN_DIR=/opt/nextpin/qwen \
    HOST=0.0.0.0 \
    PORT=3000 \
    DATABASE_PATH=/app/data/nextpin.sqlite
RUN test "$(id -u node):$(id -g node)" = 1000:1000 && install -d -o node -g node -m 0700 /app/data
COPY --from=qwen /qwen ./qwen
COPY package.json tsconfig.json ./
COPY --from=build /opt/nextpin/node_modules ./node_modules
COPY --from=build /opt/nextpin/dist ./dist
COPY --from=speech /tinyasr ./tinyasr
COPY src/domain ./src/domain
# Shared modules used by the server live at the root of src.
COPY src/*.ts ./src/
COPY server ./server
# Load the production dependency graph before shipping, without polling Telegram
# or opening the persistent database.
RUN node --import tsx --input-type=module -e "import './server/http.ts'; import './server/config.ts'; import './server/telegram.ts'"
RUN node --input-type=module -e "process.stdout.write(Buffer.alloc(32000))" | node --import tsx server/tinyasr-worker.ts
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
# Only the volume initializer runs as root. It switches to node before loading NextPin.
CMD ["node", "server/container.ts"]
