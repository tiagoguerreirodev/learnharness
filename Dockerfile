FROM node:26-trixie AS build

WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

RUN git clone --depth 1 --single-branch --branch fork-main \
    https://github.com/tiagoguerreirodev/learnharness.git .
RUN npm ci \
    && npm run plugins:setup \
    && npm run build \
    && node scripts/build-server.mjs

FROM node:26-trixie-slim AS runtime

WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000 \
    LH_DATA_DIR=/var/lib/learnharness/data \
    LH_AUTH_FILE=/var/lib/learnharness/auth.json

# The standalone trace also collects source and test files. Copy the server
# output and the assets it reads directly at runtime.
COPY --from=build /app/.next/standalone/server.js /app/.next/standalone/package.json /app/LICENSE ./
COPY --from=build /app/.next/standalone/.next/ ./.next/
COPY --from=build /app/.next/standalone/node_modules/ ./node_modules/
COPY --from=build /app/.next/standalone/public/ ./public/
COPY --from=build /app/.next/standalone/core-plugins/ ./core-plugins/
COPY --from=build /app/.next/standalone/scripts/plugin-loader.cjs ./scripts/
COPY --from=build /app/.next/standalone/src/agent/system-prompt.md ./src/agent/
COPY --from=build /app/.next/standalone/src/agent/prompts/ ./src/agent/prompts/
COPY --from=build /app/.next/standalone/src/agent/image-processing/*.mjs /app/.next/standalone/src/agent/image-processing/LICENSE ./src/agent/image-processing/

RUN install -d -o node -g node /var/lib/learnharness /app/.next/cache

USER node
EXPOSE 3000
CMD ["node", "server.js"]
