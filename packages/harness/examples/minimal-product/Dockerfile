FROM node:24.22.1-alpine AS install
WORKDIR /app
COPY vendor ./vendor
# The product trusts the artifact only through its checksum.
RUN cd vendor && sha256sum -c SHA256SUMS \
 && mkdir -p ../node_modules/@leandroclf/product-platform-harness \
 && tar -xzf harness.tgz --strip-components=1 -C ../node_modules/@leandroclf/product-platform-harness
COPY package.json ./
COPY migrations ./migrations
COPY src ./src
COPY public ./public

FROM node:24.22.1-alpine
ARG RELEASE_SHA
LABEL org.opencontainers.image.revision=$RELEASE_SHA
ENV NODE_ENV=production RELEASE_SHA=$RELEASE_SHA
WORKDIR /app
COPY --from=install /app ./
USER node
CMD ["node", "src/server.mjs"]
