FROM oven/bun:1.5-slim

WORKDIR /app

COPY package.json bun.lock ./
RUN bun install --frozen-lockfile --production

COPY src ./src
COPY tsconfig.json ./

ENV NODE_ENV=production
USER bun

EXPOSE 3000

CMD ["bun", "run", "src/index.ts"]
