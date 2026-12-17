FROM node:24-alpine AS build
WORKDIR /srv/backend
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY backend/prisma ./prisma
COPY backend/tsconfig.json ./
COPY backend/src ./src
RUN ./node_modules/.bin/prisma generate && npm run build

FROM build AS production-dependencies
RUN npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:24-alpine AS runtime
WORKDIR /srv/backend
ENV NODE_ENV=production BUSTOS_MEDIA_ROOT=/srv/media
RUN mkdir -p /srv/media/originals /srv/media/quarantine && chown -R node:node /srv/media
COPY --from=production-dependencies /srv/backend/node_modules ./node_modules
COPY --from=build /srv/backend/dist ./dist
COPY contracts ../contracts
USER node
EXPOSE 3411
CMD ["node", "dist/main.js"]
