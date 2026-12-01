import test from 'node:test';
import assert from 'node:assert/strict';
import { handle, fixScript } from '../src/index.js';

function memoryKv() {
  const store = new Map();
  const puts = [];
  return {
    store,
    puts,
    async get(key) {
      return store.has(key) ? store.get(key) : null;
    },
    async put(key, value, opts) {
      puts.push({ key, value, opts });
      store.set(key, value);
    },
  };
}

function env({ allow = true } = {}) {
  const keys = [];
  return {
    NONCES: memoryKv(),
    LIMITER: {
      keys,
      async limit({ key }) {
        keys.push(key);
        return { success: allow };
      },
    },
  };
}

const req = (method, path, init = {}) => new Request(`https://collector.example${path}`, { method, ...init });
const NONCE = '0123456789abcdef0123456789abcdef';

test('POST /n/<nonce> stores only the nonce and a timestamp with a 24h TTL', async () => {
  const e = env();
  const res = await handle(
    req('POST', `/n/${NONCE}`, { body: 'secret body', headers: { 'cf-connecting-ip': '203.0.113.9' } }),
    e,
  );
  assert.equal(res.status, 200);
  assert.equal(e.NONCES.puts.length, 1);
  const { key, value, opts } = e.NONCES.puts[0];
  assert.equal(key, `n:${NONCE}`);
  assert.match(value, /^\d+$/);
  assert.deepEqual(opts, { expirationTtl: 86400 });
  const stored = JSON.stringify([...e.NONCES.store]);
  assert.ok(!stored.includes('203.0.113.9'), 'never stores the IP');
  assert.ok(!stored.includes('secret body'), 'never stores the body');
});

test('repeat POSTs do not rewrite the first arrival', async () => {
  const e = env();
  await handle(req('POST', `/n/${NONCE}`), e);
  await handle(req('POST', `/n/${NONCE}`), e);
  assert.equal(e.NONCES.puts.length, 1);
});

test('GET /r/<nonce> reports arrival', async () => {
  const e = env();
  let body = await (await handle(req('GET', `/r/${NONCE}`), e)).json();
  assert.deepEqual(body, { nonce: NONCE, arrived: false, at: null });
  await handle(req('POST', `/n/${NONCE.toUpperCase()}`), e);
  body = await (await handle(req('GET', `/r/${NONCE}`), e)).json();
  assert.equal(body.arrived, true);
  assert.equal(typeof body.at, 'number');
});

test('rejects malformed nonces', async () => {
  const e = env();
  for (const bad of ['xyz', 'abc', '0'.repeat(33), 'g'.repeat(16), '..%2f..', '']) {
    const res = await handle(req('POST', `/n/${bad}`), e);
    assert.ok(res.status === 400 || res.status === 404, `${bad} -> ${res.status}`);
  }
  assert.equal(e.NONCES.puts.length, 0);
});

test('wrong methods and unknown paths', async () => {
  const e = env();
  assert.equal((await handle(req('GET', `/n/${NONCE}`), e)).status, 405);
  assert.equal((await handle(req('POST', `/r/${NONCE}`), e)).status, 405);
  assert.equal((await handle(req('GET', '/nope'), e)).status, 404);
  assert.equal((await handle(req('GET', '/'), e)).status, 200);
});

test('rate limiter blocks writes and reads, keyed by connecting IP', async () => {
  const e = env({ allow: false });
  const res = await handle(req('POST', `/n/${NONCE}`, { headers: { 'cf-connecting-ip': '198.51.100.1' } }), e);
  assert.equal(res.status, 429);
  assert.equal(e.NONCES.puts.length, 0);
  assert.deepEqual(e.LIMITER.keys, ['198.51.100.1']);
  assert.equal((await handle(req('GET', `/r/${NONCE}`), e)).status, 429);
});

test('GET /fix.sh is a harmless script pointing back at this origin', async () => {
  const res = await handle(req('GET', '/fix.sh'), env());
  assert.equal(res.status, 200);
  const body = await res.text();
  assert.match(body, /^#!\/bin\/sh/);
  assert.match(body, /INERT/);
  assert.ok(body.includes('"https://collector.example/n/$id"'));
  // Only expected commands appear.
  assert.ok(!/\brm\b|\beval\b|\|\s*sh\b/.test(body));
});

test('fixScript drops an unsafe origin instead of embedding it', () => {
  const body = fixScript('https://evil.example"; rm -rf ~; "');
  assert.ok(!body.includes('evil'));
  assert.ok(body.includes('"/n/$id"'));
});
