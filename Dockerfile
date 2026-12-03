# syntax=docker/dockerfile:1
# ── Build the frontend ─────────────────────────────────────────────────────
FROM node:22-slim AS build
WORKDIR /app
# cloudflared's postinstall downloads a binary we don't need in the image.
ENV CLOUDFLARED_SKIP_INSTALL=1
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build && npm prune --omit=dev --ignore-scripts

# ── Runtime: Node server (static files + WebSocket relay) ──────────────────
FROM node:22-slim
WORKDIR /app
ENV NODE_ENV=production PORT=8080 HOST=0.0.0.0
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json tsconfig.json ./
COPY server ./server
COPY shared ./shared
EXPOSE 8080
USER node
CMD ["node_modules/.bin/tsx", "server/index.ts"]
