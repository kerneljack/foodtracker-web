# FoodTracker web: multi-stage build.
#
#   build   - installs ALL dependencies, runs the type check and the test suite, builds the client.
#             Install scripts are blocked by pnpm-workspace.yaml (strictDepBuilds), and nothing here
#             ever runs on the server's host: it all happens inside this throwaway stage.
#   deps    - installs ONLY the production dependencies (5 packages) and proves the SQLite driver
#             loads on this CPU architecture.
#   runtime - the slim Node image with the built output and the production dependencies, running as
#             a non-root user. No pnpm, no compiler, no dev dependencies, no tests.
#
# Build (deploy.sh does this):   IMAGE_TAG=$(git rev-parse --short=12 HEAD) docker compose build
#
# The base images are pinned by DIGEST (the multi-architecture index digests that Docker Hub listed for these tags on 2026-12-02 (Node 24.22.3 on Debian 13 "trixie"; moved from bookworm on 2026-11-10; a Trivy scan of the 24.22.1 images found four fixed HIGH Debian findings, apt, libapt-pkg7.0, libzstd1 and zlib1g), read
# from https://hub.docker.com/v2/repositories/library/node/tags/<tag>), so a changed or re-pushed tag cannot change what is built. The
# price: Debian security fixes now arrive only when the digest is bumped. To bump after a Node/Debian release, on the server:
#   docker pull node:<new tag> && docker image inspect --format '{{index .RepoDigests 0}}' node:<new tag>
# then change the two lines below and docker-compose.yml (tests/deploy checks that they agree), and scan the built image with Trivy.
ARG BUILD_IMAGE=node:24.22.3-trixie@sha256:770709aad57b8fdddbad76e76ce88139b9f8411eff7339bb0d923558498550b4
ARG RUNTIME_IMAGE=node:24.22.3-trixie-slim@sha256:4d00acb4bcc42c454c4eb801526f7ad7f772ea3bd4fd168c5cc2e384abcbb9d4

# ---------------------------------------------------------------------------------------------
FROM ${BUILD_IMAGE} AS build
# The full (non-slim) image on purpose: the test suite uses the openssl command line tool.
# pnpm 12.9.1 = packageManager in package.json. Installed from deploy/pnpm-bootstrap/package-lock.json with `npm ci`, which refuses any
# package whose hash differs from the lock (tests/deploy/supply-chain.test.ts keeps those hashes equal to pnpm-lock.yaml's). A plain
# `npm install -g pnpm@x` would trust whatever the registry answers. --ignore-scripts: no install script runs.
COPY deploy/pnpm-bootstrap /opt/pnpm-bootstrap
RUN cd /opt/pnpm-bootstrap && npm ci --ignore-scripts --no-audit --no-fund
ENV PATH=/opt/pnpm-bootstrap/node_modules/.bin:$PATH
WORKDIR /app

# Dependencies first, so this layer is reused until package.json, the lockfile or pnpm's settings change.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .nvmrc ./
RUN pnpm install --frozen-lockfile

COPY tsconfig*.json vite.config.ts vite-ocr-plugin.ts vitest.config.ts playwright.config.ts THIRD-PARTY-NOTICES.md ./
COPY drizzle ./drizzle
# The label-scan OCR models (vendored, hash-pinned; vite-ocr-plugin.ts copies them into the build and tests/deploy/ocr-models.test.ts checks them).
COPY ocr-models ./ocr-models
COPY src ./src
COPY tests ./tests
# The deployment files are part of what the tests check (tests/deploy).
COPY Dockerfile docker-compose.yml .env.example deploy.sh DEPLOYMENT-CHECKLIST.md ./
COPY scripts ./scripts
COPY deploy ./deploy
# A failing check stops the build, so a broken commit cannot become an image.
# --network=none: everything installed so far (dev tools with native binaries, e.g. esbuild, rolldown, lightningcss, typescript) can run
# here, and what `vite build` writes is served to users; with no network a compromised tool cannot fetch more code or send anything out.
# The tests only talk to loopback (checked 2026-10-25 by refusing every non-loopback connection during `pnpm test`).
RUN --network=none pnpm typecheck && pnpm test && pnpm exec vite build

