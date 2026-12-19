# One image for every Node service on Railway. APP picks the workspace package: indexer, keeper, prover, lantern, agents.
FROM node:24-slim
RUN corepack enable
WORKDIR /repo
COPY . .
ARG APP
RUN test -n "$APP" && pnpm install --frozen-lockfile && pnpm --filter "@atreid/${APP}..." build
ENV APP=${APP}
# START_CMD overrides the start command (one-off jobs).
CMD ["sh", "-c", "eval \"${START_CMD:-pnpm --filter @atreid/$APP start}\""]
