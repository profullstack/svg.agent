# svg.agent

Animated SVGs from a sentence. Describe an animation and get one self-contained
SVG that loops with CSS inside the file: no JavaScript, no GIF, plays in an
`<img>`, a README, a slide or a CSS background.

- Web: https://svg.agent.pit.world (Moshpit name `svg.agent`)
- API, CLI, terminal dashboard, MCP: https://svg.agent.pit.world/docs
- Runs on [c0mpute](https://c0mpute.com) Apps; open models on c0mpute nodes draw
  the pictures, with a hosted model as the fallback.
- Pay as you go: a few free, then a balance in cents topped up with crypto
  through CoinPay. Sign in with CoinPay (OAuth 2.1 with PKCE; device code in the CLI).

## How the files move

The technique is the one good hand-made animated diagrams use: draw ordinary
shapes, put each moving part in its own group, and let a few lines of CSS inside
the file move the groups. A row of things is staggered with a **negative
`animation-delay`**, so everything is already mid-motion when the file opens.

svg.agent turns that into a vocabulary (`src/motion.js`): 21 motion classes with
three knobs.

```svg
<g transform="translate(320 200)">
  <g class="m-bob" style="--d:2.4s;--delay:-.6s;--amp:6"> ...shapes around 0,0... </g>
</g>
```

The model only draws and tags. The CSS for the classes a file uses is written
into the file, so it stays one file.

## What happens to a file

Everything that enters (from a model, the editor or the API) is rebuilt from an
allowlist in `src/sanitize.js`, never passed through:

- no scripts, event handlers, links, `foreignObject`, images or outside references
- well formed even when a model was cut off mid-file
- common model mistakes repaired: a `transform` attribute fighting a CSS
  transform animation (moved to a wrapping group), rotation around the page
  corner (transform-box / origin defaults), line drawing without `pathLength`,
  no reduced-motion rule

Files are served at `/a/<id>.svg` with `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox`.

## Layout

| | |
| --- | --- |
| `src/motion.js` | the motion classes |
| `src/sanitize.js` | allowlist rebuild + repairs |
| `src/svg.js` | prompt, jobs, repair pass, versions |
| `src/accounts.js` | keys, balance, charges and refunds, CoinPay top-ups |
| `src/auth.js` | Sign in with CoinPay (OAuth 2.1 PKCE), device login |
| `src/hosting.js` | publish a standalone copy to c0mpute hosting |
| `src/mcp.js` | MCP server at `/mcp` |
| `src/pages.js`, `public/` | site and builder |
| `cli/` | `svg-agent` CLI, TUI and stdio MCP bridge |

State is one SQLite file (`node:sqlite`) in `/data`.

## Run it

```sh
pnpm install
C0MPUTE_API_KEY=... pnpm dev      # http://localhost:8080
pnpm test                         # server + CLI tests, no network
```

Environment: `SITE_URL`, `DB_PATH`, `C0MPUTE_API_KEY` (models, first choice),
`ANTHROPIC_API_KEY` / `OPENAI_API_KEY` (fallback), `COINPAY_API_KEY`,
`COINPAY_WEBHOOK_SECRET`, `COINPAY_OAUTH_CLIENT_ID`, `COINPAY_OAUTH_CLIENT_SECRET`,
and the prices `PRICE_GENERATE_CENTS` (10), `PRICE_REFINE_CENTS` (5),
`FREE_GENERATIONS` (5).

OAuth redirect: `<SITE_URL>api/v1/coinpay/oauth/callback`. Webhook: `<SITE_URL>hooks/coinpay`.

## Deploy

`sh deploy/deploy.sh` on a c0mpute apps host (see the comments in that file).

MIT
