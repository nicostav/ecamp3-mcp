FROM node:22-slim AS base
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM base AS dev
COPY . .
CMD ["npm", "test"]

FROM base AS build
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

# Desktop extension: the compiled server, its production dependencies and the manifest.
# docker build --target mcpb-out --build-arg VERSION=1.2.3 --output dist-mcpb .
FROM base AS bundle
ARG VERSION=0.0.0
COPY --from=build /app/node_modules /bundle/node_modules
COPY --from=build /app/dist /bundle/server
COPY package.json manifest.json /bundle/
COPY scripts/release.mjs /scripts/release.mjs
COPY LICENSE /bundle/LICENSE
RUN node /scripts/release.mjs version "$VERSION" /bundle/package.json /bundle/manifest.json \
 && npx mcpb validate /bundle/manifest.json \
 && mkdir /out && npx mcpb pack /bundle "/out/ecamp3-mcp-$VERSION.mcpb"

FROM scratch AS mcpb-out
COPY --from=bundle /out /

FROM node:22-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
USER node
# stdio transport: stdout belongs to the MCP protocol
CMD ["node", "dist/index.js"]
