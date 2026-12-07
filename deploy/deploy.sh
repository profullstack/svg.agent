#!/bin/sh
# Deploy svg.agent to c0mpute Apps. Run on a c0mpute apps host (vienna / vienna2), not dev2.
#
#   sh deploy/deploy.sh [--host <peer> ...]
#
# State is /data (one SQLite file: accounts, balances, every animation),
# snapshotted every 30 s and restored on redeploy or failover. Secrets are set by
# app NAME (secrets set under the app id are never sealed), from the logicsrc
# vault profullstack/svg-agent--prod:
#   c0mpute apps secrets set svg-agent C0MPUTE_API_KEY=... ANTHROPIC_API_KEY=... \
#     COINPAY_API_KEY=... COINPAY_WEBHOOK_SECRET=... COINPAY_OAUTH_CLIENT_ID=... COINPAY_OAUTH_CLIENT_SECRET=...
set -eu
cd "$(dirname "$0")/.."
exec c0mpute apps deploy . \
  --name svg-agent --port 8080 --health /health \
  --memory-mb 384 --cpus 0.5 --replicas 3 \
  --state /data --snapshot-secs 30 --wait-secs 1800 \
  --env SITE_URL=https://svg.agent.pit.world/ --env NODE_ENV=production "$@"
