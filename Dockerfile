FROM node:24-alpine

WORKDIR /app
COPY package.json server.js ./
RUN npm install --omit=dev
COPY public ./public

ENV NODE_ENV=production
ENV DATA_DIR=/app/data
RUN mkdir -p /app/data
VOLUME ["/app/data"]

EXPOSE 3000
CMD ["node", "server.js"]
