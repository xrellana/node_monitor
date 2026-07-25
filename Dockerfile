FROM node:24-bookworm-slim

WORKDIR /app
ENV PORT=3000
ENV DB_PATH=/app/db/monitor.db

COPY package*.json ./
# Dev dependencies are needed to compile the stylesheet, then dropped again.
RUN npm ci --include=dev

COPY . .
RUN npm run build:css \
    && npm prune --omit=dev \
    && mkdir -p /app/db

ENV NODE_ENV=production
EXPOSE 3000
CMD ["sh", "-c", "npm run init-db && npm start"]
