FROM node:24-bookworm-slim

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
ENV DB_PATH=/app/db/monitor.db

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .
RUN mkdir -p /app/db

EXPOSE 3000
CMD ["sh", "-c", "npm run init-db && npm start"]
