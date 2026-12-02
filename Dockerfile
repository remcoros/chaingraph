# syntax=docker/dockerfile:1@sha256:ecfaec9ed6d810b56388c508f4121597bfbba70d41a6dfeee4d8cad5f295fc32
# Update the Dockerfile frontend tag and digest together.
ARG SOURCE_DATE_EPOCH=0

# Verified multi-platform Node 24.20.0 release index. Update tag and digest together.
FROM node:24.20.0-bookworm-slim@sha256:ba849c60be29959425b8734d57b8b4b7d56f98edd9504c9af091d5281095a71e AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY index.html tokens.css tsconfig.json vite.config.ts LICENSE THIRD_PARTY_NOTICES.md ./
COPY src ./src
COPY server ./server
COPY public ./public
COPY scripts/check-react-compiler.mjs ./scripts/
# Public repository metadata only. Never pass credentials as build arguments.
ARG CHAINGRAPH_SOURCE_URL="https://github.com/remcoros/chaingraph"
RUN CHAINGRAPH_SOURCE_URL="$CHAINGRAPH_SOURCE_URL" npm run build \
    && npm exec --no -- esbuild server/index.ts --bundle --platform=node --target=node24 --format=cjs --outfile=build/server.cjs

FROM node:24.20.0-bookworm-slim@sha256:ba849c60be29959425b8734d57b8b4b7d56f98edd9504c9af091d5281095a71e AS runtime
WORKDIR /app
ENV NODE_ENV=production SERVER_HOST=0.0.0.0 SERVER_PORT=3000 CHAINGRAPH_NETWORK_CONFIG_DIR=/run/chaingraph
ARG CHAINGRAPH_SOURCE_URL="https://github.com/remcoros/chaingraph"
ARG VCS_REF=""
LABEL org.opencontainers.image.title="Chaingraph" \
      org.opencontainers.image.description="Self-hosted Bitcoin wallet and chain analysis workbench" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.source="$CHAINGRAPH_SOURCE_URL" \
      org.opencontainers.image.revision="$VCS_REF"
COPY --from=build /app/build/server.cjs ./server.cjs
COPY --from=build /app/dist ./dist
COPY --from=build /app/LICENSE /app/THIRD_PARTY_NOTICES.md /app/package.json /app/package-lock.json ./
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e '\
    const bind = process.env.SERVER_HOST || "127.0.0.1"; \
    const hostname = bind === "0.0.0.0" ? "127.0.0.1" : bind === "::" ? "::1" : bind; \
    const port = process.env.SERVER_PORT || 3000; \
    require("node:http").request({ hostname, port, path: "/", method: "HEAD", signal: AbortSignal.timeout(3000) }, \
      (response) => process.exit(response.statusCode >= 200 && response.statusCode < 300 ? 0 : 1)) \
      .on("error", () => process.exit(1)).end();'
CMD ["node", "server.cjs"]
