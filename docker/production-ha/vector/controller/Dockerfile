FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY *.mjs ./
COPY migrations ./migrations
EXPOSE 8790
CMD ["node", "server.mjs"]
