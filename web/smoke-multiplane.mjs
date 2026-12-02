import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { buildWorkbench } from './build.mjs';

const output = resolve(process.env.MOONJLS_MULTIPLANE_RECEIPTS ?? 'web/.evidence/multiplane');
await mkdir(dirname(output), { recursive: true });
await mkdir(output);
const dist = pathToFileURL(join(output, 'dist') + sep);
const build = await buildWorkbench(dist);
const expectedPath = `/builds/${build.buildId}/web/multiplane-sample.mjs`;
const actualAsset = [];
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  const relative = path === '/web/' ? 'web/index.html' : path.slice(1);
  const names = ['web/index.html', 'web/build-info.json', ...Object.keys(build.assets)];
  const prefix = `builds/${build.buildId}/`;
  const asset = relative.startsWith(prefix) ? relative.slice(prefix.length) : relative;
  if (!names.includes(asset)) { response.writeHead(404).end(); return; }
  try {
    const file = await readFile(new URL(relative, dist));
    const mime = { '.html': 'text/html', '.css': 'text/css', '.mjs': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm' };
    if (path === expectedPath) actualAsset.push(sha(file));
    response.writeHead(200, { 'content-type': mime[extname(relative)] ?? 'application/octet-stream' }).end(file);
  } catch {
    response.writeHead(404).end();
  }
});
const sha = value => createHash('sha256').update(value).digest('hex');
const receipt = { data: 'deterministic synthetic', buildId: build.buildId, cases: [] };
let browser;
try {
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
  const executablePath = process.env.MOONJLS_CHROME;
  browser = await chromium.launch(executablePath ? { executablePath } : { channel: 'chrome' });
  receipt.browser = browser.version();
  const page = await browser.newPage({ acceptDownloads: true });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const e = id => page.locator(`#${id}`);
  const phase = value => page.waitForFunction(state => document.querySelector('#status').dataset.state === state, value);
  const terminal = () => page.waitForFunction(() => ['complete', 'failed', 'cancelled'].includes(document.querySelector('#status').dataset.state));
  const ready = async (width, lang, backend) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
    await page.goto(`http://127.0.0.1:${server.address().port}/web/`);
    await e('language').selectOption(lang);
    await e('sample-budget-multi').focus();
    await e('sample-budget-multi').press('Enter');
    await e('settings-drawer').evaluate(details => { details.open = true; });
    await e('backend').selectOption(backend);
  };
  const run = async (expected = 'complete') => {
    await e('run').click();
    await terminal();
    assert.equal(await e('status').getAttribute('data-state'), expected, await e('status').textContent());
  };
  const download = async (locator, folder) => {
    const [transfer] = await Promise.all([page.waitForEvent('download'), locator.click()]);
    const name = transfer.suggestedFilename();
    const content = await readFile(await transfer.path());
    await writeFile(join(folder, name), content, { flag: 'wx' });
    return { name, content, sha256: sha(content) };
  };
  for (const [width, lang, backend] of [[1440, 'en', 'wasm-gc'], [390, 'zh', 'js']]) {
    await ready(width, lang, backend);
    await run();
    assert.match(await e('multi-budget-results').textContent(), /0\.74999999999999/);
    const first = page.locator('#channel-buttons [data-comp="0"]');
    await first.focus();
    await first.press('Enter');
    assert.equal(await first.evaluate(node => document.activeElement === node), true);
    const firstLegend = await e('error-legend-value').textContent();
    const last = page.locator('#channel-buttons [data-comp="2"]');
    await last.focus();
    await last.press('Enter');
    assert.equal(await last.getAttribute('aria-pressed'), 'true');
    const lastLegend = await e('error-legend-value').textContent();
    assert.notEqual(lastLegend, firstLegend);
    await e('reconstruction').focus();
    await e('reconstruction').press('ArrowRight');
    assert.match(await e('inspect-components').textContent(), /ID 11[\s\S]*ID 4[\s\S]*ID 19/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.match(await e('budget-result-source').textContent(), /user_declared/);
    const folder = join(output, backend);
    await mkdir(folder);
    const jls = await download(e('download'), folder);
    const json = await download(e('export-sidecar'), folder);
    const verification = await download(e('export-report'), folder);
    await e('raster-archive').locator('summary').click();
    const planeFiles = [];
    const buttons = e('archive-files').locator('button');
    assert.equal(await buttons.count(), 3);
    for (let index = 0; index < 3; index++) planeFiles.push(await download(buttons.nth(index), folder));
    const record = JSON.parse(json.content);
    const logged = JSON.parse(verification.content);
    const recovery = await e('restore-command').textContent();
    assert.match(recovery, /multiplane\.py restore/);
    assert.match(recovery, /--original '11=synthetic-component-11\.u16le'/);
    assert.equal(record.codestream.sha256, jls.sha256);
    assert.equal(logged.rasterExchange.sidecar.sha256, json.sha256);
    assert.equal(logged.reference.status, 'not_run');
    assert.equal(logged.samples.verified, 80 * 54 * 3);
    assert.deepEqual(record.codec.scans.map(({ near }) => near), [2, 0]);
    for (const [index, id] of record.codec.sofOrder.entries()) assert.equal(record.components[id].original.sha256, planeFiles[index].sha256);
    await page.screenshot({ path: join(output, `${width}-${lang}.png`) });
    receipt.cases.push({ width, lang, backend, runId: logged.runId, samples: logged.samples.verified, firstLegend, lastLegend,
      files: [jls, json, verification, ...planeFiles].map(({ name, sha256, content }) => ({ name, sha256, bytes: content.length })) });
  }

  await ready(1440, 'en', 'js');
  await page.evaluate(() => {
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    const held = new Promise(resolve => { window.releaseOldHash = resolve; });
    let first = true;
    crypto.subtle.digest = async (...args) => {
      if (first) { first = false; window.hashWaiting = true; await held; window.hashReleased = true; }
      return digest(...args);
    };
  });
  await e('run').click();
  await page.waitForFunction(() => window.hashWaiting === true);
  await e('cancel').click();
  await phase('cancelled');
  assert.equal(await e('export-sidecar').isHidden(), true);
  await run();
  const newArchive = await e('archive-status').textContent();
  await page.evaluate(() => window.releaseOldHash());
  await page.waitForFunction(() => window.hashReleased === true);
  assert.equal(await e('archive-status').textContent(), newArchive);
  receipt.cancelAndRestart = { status: 'passed', gate: 'first archive hash' };

  await ready(1440, 'en', 'js');
  await page.evaluate(() => {
    const set = Uint8Array.prototype.set;
    Uint8Array.prototype.set = function (source, offset) {
      if (this.byteLength === 65536 && offset === 0 && source[0] === 255 && source[1] === 216) {
        Uint8Array.prototype.set = set;
        throw new Error('injected buffered writer failure');
      }
      return set.call(this, source, offset);
    };
  });
  await run('failed');
  assert.match(await e('status').textContent(), /injected buffered writer failure/);
  assert.equal(await e('export-sidecar').isHidden(), true);
  await run();
  receipt.writerFailureAndRetry = { status: 'passed', method: 'fault injection at first buffered writer page' };
  assert.deepEqual(errors, []);
  assert.ok(actualAsset.length && actualAsset.every(value => value === build.assets['web/multiplane-sample.mjs'].sha256));
  receipt.asset = { path: expectedPath, ...build.assets['web/multiplane-sample.mjs'] };
  receipt.status = 'passed';
} catch (error) {
  receipt.status = 'failed';
  receipt.error = error.stack;
  throw error;
} finally {
  await browser?.close();
  server.close();
  await writeFile(join(output, 'browser-receipt.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
}
