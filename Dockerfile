FROM node:24-alpine
WORKDIR /app
RUN apk add --no-cache curl ca-certificates bash
COPY package.json ./
COPY src ./src
COPY scripts ./scripts
COPY test ./test
COPY docker-entrypoint.sh /app/docker-entrypoint.sh
RUN chmod +x /app/docker-entrypoint.sh
# cloudflared untuk tunnel domain stabil
RUN curl -fsSL -o /usr/local/bin/cloudflared \
  https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 \
  && chmod +x /usr/local/bin/cloudflared
RUN mkdir -p /data
ENV NODE_ENV=production PORT=8787 MM_DATA_DIR=/data MM_VAULT_FILE=/data/vault.enc MM_REFRESH_LOCK=/data/refresh.lock
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=6s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:8787/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["/app/docker-entrypoint.sh"]
