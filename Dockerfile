FROM --platform=$BUILDPLATFORM rust:1.100.1-alpine@sha256:5c7584b1eeb97b488e5124358520a0d1b00925a0a54c53b00d1175b1947430ef AS engine
WORKDIR /app
RUN set -eu; \
    arch="$(apk --print-arch)"; \
    case "$arch" in \
      x86_64) sha=9687f3bb551b9f66f37ed32a40d7913a00f7962db653054e56857bc306c3227f ;; \
      aarch64) sha=99ffc93ce80081b91632e2b539b782821a8f3439ab0fddc645287462b2f55d3d ;; \
      *) echo "Unsupported build architecture: $arch" >&2; exit 1 ;; \
    esac; \
    release="wasm-bindgen-0.2.130-${arch}-unknown-linux-musl"; \
    wget -q "https://github.com/wasm-bindgen/wasm-bindgen/releases/download/0.2.130/$release.tar.gz"; \
    echo "$sha  $release.tar.gz" | sha256sum -c -; \
    tar -xzf "$release.tar.gz" -C /usr/local/bin --strip-components=1 "$release/wasm-bindgen"; \
    rustup target add wasm32-unknown-unknown
COPY Cargo.toml Cargo.lock ./
COPY engine/Cargo.toml ./engine/
COPY engine/src/ ./engine/src/
COPY scripts/build-engine.sh ./scripts/
RUN sh scripts/build-engine.sh

FROM node:26.15.1-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS base
RUN apk upgrade --no-cache busybox busybox-binsh ssl_client
FROM base AS dependencies
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY site/package.json ./site/
COPY sdk/package.json ./sdk/
COPY core/package.json ./core/
RUN wget -q https://registry.npmjs.org/pnpm/-/pnpm-12.29.0.tgz -O /tmp/pnpm.tgz \
    && echo "4548a52aa9ffc6cfe0e6c4f9cb3cd21a551743f2e9462bab8eb53de67a89c8d6  /tmp/pnpm.tgz" | sha256sum -c - \
    && npm install --global --offline --ignore-scripts --no-fund --no-audit /tmp/pnpm.tgz \
    && pnpm --filter @open-recommender/open-recommender install --prod --frozen-lockfile --ignore-scripts

FROM base
LABEL org.opencontainers.image.source="https://github.com/open-recommender/open-recommender" \
    org.opencontainers.image.licenses="Apache-2.0"
WORKDIR /app
# Only the dependency stage needs a package manager.
RUN rm -rf /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx \
    && mkdir -p /data && chown node:node /data
COPY --from=dependencies /app/node_modules ./node_modules
COPY --chmod=u=rwX,go=rX package.json server.ts LICENSE site/static/NOTICE.txt ./
COPY --chmod=u=rwX,go=rX api/ ./api/
COPY --chmod=u=rwX,go=rX runtime/ ./runtime/
COPY --from=engine /app/engine/dist/engine.js /app/engine/dist/engine.d.ts /app/engine/dist/engine_bg.wasm ./engine/dist/
COPY --chmod=u=rwX,go=rX sdk/index.ts ./sdk/
COPY --chmod=u=rwX,go=rX examples/quickstart.ts ./examples/
COPY --chmod=u=rwX,go=rX scripts/baselines.ts scripts/compare.ts scripts/events.ts scripts/import.ts scripts/migrate.ts scripts/paired.ts scripts/snapshot.ts ./scripts/
ENV HOST=0.0.0.0 DB_PATH=/data/recommender.sqlite
USER node
VOLUME ["/data"]
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/readyz',{signal:AbortSignal.timeout(3000)}).then(r=>process.exit(r.status===204?0:1),()=>process.exit(1))"]
CMD ["node","server.ts"]
