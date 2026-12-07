# svg.agent on c0mpute Apps. State is one SQLite file in /data (accounts,
# balances and every animation); c0mpute snapshots /data and restores it on
# redeploy or failover. No HEALTHCHECK: the c0mpute worker probes /health
# itself, and a Docker HEALTHCHECK fights its snapshot pause.
FROM node:24-alpine
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN corepack enable && pnpm install --prod --frozen-lockfile && pnpm store prune
COPY --chown=node:node src ./src
COPY --chown=node:node public ./public
COPY --chown=node:node cli ./cli
RUN rm -rf cli/node_modules && chmod -R a+rX /app && install -d -o node -g node -m 750 /data
ENV NODE_ENV=production PORT=8080 HOST=0.0.0.0 DB_PATH=/data/svg-agent.db NODE_NO_WARNINGS=1
USER node
EXPOSE 8080
CMD ["node", "src/server.js"]
