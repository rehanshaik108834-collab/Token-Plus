FROM node:22-bookworm-slim
WORKDIR /app
RUN npm install -g pnpm@11.2.2
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY backend/package.json backend/
COPY frontend/package.json frontend/
COPY services/mock-provider/package.json services/mock-provider/
COPY services/orders/package.json services/orders/
COPY packages/contracts/package.json packages/contracts/
COPY packages/tracing/package.json packages/tracing/
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @tp/frontend build
RUN install -d -m 0700 -o node -g node /run/tp/gateway /run/tp/worker /run/tp/orders
USER node
CMD ["node","--import","tsx","backend/src/server.ts"]
