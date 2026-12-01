# cordis-accounts, self-hosted variant. Build locally; publishing is a separate action.
# Build context is the service root (services/accounts):
#   docker build -f packages/variant-self-hosted/Dockerfile -t cordis-accounts-self-hosted .
# Node 24 runs the TypeScript sources directly (type stripping); workspace packages resolve to
# packages/*/src through pnpm's symlinks, outside node_modules, so no build step is needed.
FROM docker.io/library/node:24.21.0-bookworm-slim AS deps
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@11.28.5 --activate
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages ./packages
COPY NOTICES.md ./
COPY LICENSES ./LICENSES
RUN pnpm install --frozen-lockfile --prod --filter "@cordis-accounts/variant-self-hosted..."

FROM docker.io/library/node:24.21.0-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production \
    CA_HOST=0.0.0.0 \
    CA_PORT=4800 \
    CA_SQLITE_PATH=/data/accounts.sqlite \
    CA_BLOB_DIR=/data/blobs
COPY --from=deps /app /app
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME ["/data"]
EXPOSE 4800
HEALTHCHECK --interval=30s --timeout=3s CMD node -e "fetch('http://127.0.0.1:'+(process.env.CA_PORT||4800)+'/v1/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "packages/variant-self-hosted/src/cli.ts"]
