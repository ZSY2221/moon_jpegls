import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { appendFile, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, extname, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { buildWorkbench } from './build.mjs';

const required = [
  'web/app.mjs', 'web/style.css', 'web/raster-export.mjs', 'web/run-report.mjs',
  'web/byte-digest.mjs', 'web/vendor/noble-hashes/sha2.js',
  'sdk/index.mjs', 'sdk/worker-client.mjs', 'sdk/worker.mjs',
  'sdk/generated/core.mjs', 'sdk/generated/core.wasm',
];
const mime = {
  '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.wasm': 'application/wasm',
};
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const fingerprint = (bytes) => ({ bytes: bytes.length, sha256: sha256(bytes) });
const directory = await mkdtemp(join(tmpdir(), 'moonjls-deployment-'));
const folder = (name) => pathToFileURL(join(directory, name) + sep);
const prefix = '/moonjls/';
const original = new URL('../', import.meta.url);
const pgm = Buffer.concat([Buffer.from('P5\n3 2\n255\n'), Buffer.from([0, 22, 117, 31, 210, 255])]);

async function routeTable(build, dist) {
  const pinned = `builds/${build.buildId}/`;
  const names = ['web/index.html', 'web/build-info.json', ...Object.keys(build.assets)];
  return new Map(await Promise.all(
    [...new Set([...names, ...names.map((name) => pinned + name)])].map(async (name) =>
      [name, await readFile(new URL(name, dist))]),
  ));
}

let current;
let retained;
const requests = [];
const server = createServer((request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  const relative = path.startsWith(prefix) ? path.slice(prefix.length) : '';
  const name = relative === 'web/' ? 'web/index.html' : relative;
  const bytes = current.get(name) ?? (name.startsWith('builds/') ? retained?.get(name) : undefined);
  const status = bytes ? 200 : 404;
  requests.push({ path, status });
  response.writeHead(status, {
    'content-type': mime[extname(name)] ?? 'application/octet-stream',
    'cache-control': 'no-store',
  });
  response.end(bytes);
});
let browser;

async function openPage(url) {
  const context = await browser.newContext({ acceptDownloads: true });
  const page = await context.newPage();
  const loaded = new Map();
  context.on('response', (response) => {
    const path = new URL(response.url()).pathname;
    if (!response.ok() || !path.startsWith(prefix + 'builds/') || loaded.has(path)) return;
    loaded.set(path, response.body().then(fingerprint, (error) => ({ error: error.message })));
  });
  await page.goto(url);
  return { page, loaded };
}

async function run(page, backend, expected) {
  await page.locator('#file').setInputFiles({ name: 'deployment.pgm', mimeType: 'image/x-portable-graymap', buffer: pgm });
  await page.locator('#settings-drawer, #advanced').evaluateAll((controls) => {
    for (const control of controls) control.open = true;
  });
  await page.locator('#backend').selectOption(backend);
  await page.locator('#run:enabled').click();
  await page.waitForFunction(() => ['complete', 'failed'].includes(document.querySelector('#status').dataset.state));
  assert.equal(await page.locator('#status').getAttribute('data-state'), expected, await page.locator('#status').textContent());
  const [download] = await Promise.all([page.waitForEvent('download'), page.locator('#export-report').click()]);
  return JSON.parse(await readFile(await download.path(), 'utf8'));
}

function checkReport(report, build, backend, status) {
  assert.equal(report.status, status);
  assert.equal(report.backend, backend);
  assert.deepEqual(report.source, build.source);
  assert.deepEqual(report.artifact, build.artifacts[backend]);
  assert.deepEqual(report.assetBinding, { status: 'version_pinned', buildId: build.buildId, integrity: 'not_run' });
  if (status === 'passed') {
    assert.equal(report.samples.verified, 6);
    assert.equal(report.samples.maxError, 0);
  }
  return { status: report.status, backend, source: report.source, artifact: report.artifact, assetBinding: report.assetBinding, error: report.error };
}

async function loadedAssets({ loaded }, build) {
  const own = prefix + `builds/${build.buildId}/`;
  for (const path of loaded.keys()) assert.ok(path.startsWith(own), path);
  const observed = {};
  for (const [path, receipt] of loaded) {
    const name = path.slice(own.length);
    if (build.assets[name]) {
      observed[name] = await receipt;
      assert.deepEqual(observed[name], build.assets[name], name);
    }
  }
  for (const name of required) assert.ok(observed[name]?.sha256, `Missing loaded asset: ${name}`);
  return observed;
}

try {
  const a = await buildWorkbench(folder('A'));
  for (const name of [...Object.keys(a.assets), 'moon.mod']) {
    const path = name === 'web/conformance-manifest.json' ? 'tests/conformance/manifest.json' : name;
    const dest = new URL(path, folder('sourceB'));
    await mkdir(new URL('./', dest), { recursive: true });
    await copyFile(new URL(path, original), dest);
  }
  for (const name of required) {
    // Leave the A/B fixtures behaviorally equivalent while changing the actual
    // delivered bytes of all important assets. Wasm accepts a custom section.
    const marker = name.endsWith('.wasm') ? Buffer.of(0, 3, 1, 98, 0) : '\n/* deployment smoke B */\n';
    await appendFile(new URL(name, folder('sourceB')), marker);
  }
  const b = await buildWorkbench(folder('B'), folder('sourceB'));
  assert.notEqual(a.buildId, b.buildId);
  for (const name of required) assert.notEqual(a.assets[name].sha256, b.assets[name].sha256, name);
  const [routesA, routesB] = await Promise.all([routeTable(a, folder('A')), routeTable(b, folder('B'))]);
  current = routesA;
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}${prefix}`;
  const url = new URL('web/', origin).href;

  const executablePath = process.env.MOONJLS_CHROME;
  browser = await chromium.launch(executablePath ? { executablePath } : { channel: 'chrome' });
  const old = await openPage(url);
  const stale = await openPage(url);
  assert.ok(!requests.some((request) => request.path.endsWith('/sdk/worker.mjs')));
  current = routesB;
  retained = routesA;
  const workersAfterSwitch = requests.length;
  const reportsA = [];
  for (const backend of ['js', 'wasm-gc']) reportsA.push(checkReport(await run(old.page, backend, 'complete'), a, backend, 'passed'));
  const assetsA = await loadedAssets(old, a);
  assert.ok(requests.slice(workersAfterSwitch).some(({ path, status }) => status === 200 && path === prefix + `builds/${a.buildId}/sdk/worker.mjs`));
  assert.ok(!requests.slice(workersAfterSwitch).some(({ path }) => path.startsWith(prefix + `builds/${b.buildId}/`) || path.startsWith(prefix + 'sdk/')));

  retained = undefined;
  const removedRequestsStart = requests.length;
  const missing = checkReport(await run(stale.page, 'js', 'failed'), a, 'js', 'failed');
  const removedRequests = requests.slice(removedRequestsStart);
  assert.ok(removedRequests.some(({ path, status }) => status === 404 && path === prefix + `builds/${a.buildId}/sdk/worker.mjs`));
  assert.ok(removedRequests.every(({ path }) => path.startsWith(prefix + `builds/${a.buildId}/`)), JSON.stringify(removedRequests));

  const fresh = await openPage(url);
  const reportsB = [];
  for (const backend of ['js', 'wasm-gc']) reportsB.push(checkReport(await run(fresh.page, backend, 'complete'), b, backend, 'passed'));
  const assetsB = await loadedAssets(fresh, b);
  // Simulate a misplaced manifest independently of the immutable module graph.
  const manifestA = `builds/${a.buildId}/web/build-info.json`;
  current = new Map(routesA).set(manifestA, routesB.get(`builds/${b.buildId}/web/build-info.json`));
  const mislabeled = await openPage(url);
  const unverified = await run(mislabeled.page, 'js', 'complete');
  assert.equal(unverified.status, 'passed');
  assert.equal(unverified.source, null);
  assert.equal(unverified.artifact, null);
  assert.deepEqual(unverified.assetBinding, { status: 'metadata_unavailable', buildId: a.buildId, integrity: 'not_run' });

  const receipt = {
    status: 'passed', browser: browser.version(), node: process.version,
    retainedA: { buildId: a.buildId, reports: reportsA, browserResponses: assetsA },
    removedA: { report: missing, requests: removedRequests },
    freshB: { buildId: b.buildId, reports: reportsB, browserResponses: assetsB },
    misplacedManifest: { status: unverified.status, assetBinding: unverified.assetBinding, source: null, artifact: null },
  };
  const output = process.env.MOONJLS_DEPLOYMENT_RECEIPT;
  if (output) {
    await mkdir(dirname(output), { recursive: true });
    await writeFile(output, JSON.stringify(receipt, null, 2) + '\n');
  }
  console.log(JSON.stringify(receipt));
} finally {
  try {
    await browser?.close();
    if (server.listening) await new Promise((resolve) => server.close(resolve));
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
