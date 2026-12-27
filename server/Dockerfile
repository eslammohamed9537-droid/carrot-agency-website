# Built from the site folder (the parent of server/):  docker compose build
# The image holds the API and a copy of the site files (index.html, admin.html, img/ ...).

FROM node:22-alpine AS build
RUN apk add --no-cache openssl
WORKDIR /app
COPY server/package.json server/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY server/prisma ./prisma
COPY server/tsconfig.json server/tsconfig.build.json ./
COPY server/src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine
# the newest security fixes of the system packages, then only what is needed
RUN apk upgrade --no-cache && apk add --no-cache openssl wget
WORKDIR /app
ENV NODE_ENV=production PORT=3000 SITE_DIR=/site MEDIA_DIR=/data/media
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/prisma ./prisma
COPY server/package.json ./
COPY index.html agencies.html agencies.js admin.html admin-cloud.js content.js ui.js video.js pics.js robots.txt sw.js admin.webmanifest /site/
COPY img /site/img
RUN mkdir -p /data/media/img /data/media/video && chown -R node:node /data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1
# apply any new database changes, then start
CMD ["sh", "-c", "npx prisma migrate deploy && node dist/main.js"]
