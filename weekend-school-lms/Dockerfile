FROM node:22-bookworm-slim AS frontend-build
WORKDIR /build
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM node:22-bookworm-slim AS backend-dependencies
WORKDIR /app
COPY package.json package-lock.json ./
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && npm ci --omit=dev

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
  HOST=0.0.0.0 \
  PORT=4000 \
  DATABASE_PATH=/var/lib/weekend-school-lms/weekend-school.db \
  UPLOADS_DIRECTORY=/var/lib/weekend-school-lms/uploads
COPY --from=backend-dependencies /app/node_modules ./node_modules
COPY package.json ./
COPY server/ ./server/
COPY --from=frontend-build /build/dist ./frontend/dist
RUN mkdir -p /var/lib/weekend-school-lms/uploads \
  && chown -R node:node /var/lib/weekend-school-lms /app
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:4000/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]
CMD ["node", "server/server.js"]
