FROM axllent/mailpit:v1.27.8 AS staging-mail
FROM node:24-bookworm-slim AS build
WORKDIR /app
ENV ASTRO_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY astro.config.mjs tsconfig.json ./
COPY public/ public/
COPY src/ src/
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM node:24-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4328
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=staging-mail /mailpit /usr/local/bin/mailpit
COPY LICENSE THIRD_PARTY.md ./
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules/ node_modules/
COPY --from=build /app/dist/ dist/
COPY scripts/ scripts/
COPY src/server/ src/server/
COPY src/lib/ src/lib/
COPY migrations/ migrations/
RUN mkdir -p .astro && chown node:node .astro
USER node
EXPOSE 4328
HEALTHCHECK --interval=15s --timeout=5s --start-period=15s --retries=4 CMD ["node","-e","fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["sh","scripts/start-container.sh"]
