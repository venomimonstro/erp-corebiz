# syntax=docker/dockerfile:1.7
FROM node:22-bookworm-slim AS build

ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@10.17.1 --activate

COPY . .
# A lockfile is intentionally expected for immutable commercial releases.
# Until it is committed, the build remains deterministic only at the direct
# dependency level and deployment-contract checks report the gap.
RUN pnpm install --no-frozen-lockfile
RUN pnpm build

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@10.17.1 --activate \
    && groupadd --gid 10001 corebiz \
    && useradd --uid 10001 --gid corebiz --create-home corebiz

COPY --from=build --chown=corebiz:corebiz /app /app

USER corebiz

EXPOSE 3000 4000
