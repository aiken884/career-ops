// tests/serve-market-html.test.mjs
import { pass, fail, ROOT } from './helpers.mjs';
import { join } from 'path';
import { writeFileSync, rmSync, mkdtempSync } from 'fs';
import { pathToFileURL } from 'url';
import { tmpdir } from 'os';

console.log('\nserve-market-html');

try {
  const mod = await import(pathToFileURL(join(ROOT, 'serve-market-html.mjs')).href);
  const { pickMarketHtml, createMarketHtmlServer } = mod;

  const dir = mkdtempSync(join(tmpdir(), 'salary-html-'));
  try {
    writeFileSync(join(dir, 'taiwan-labor-market.html'), '<p>stable</p>');
    if (pickMarketHtml(dir).endsWith('taiwan-labor-market.html')) {
      pass('pickMarketHtml falls back to the stable alias');
    } else fail(`fallback = ${pickMarketHtml(dir)}`);

    writeFileSync(join(dir, 'taiwan-labor-market-2026-08-23.html'), '<p>old</p>');
    writeFileSync(join(dir, 'taiwan-labor-market-2026-08-31.html'), '<p>new</p>');
    if (pickMarketHtml(dir).endsWith('taiwan-labor-market-2026-08-31.html')) {
      pass('pickMarketHtml prefers the newest dated snapshot');
    } else fail(`dated = ${pickMarketHtml(dir)}`);

    const { server, host, port } = createMarketHtmlServer({ dir, host: '127.0.0.1', port: 0 });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, host, resolve);
    });
    const bound = server.address().port;
    const res = await fetch(`http://127.0.0.1:${bound}/salary`);
    const body = await res.text();
    if (res.ok && res.headers.get('content-type')?.includes('text/html') && body.includes('<p>new</p>')) {
      pass('HTTP /salary serves the newest dated HTML');
    } else fail(`/salary status=${res.status} body=${body.slice(0, 80)}`);
    const miss = await fetch(`http://127.0.0.1:${bound}/secret`);
    if (miss.status === 404) pass('unknown paths 404');
    else fail(`/secret status=${miss.status}`);
    server.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
} catch (e) {
  fail(`serve-market-html tests crashed: ${e.stack || e.message}`);
}
