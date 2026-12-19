# Playwright against Vercel staging from a clean container (docs/12 section 6, docs/13 section 4), next to the Lighthouse
# job: an unreliable local network shows up as page.goto timeouts on random pages.
# Build from the repo root with RAILWAY_DOCKERFILE_PATH=ops/e2e-ci/Dockerfile. Env: STAGING_URL, and optionally
# LIVE_URL plus EXPECT_CHAIN for the live suite. Prints one summary per suite, then idles.
FROM mcr.microsoft.com/playwright:v1.65.1-noble
RUN npm i -g pnpm@12.10.1
WORKDIR /repo
COPY . .
RUN pnpm install --frozen-lockfile --filter "@atreid/web..." && pnpm --filter @atreid/shared build
WORKDIR /repo/apps/web
CMD ["bash", "-c", "npx playwright test --reporter=line --workers=4 > /tmp/dummy.txt 2>&1; echo \"E2E DUMMY exit $?\"; grep -E '^ +[0-9]+ (passed|failed|flaky|skipped)|^ +[0-9]+\\) ' /tmp/dummy.txt; if [ -n \"$LIVE_URL\" ]; then STAGING_URL=$LIVE_URL EXPECT_MODE=live npx playwright test e2e/live.spec.ts --reporter=line > /tmp/live.txt 2>&1; echo \"E2E LIVE exit $?\"; grep -E '^ +[0-9]+ (passed|failed|flaky|skipped)|^ +[0-9]+\\) ' /tmp/live.txt; fi; echo E2E DONE; sleep infinity"]
