FROM node:24.21.0-bookworm-slim
WORKDIR /app
RUN apt-get update -o Acquire::Retries=3 \
    && apt-get install -y --no-install-recommends ffmpeg fonts-noto-cjk openssl \
    && rm -rf /var/lib/apt/lists/*
ENV FFMPEG_BIN=/usr/bin/ffmpeg
RUN npm install -g pnpm@10.32.1
# Keep dependency downloads independent of application and manual changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
COPY packages/config/package.json packages/config/
COPY packages/database/package.json packages/database/
COPY packages/contracts/package.json packages/contracts/
RUN npm_config_fetch_retries=4 npm_config_fetch_retry_maxtimeout=20000 pnpm install --frozen-lockfile
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
RUN pnpm exec playwright install --with-deps chromium --only-shell
COPY . .
RUN pnpm db:generate \
    && pnpm exec vitest run tests/unit/assistant-agent-media.test.ts tests/unit/commerce-video-render.test.ts --maxWorkers=1 \
    && pnpm run build:server
# Arbitrary assistant pages require Chromium's real Linux sandbox. Keep the
# runtime unprivileged; a host that cannot create the sandbox reports unavailable.
RUN chown -R node:node /app \
    && chmod -R a+rX /ms-playwright
USER node
CMD ["sh", "-c", "pnpm db:migrate && pnpm start:api"]
