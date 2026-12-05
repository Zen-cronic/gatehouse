# Build stage: compile TypeScript with the dev dependencies.
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# Runtime dependencies only.
FROM node:24-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# Final image: compiled code, runtime dependencies and the SQL migrations.
FROM node:24-alpine
ENV NODE_ENV=production \
    UV_THREADPOOL_SIZE=16
# The app runs with node alone. The package managers that come with the base
# image (npm, npx, corepack, yarn) are removed, so the image holds no code
# that is never run and an image scan has nothing of theirs to report.
RUN rm -rf /usr/local/lib/node_modules /opt/yarn-v* \
      /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
      /usr/local/bin/yarn /usr/local/bin/yarnpkg \
      /root/.npm /tmp/v8-compile-cache-* \
    && ! command -v npm && ! command -v npx && ! command -v corepack && ! command -v yarn
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json ./
COPY migrations ./migrations
USER node
EXPOSE 8080
CMD ["node", "dist/server.js"]
