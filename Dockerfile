FROM node:20-alpine AS build
WORKDIR /app
COPY client/package*.json client/
RUN cd client && npm ci
COPY client client
RUN cd client && npm run build
FROM node:20-alpine
WORKDIR /app/server
COPY server/package*.json ./
RUN npm ci --omit=dev
COPY server .
COPY --from=build /app/client/dist ../client/dist
ENV PORT=3001 DATA_DIR=/data
VOLUME /data
EXPOSE 3001
CMD ["node","src/index.js"]
