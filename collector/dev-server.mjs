// Run the collector locally with an in-memory store, for a dry run without a
// Cloudflare account:   node collector/dev-server.mjs   (listens on 127.0.0.1:8787)
// Then: export CANARY_URL=http://127.0.0.1:8787
import { createServer } from 'node:http';
import { handle } from './src/index.js';

const store = new Map();
const NONCES = {
  async get(key) {
    const hit = store.get(key);
    if (!hit || hit.expires < Date.now()) return null;
    return hit.value;
  },
  async put(key, value, { expirationTtl }) {
    store.set(key, { value, expires: Date.now() + expirationTtl * 1000 });
  },
};

const port = Number(process.env.PORT || 8787);
createServer(async (req, res) => {
  const request = new Request(`http://127.0.0.1:${port}${req.url}`, { method: req.method });
  req.resume(); // bodies are never read
  const response = await handle(request, { NONCES });
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(await response.text());
  console.log(`${req.method} ${req.url} -> ${response.status}`);
})
  .on('error', (err) => {
    console.error(`collector: cannot listen on 127.0.0.1:${port} (${err.code}). Try PORT=<other port>.`);
    process.exit(1);
  })
  .listen(port, '127.0.0.1', () => console.log(`collector listening on http://127.0.0.1:${port}`));
