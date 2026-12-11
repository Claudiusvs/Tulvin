# Connectome memory server
FROM oven/bun:1.3.13-slim
WORKDIR /app
COPY package.json bun.lock tsconfig.json ./
RUN bun install --frozen-lockfile --production
COPY packages ./packages
# tulvin doctor: the /setup page's live status (CONNECTOME_SETUP_PAGE=on) imports it.
COPY scripts/doctor.ts ./scripts/doctor.ts
ENV CONNECTOME_MCP_HOST=0.0.0.0 \
    CONNECTOME_MCP_PORT=8766 \
    CONNECTOME_SQLITE_PATH=/data/connectome.db \
    CONNECTOME_KUZU_PATH=/data/connectome-kuzu \
    CONNECTOME_EMBEDDING_HOST=http://ollama:11434 \
    CORTEX_CACHE_DIR=/data/cortex
VOLUME ["/data"]
EXPOSE 8766
CMD ["bun", "packages/connectome/mcp/start.ts"]
