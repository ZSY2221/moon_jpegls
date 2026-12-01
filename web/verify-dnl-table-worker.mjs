import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { dnlTableFixtures, verifyDnlTableWorker } from '../scripts/dnl_table_worker_probe.mjs';

const base = new URL(process.env.MOONJLS_WEB_URL ?? 'http://127.0.0.1:8000/');
if (!base.pathname.endsWith('/')) base.pathname += '/';
const launch = process.env.MOONJLS_CHROME
  ? { executablePath: process.env.MOONJLS_CHROME } : { channel: 'chrome' };
const browser = await chromium.launch(launch);
const fixtureHash = (hex) => createHash('sha256').update(Buffer.from(hex, 'hex')).digest('hex');
const { tableHex, workerHex } = dnlTableFixtures;
const receipt = {
  runtime: 'Chrome Web Worker', chromeVersion: browser.version(),
  tableSha256: fixtureHash(tableHex), wireSha256: fixtureHash(workerHex), runs: [],
};
try {
  const page = await browser.newPage();
  const errors = [];
  const workers = [];
  page.on('worker', (worker) => workers.push(worker.url()));
  page.on('pageerror', (error) => errors.push(error.message));
  const infoUrl = new URL('web/build-info.json', base);
  const info = await page.goto(infoUrl.href);
  assert.ok(info.ok(), `Could not load ${infoUrl.href}`);
  receipt.build = await info.json();
  const assetsBase = receipt.build.buildId ? new URL(`builds/${receipt.build.buildId}/`, base) : base;
  const assetPaths = [
    'sdk/index.mjs', 'sdk/worker-client.mjs', 'sdk/worker.mjs',
    'sdk/generated/core.mjs', 'sdk/generated/core.wasm',
  ];
  receipt.assetSha256 = Object.fromEntries(await Promise.all(assetPaths.map(async (path) => {
    const response = await page.request.get(new URL(path, assetsBase).href);
    assert.ok(response.ok(), `Could not load ${path}`);
    const digest = createHash('sha256').update(await response.body()).digest('hex');
    if (receipt.build.assets) assert.equal(digest, receipt.build.assets[path].sha256, path);
    return [path, digest];
  })));
  const clientUrl = new URL('sdk/worker-client.mjs', assetsBase).href;
  for (const backend of ['js', 'wasm-gc']) {
    for (const chunk of [1, 7, 4096]) {
      receipt.runs.push(await page.evaluate(verifyDnlTableWorker, { backend, chunk, clientUrl, tableHex, workerHex }));
    }
  }
  const workerPath = new URL('sdk/worker.mjs', assetsBase).pathname;
  assert.equal(workers.length, 3 * receipt.runs.length, 'expected separate Chrome Workers for cancellation, restart and sink failure');
  assert.ok(workers.every(url => new URL(url).pathname === workerPath));
  receipt.workerInstances = workers.length;
  assert.deepEqual(errors, []);
  const json = JSON.stringify(receipt, null, 2) + '\n';
  if (process.env.MOONJLS_DNL_CHROME_RECEIPT) await writeFile(process.env.MOONJLS_DNL_CHROME_RECEIPT, json);
  console.log(json.trimEnd());
} finally {
  await browser.close();
}
