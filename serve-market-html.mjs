#!/usr/bin/env node
/**
 * Serve the latest Taiwan labor-market HTML on 127.0.0.1 only.
 * Tailscale Serve proxies it onto the tailnet (macOS cannot serve files directly).
 *
 *   node serve-market-html.mjs
 */
import { createServer } from 'http';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const ROOT = dirname(fileURLToPath(import.meta.url));
export const DEFAULT_PORT = 8091;
export const DEFAULT_HOST = '127.0.0.1';

const PATHS = new Set(['/', '/salary', '/salary/', '/index.html', '/taiwan-labor-market.html']);

/**
 * @param {string} dir
 * @returns {string|null}
 */
export function pickMarketHtml(dir) {
  const names = readdirSync(dir)
    .filter((n) => /^taiwan-labor-market-\d{4}-\d{2}-\d{2}\.html$/.test(n))
    .sort();
  if (names.length) return join(dir, names[names.length - 1]);
  const stable = join(dir, 'taiwan-labor-market.html');
  return existsSync(stable) ? stable : null;
}

function send(res, status, body, type) {
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

export function createMarketHtmlServer(opts = {}) {
  const host = opts.host || DEFAULT_HOST;
  const port = opts.port || DEFAULT_PORT;
  const dir = opts.dir || join(ROOT, 'output');
  const server = createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');
    const path = url.pathname;
    if (path === '/health') {
      send(res, 200, 'ok\n', 'text/plain; charset=utf-8');
      return;
    }
    if (!PATHS.has(path)) {
      send(res, 404, 'not found\n', 'text/plain; charset=utf-8');
      return;
    }
    const file = pickMarketHtml(dir);
    if (!file) {
      send(res, 404, 'no briefing yet\n', 'text/plain; charset=utf-8');
      return;
    }
    const html = readFileSync(file);
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Length': html.length,
    });
    res.end(html);
  });
  return { server, host, port, dir };
}

async function main() {
  const { server, host, port } = createMarketHtmlServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, resolve);
  });
  console.log(`listening http://${host}:${port}/salary`);
}

function invokedAsCli() {
  try {
    return Boolean(process.argv[1]) && pathToFileURL(process.argv[1]).href === import.meta.url;
  } catch {
    return false;
  }
}
if (invokedAsCli()) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
