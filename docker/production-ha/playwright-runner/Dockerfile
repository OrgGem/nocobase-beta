# syntax=docker/dockerfile:1
ARG PLAYWRIGHT_VERSION=1.50.0
FROM mcr.microsoft.com/playwright:v${PLAYWRIGHT_VERSION}-noble

ARG IMAGE_VERSION=0.1.0
ARG GIT_COMMIT_SHA=unknown
ARG GIT_BRANCH=main
ARG BUILD_TIMESTAMP=unknown

LABEL org.opencontainers.image.title="nocobase-playwright-runner" \
      org.opencontainers.image.description="Baked-in Playwright E2E & API runner for NocoBase plugin-test-manager and plugin-workflow-ci" \
      org.opencontainers.image.version="${IMAGE_VERSION}" \
      org.opencontainers.image.revision="${GIT_COMMIT_SHA}"

ENV NODE_ENV=production \
    CI=true \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 \
    RUNNER_HOME=/opt/playwright-runner

WORKDIR /opt/playwright-runner

# 1. Install dependencies using pre-baked Playwright browsers from base image
COPY package.json package-lock.json* ./
RUN if [ -f package-lock.json ]; then \
      npm ci --include=dev --no-audit --no-fund; \
    else \
      npm install --include=dev --no-audit --no-fund; \
    fi

# 2. Copy runner engine and pre-baked Playwright test suites
COPY tsconfig.json tsconfig.build.json playwright.config.ts ./
COPY src ./src
COPY tests ./tests
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

# 3. Compile TypeScript, verify types across runner + baked tests, wire CLI shims, and stamp build provenance
RUN npm run typecheck \
 && npm run build \
 && sed -i 's/\r$//' /usr/local/bin/docker-entrypoint.sh \
 && chmod 0755 /usr/local/bin/docker-entrypoint.sh /opt/playwright-runner/dist/cli/run.js /opt/playwright-runner/dist/cli/self-check.js \
 && ln -sf /opt/playwright-runner/dist/cli/run.js /usr/local/bin/nb-playwright-runner \
 && ln -sf /opt/playwright-runner/dist/cli/self-check.js /usr/local/bin/nb-playwright-selfcheck \
 && node -e "require('node:fs').writeFileSync('/opt/playwright-runner/build-info.json', JSON.stringify({ name: 'nocobase-playwright-runner', version: process.env.IMAGE_VERSION || '${IMAGE_VERSION}', gitCommitSha: '${GIT_COMMIT_SHA}', gitBranch: '${GIT_BRANCH}', builtAt: '${BUILD_TIMESTAMP}' }, null, 2) + '\n')" \
 && mkdir -p /tmp/nb-playwright-runs \
 && chown -R pwuser:pwuser /opt/playwright-runner /tmp/nb-playwright-runs

# Run unprivileged; compatible with SecurityOpt: no-new-privileges:true and Binds: []
USER pwuser

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["nb-playwright-runner"]
