# Runtime only: copy Node, not npm/Yarn/build tools, from the official image.
ARG ALPINE_VERSION=3.23
FROM node:24-alpine${ALPINE_VERSION} AS node-source
FROM alpine:${ALPINE_VERSION}
RUN apk add --no-cache libstdc++ libatomic dumb-init \
    && addgroup -g 1000 node && adduser -u 1000 -G node -s /bin/sh -D node
COPY --from=node-source /usr/local/bin/node /usr/local/bin/node
# Fail at image build time if the copied binary or built-in SQLite cannot run.
RUN /usr/local/bin/node -e "const {DatabaseSync}=require('node:sqlite'); const db=new DatabaseSync(':memory:'); db.exec('SELECT 1'); db.close()"
WORKDIR /app
COPY --chown=1000:1000 server.mjs ./
COPY --chown=1000:1000 public ./public
ENV NODE_ENV=production HOST=0.0.0.0 PORT=8787 DATA_DIR=/data
USER node
EXPOSE 8787
# BusyBox instead of spawning a second Node process for every health check.
HEALTHCHECK --interval=60s --timeout=3s --start-period=10s CMD wget -q -O /dev/null http://127.0.0.1:8787/health || exit 1
ENTRYPOINT ["dumb-init", "--"]
CMD ["node", "--max-old-space-size=32", "--max-semi-space-size=1", "server.mjs"]
