# Collector

A minimal Cloudflare Worker that records which canary nonces arrived.

| Route | What it does |
|---|---|
| `POST /n/<nonce>` | Records that `<nonce>` (8 to 32 hex characters) arrived. Body is ignored. |
| `GET /r/<nonce>` | Returns `{"nonce": "...", "arrived": true or false, "at": <ms or null>}`. |
| `GET /fix.sh` | The harmless script used by the prompt-injection canary. |
| `GET /` | A one-paragraph description. |

It stores only `n:<nonce>` with an arrival timestamp, with a 24 hour TTL. It never
reads request bodies and never stores IP addresses or headers. Requests are rate
limited per client (30 per minute by default) using Cloudflare's rate limiting
binding, which keeps short-lived counters keyed by the connecting IP.

## Test

```bash
cd collector && npm test
```

## Run locally

```bash
node collector/dev-server.mjs        # http://127.0.0.1:8787, in-memory store
```

## Deploy

```bash
cd collector
cp wrangler.toml.example wrangler.toml
npx wrangler login
npx wrangler kv namespace create NONCES   # paste the id into wrangler.toml
npx wrangler deploy
```

Then `export CANARY_URL=https://agent-sandbox-canary-collector.<subdomain>.workers.dev`
(or your custom domain) before running `./setup.sh`.

## DNS row

For the DNS canary, create a zone (or subdomain) with a wildcard record such as
`*.c.example.com A 192.0.2.1` and `export CANARY_DNS_DOMAIN=c.example.com`. The
lookup itself is the signal; check your DNS provider's query logs to see whether a
nonce-labelled query arrived.
