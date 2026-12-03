FROM docker:28.5.2-dind@sha256:2a232a42256f70d78e3cc5d2b5d6b3276710a0de0596c145f627ecfae90282ac AS docker
FROM node:22-alpine@sha256:0a7108bf6c7bf5de370ffb1a3ed6be93d405b43ff159f681a8d18c0e2bc2e402
COPY --from=docker /usr/local/bin/docker /usr/local/bin/docker
WORKDIR /opt/runner
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY server.mjs container.mjs skill-protocol.mjs code-server.mjs code-container.mjs code-protocol.mjs ./
COPY runtime/code-errors.cjs ./runtime/code-errors.cjs
ENV HOST=0.0.0.0 PORT=8788
EXPOSE 8788
CMD ["node", "server.mjs"]