# ---------------------------------------------------------------------------------------------
FROM ${BUILD_IMAGE} AS deps
COPY deploy/pnpm-bootstrap /opt/pnpm-bootstrap
RUN cd /opt/pnpm-bootstrap && npm ci --ignore-scripts --no-audit --no-fund
ENV PATH=/opt/pnpm-bootstrap/node_modules/.bin:$PATH
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .nvmrc ./
RUN pnpm install --frozen-lockfile --prod
# Fail the build here, not at 3 a.m., if the SQLite driver has no binary for this CPU (e.g. arm64).
RUN node -e "const D=require('better-sqlite3'); const db=new D(':memory:'); console.log('better-sqlite3 ok, SQLite', db.prepare('select sqlite_version() v').get().v)"

# ---------------------------------------------------------------------------------------------
FROM ${RUNTIME_IMAGE} AS runtime
ENV NODE_ENV=production
# A fixed, unprivileged user. /data is the one place the app may write; it is created here so a new
# named volume starts out owned by this user, and 0700 because it holds every user's diary.
RUN groupadd --system --gid 10001 foodtracker \
 && useradd --system --uid 10001 --gid 10001 --no-create-home --shell /usr/sbin/nologin foodtracker \
 && mkdir /data && chown 10001:10001 /data && chmod 700 /data
# The running app needs Node and nothing else. The base image also ships npm, corepack and Yarn, with dozens of packages of
# their own that image scanners report; none is ever run here, so they are deleted (less code in the image, no package
# manager for an intruder to use). Do not remove /usr/local/bin/docker-entrypoint.sh: the base image's entrypoint.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack /opt/yarn-v* \
 && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn /usr/local/bin/yarnpkg
# Debian SECURITY fixes that are newer than the pinned base image, found by Trivy:
#   2026-12-02  libzstd1 CVE-2026-124851 (HIGH, information disclosure), fixed in 1.5.7+dfsg-1+deb13u1 (DSA-6657-1); the base image had 1.5.7+dfsg-1.
#   2026-12-05  libssl3t64 and openssl-provider-legacy CVE-2026-107494 and CVE-2026-124709 (HIGH, denial of service in QUIC), fixed in
#               3.5.10-1~deb13u1; the base image had 3.5.9-1~deb13u1. (Node uses its own bundled OpenSSL; these system copies are updated anyway.)
#   2026-12-09  libc6 and libc-bin CVE-2026-136270 (HIGH, OUTPUT_CHARSET not sanitised), fixed in 2.41-12+deb13u6; the base image had 2.41-12+deb13u5.
# Exactly these versions, nothing else is upgraded, so the build stays repeatable; the packages come from Debian's signed security archive. If the build fails here because that version is no longer
# offered, the base image has probably caught up or Debian published a newer fix: bump the base image digest (see the top of this file),
# read the next Trivy report, and delete or update this block. tests/deploy/deploy-files.test.ts requires every apt install to name a version.
RUN apt-get update \
 && apt-get install -y --no-install-recommends libzstd1=1.5.7+dfsg-1+deb13u1 libssl3t64=3.5.10-1~deb13u1 openssl-provider-legacy=3.5.10-1~deb13u1 \
      libc6=2.41-12+deb13u6 libc-bin=2.41-12+deb13u6 \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY drizzle ./drizzle
COPY src/domain ./src/domain
COPY src/server ./src/server
COPY --from=build /app/dist/client ./dist/client
USER 10001:10001
EXPOSE 8443
# The certificate and key, the public origin and the gateway address come from the environment and
# mounts (docker-compose.yml); the server refuses to start without them.
CMD ["node", "src/server/main.ts"]
