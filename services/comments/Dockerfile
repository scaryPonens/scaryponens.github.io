FROM node:22-slim AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-slim AS runner

ENV NODE_ENV=production
ENV PORT=8787
ENV COMMENTS_DB_PATH=/data/comments.sqlite

WORKDIR /app

RUN mkdir -p /data && chown -R node:node /app /data

COPY --from=builder --chown=node:node /app/package.json ./package.json
COPY --from=builder --chown=node:node /app/node_modules ./node_modules
COPY --from=builder --chown=node:node /app/dist ./dist

USER node

EXPOSE 8787

CMD ["node", "--disable-warning=ExperimentalWarning", "dist/index.js"]
