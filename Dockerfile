# Standalone Server + Shared Docker build for Render.com / Railway / Fly.io
# Works cleanly even when `client/` is kept private in `.gitignore`!

FROM node:20-alpine
WORKDIR /app

# Install only server dependencies (no client folder required!)
COPY server/package.json ./server/package.json
RUN npm install --prefix server

# Copy shared types & server source
COPY shared ./shared
COPY server/tsconfig.json ./server/tsconfig.json
COPY server/src ./server/src

# Compile TypeScript server -> server/dist/
RUN ./server/node_modules/.bin/tsc -p server/tsconfig.json

# Remove devDependencies for a tiny, hardened production image
RUN npm prune --omit=dev --prefix server

ENV NODE_ENV=production
ENV PORT=8080
EXPOSE 8080

# Run as non-root user for container security
USER node

CMD ["node", "server/dist/server/src/index.js"]
