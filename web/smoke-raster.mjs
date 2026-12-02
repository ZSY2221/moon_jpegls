import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { chromium } from 'playwright-core';

const base = new URL(process.env.MOONJLS_WEB_URL ?? 'http://127.0.0.1:8000/');
if (!base.pathname.endsWith('/')) base.pathname += '/';
const output = process.env.MOONJLS_RASTER_RECEIPTS;
if (output) await mkdir(output, { recursive: true });
const launch = process.env.MOONJLS_CHROME
  ? { executablePath: process.env.MOONJLS_CHROME } : { channel: 'chrome' };
const browser = await chromium.launch(launch);
const page = await browser.newPage({ acceptDownloads: true, viewport: { width: 1440, height: 960 } });
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const hex = (value) => Buffer.from(value, 'hex');
const receipt = { browser: browser.version(), raster: [], lily: [], compatibility: [] };
const assetRequests = new Set();
page.on('response', (response) => {
  const url = new URL(response.url());
  if (response.ok() && /\/sdk\/generated\/core\.(wasm|mjs)$/.test(url.pathname)) assetRequests.add(url.pathname);
});
const png = process.env.MOONJLS_RASTER_RECEIPTS;
const e = (id) => page.locator('#' + id);
const name = (id) => e(id).textContent();
const setInput = (id, filename, bytes) => e(id).setInputFiles({
  name: filename, buffer: bytes, mimeType: 'application/octet-stream',
});
async function ready() {
  await page.waitForFunction(() => !document.querySelector('#run').disabled);
}
async function run(expected = 'complete') {
  await ready();
  await e('run').click();
  await page.waitForFunction(() => ['complete', 'failed', 'cancelled'].includes(document.querySelector('#status').dataset.state),
    null, { timeout: 90_000 });
  assert.equal(await e('status').getAttribute('data-state'), expected, await name('status'));
}
async function download(id, stem) {
  const [file] = await Promise.all([page.waitForEvent('download'), e(id).click()]);
  const path = await file.path();
  const data = await readFile(path);
  if (output) await cp(path, join(output, stem), { force: false, errorOnExist: true });
  return data;
}
async function openAdvanced() {
  for (const id of ['settings-drawer', 'advanced']) {
    await e(id).evaluate((element) => { element.open = true; });
  }
}
function pgmVector() {
  const content = Buffer.alloc(5 * 6 * 2);
  for (let i = 0; i < 30; i++) content.writeUInt16BE((i * 2317 + (i % 3) * 411) % 65536, 2 * i);
  return Buffer.concat([Buffer.from('P5\n5 6\n65535\n'), content]);
}
const nasa = process.env.MOONJLS_NASA_PGM ? await readFile(resolve(process.env.MOONJLS_NASA_PGM)) : null;
const custom = process.env.MOONJLS_CUSTOM_PGM ? await readFile(resolve(process.env.MOONJLS_CUSTOM_PGM)) : pgmVector();

try {
  const workbench = new URL('web/', base);
  await page.goto(workbench.href);
  const info = await page.request.get(new URL('build-info.json', workbench).href);
  assert.equal(info.status(), 200);
  receipt.build = await info.json();
  const configurations = [
    { id: 'custom-lossless', backend: 'js', input: custom, epsilon: '0', near: 0, scale: '-0.25', unit: 'count' },
    { id: 'custom-near', backend: 'wasm-gc', input: custom, epsilon: '0.74999999999999', near: 2, scale: '-0.25', unit: 'count' },
    ...(nasa ? [
      { id: 'nasa-lossless', backend: 'js', input: nasa, epsilon: '0', near: 0, scale: '0.5', unit: 'm' },
      { id: 'nasa-near', backend: 'wasm-gc', input: nasa, epsilon: '1.5', near: 3, scale: '0.5', unit: 'm' },
    ] : []),
  ];
  for (const item of configurations) {
    await setInput('file', item.id + '.pgm', item.input);
    await ready();
    await openAdvanced();
    await e('backend').selectOption(item.backend);
    await e('budget-enabled').check();
    if (item.unit !== 'm') {
      await e('budget-scale').fill(item.scale);
      await e('budget-offset').fill('12.5');
      await e('budget-unit').fill(item.unit);
    }
    await e('budget-epsilon').fill(item.epsilon);
    await run();
    const sidecarBytes = await download('export-sidecar', item.id + '.raster.json');
    const bytes = await download('download', item.id + '.jls');
    const report = JSON.parse(await download('export-report', item.id + '.verification.json'));
    const sidecar = JSON.parse(sidecarBytes);
    assert.equal(sidecar.codec.near, item.near);
    assert.equal(sidecar.calibration.source, item.unit === 'm' ? 'nasa_fixture' : 'user_declared');
    assert.equal(sidecar.calibration.scale, item.scale);
    assert.equal(sidecar.calibration.unit, item.unit);
    assert.equal(sidecar.calibration.epsilon, item.epsilon);
    assert.equal(sidecar.original.sha256, hash(item.input));
    assert.equal(sidecar.codestream.sha256, hash(bytes));
    assert.equal(report.rasterExchange.sidecar.sha256, hash(sidecarBytes));
    assert.equal(report.frame.near, item.near);
    assert.equal(report.samples.verified, sidecar.raster.width * sidecar.raster.height);
    assert.equal(report.reference.status, 'not_run');
    assert.match(await name('physical-budget-value'), new RegExp('NEAR ' + item.near));
    if (output && (item.id === 'custom-near' || item.id === 'nasa-near')) {
      await page.screenshot({ path: join(output, item.id + '.png'), fullPage: true });
    }
    receipt.raster.push({ id: item.id, backend: item.backend, near: item.near, verified: report.samples.verified,
      unit: item.unit, physical: report.rasterExchange.physical, sha256: sidecar.codestream.sha256 });
  }

  for (const [width, backend] of [[1440, 'wasm-gc'], [390, 'js']]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 960 });
    await page.goto(workbench.href);
    await page.waitForFunction(() => document.querySelector('#header-revision').textContent !== '—');
    assert.equal(await name('header-revision'), `${receipt.build.packageVersion} · ${receipt.build.source.revision.slice(0, 8)}`);
    await e('sample-lily-budget').focus();
    await page.keyboard.press('Enter');
    await ready();
    assert.equal(await name('source-name'), 'lily-budget.pgm');
    assert.match(await name('source-spec'), /144×111 · 0–4095/);
    const runButton = await e('run').boundingBox();
    assert.ok(runButton.y + runButton.height <= (width === 390 ? 844 : 960));
    await openAdvanced();
    assert.match(await name('budget-hint'), /Buffered exchange allows 4 MiB per file.*Stream to a file allows 128 MiB/);
    const fixedSource = 'https://github.com/ZSY2221/moon_jpegls/blob/fbc9d9554b6f66dd133f29508513e9ffb60c3f3e';
    assert.equal(await e('large-raster-guide').getAttribute('href'), `${fixedSource}/examples/raster-stream/README.md`);
    const resourceSummary = e('resource-details').locator('summary');
    await resourceSummary.focus();
    await page.keyboard.press('Enter');
    assert.ok(await e('native-resource-help').isVisible());
    assert.match(await name('native-resource-help'), /bounded read-ahead.*explicit spool policy bounds RAM.*default sequential path retains the whole planar input.*bounded disk staging/);
    assert.equal(await e('native-resource-evidence').getAttribute('href'), 'https://github.com/ZSY2221/moon_jpegls/blob/ff5fcde1bc6793e91666a8451ca0ca39c2178584/reports/overnight-20261201/G1.md');
    if (width === 390) {
      await e('language').selectOption('zh');
      assert.match(await name('budget-hint'), /缓冲交换单文件上限 4 MiB.*流式交换上限 128 MiB/);
      assert.match(await name('large-raster-guide'), /大文件栅格交换/);
      assert.match(await name('native-resource-help'), /有界预读.*显式使用磁盘暂存来限制 RAM.*默认顺序路径保留整份.*磁盘暂存/);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await e('language').selectOption('en');
    }
    await resourceSummary.focus();
    await page.keyboard.press('Enter');
    await e('backend').selectOption(backend);
    await e('point-transform').fill('1');
    await e('point-transform').dispatchEvent('change');
    assert.equal(await e('budget-enabled').isDisabled(), true);
    assert.match(await name('budget-unavailable'), /Pt to 0/);
    await e('point-transform').fill('0');
    await e('point-transform').dispatchEvent('change');
    assert.equal(await e('budget-enabled').isEnabled(), true);
    await run();
    assert.equal(await name('budget-result-epsilon'), '0.74999999999999 count');
    assert.equal(await name('budget-result-near'), '2');
    assert.equal(await name('budget-result-bound'), '0.5 count');
    assert.equal(await name('budget-result-measured'), '0.5 count');
    assert.match(await name('budget-result-source'), /^user_declared/);
    assert.ok(await e('physical-budget').isHidden(), 'Lily must not carry the NASA link');
    await e('raster-archive').locator('summary').focus();
    await page.keyboard.press('Enter');
    assert.equal(await e('raster-archive').getAttribute('open'), '');
    const stem = `lily-${width}`;
    const coded = await download('download', stem + '.jls');
    const sidecar = await download('export-sidecar', stem + '.raster.json');
    const reportBytes = await download('export-report', stem + '.verification.json');
    const original = await download('export-original', stem + '.pgm');
    const report = JSON.parse(reportBytes);
    assert.equal(report.samples.verified, 15984);
    assert.equal(report.samples.maxError, 2);
    assert.equal(report.reference.status, 'not_run');
    assert.equal(report.assetBinding.status, 'version_pinned');
    assert.match(await name('archive-status'), new RegExp(report.runId));
    assert.match(await name('restore-command'), /--jls 'lily-budget.jls' --sidecar 'lily-budget.raster.json'/);
    assert.match(await name('restore-command'), /--original 'lily-budget.pgm'/);
    const manifestList = await e('archive-files').locator('li').allTextContents();
    for (const [index, data] of [coded, sidecar, reportBytes].entries()) {
      assert.ok(manifestList[index].includes(hash(data)));
      assert.ok(manifestList[index].includes(`${data.length.toLocaleString('en')} B`));
    }
    assert.equal(hash(original), '271fa8824d3777d346dd9b40c1d70827314fb7d36c63593f6c467d18b0678dfe');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    if (output) await page.screenshot({ path: join(output, stem + '.png'), fullPage: true });
    receipt.lily.push({ width, backend, runId: report.runId, verified: report.samples.verified,
      physical: report.rasterExchange.physical, sha256: { jls: hash(coded), sidecar: hash(sidecar), report: hash(reportBytes), original: hash(original) } });
  }
  await page.setViewportSize({ width: 1440, height: 960 });

  // Hold the first archive digest while cancelling a real codec job.
  // Header and row reads use Blob slices, so the gate only affects finalization.
  await page.evaluate(() => {
    const read = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = async function (...args) {
      if (this instanceof File && this.name === 'budget-failed.pgm') throw new Error('test archive read failure');
      if (this instanceof File && this.name === 'budget-cancel.pgm' && !window.releaseOldArchive) {
        await new Promise((resolve) => { window.releaseOldArchive = resolve; });
      }
      return read.apply(this, args);
    };
  });
  await setInput('file', 'budget-failed.pgm', custom);
  await ready();
  await openAdvanced();
  await e('budget-enabled').check();
  await e('budget-epsilon').fill('0');
  await run('failed');
  assert.match(await name('status'), /SHA-256/);
  assert.equal(await e('export-sidecar').isHidden(), true);
  assert.equal(await e('archive-status').isHidden(), true);
  assert.equal(await e('raster-archive').isHidden(), true);
  await setInput('file', 'budget-cancel.pgm', custom);
  await ready();
  await e('run').click();
  await page.waitForFunction(() => typeof window.releaseOldArchive === 'function');
  await e('cancel').click();
  assert.equal(await e('status').getAttribute('data-state'), 'cancelled');
  assert.equal(await e('export-sidecar').isHidden(), true);
  const cancelled = JSON.parse(await download('export-report', 'cancelled.verification.json'));
  await setInput('file', 'budget-restart.pgm', custom);
  await run();
  const restarted = JSON.parse(await download('export-report', 'restarted.verification.json'));
  assert.equal(restarted.status, 'passed');
  assert.notEqual(restarted.runId, cancelled.runId);
  assert.equal(restarted.input.name, 'budget-restart.pgm');
  const jls = await download('download', 'restarted.jls');
  const sidecar = JSON.parse(await download('export-sidecar', 'restarted.raster.json'));
  assert.equal(sidecar.codestream.sha256, hash(jls));
  await page.evaluate(() => window.releaseOldArchive());
  await page.waitForFunction(() => document.querySelector('#status').dataset.state === 'complete');
  assert.equal(await e('download').getAttribute('download'), 'budget-restart.jls');
  receipt.lifecycle = { outputFailure: 'passed', cancelAndImmediateRestart: 'passed' };

  // Annex H.4.5 indices and table from the repository's C.3 regression.
  const embedded = hex('ffd8fff7000b020004000301011100fff80011020503ffffffff000000ff000000ffffda0008010105000000db95f0ffd9');
  const c4 = Buffer.concat([hex('ffd8'), embedded.subarray(15, 34), hex('ffd9')]);
  const image = Buffer.concat([embedded.subarray(0, 15), embedded.subarray(34)]);
  const entries = ['ffffff', 'ff0000', '00ff00', '0000ff'];
  const expected = hex([0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3, 3].map((index) => entries[index]).join(''));
  for (const backend of ['js', 'wasm-gc']) {
    await setInput('file', 'annex-h-abbreviated.jls', image);
    await ready();
    await openAdvanced();
    await e('backend').selectOption(backend);
    await e('decode-sample-format').selectOption('opaque');
    await e('clear-table').click();
    await run('failed');
    assert.match(await name('status'), /table|mapping/i);
    const missingTable = await name('status');
    await setInput('decode-table', 'annex-h-tables.jls', c4);
    await run();
    assert.match(await name('decode-table-status'), /Loaded/);
    const mapped = await download('download', 'external-table-' + backend + '.raw');
    assert.deepEqual(mapped, expected);
    assert.match(await name('opaque-summary'), /3 bytes per entry/);
    receipt.compatibility.push({ backend, missingTable, restoredBytes: mapped.length, sha256: hash(mapped) });
  }
  await e('clear-table').click();
  await e('decode-sample-format').selectOption('u16');
  await page.evaluate(() => {
    window.observedDnl = [];
    const stage = document.getElementById('deferred-stage');
    new MutationObserver(() => {
      if (!stage.hidden && !window.observedDnl.includes(stage.textContent)) window.observedDnl.push(stage.textContent);
    }).observe(stage, { attributes: true, childList: true, characterData: true, subtree: true });
  });
  await openAdvanced();
  await e('chunk').fill('1');
  const dnl = hex('ffd8fff7000b020000000401011100ffda0008010100000000a780ffdc00040001ffd9');
  await setInput('file', 'deferred-height.jls', dnl);
  await run();
  const stages = await page.evaluate(() => window.observedDnl);
  assert.deepEqual(stages, ['Waiting for height', 'Caching the first scan before row delivery',
    'Replaying the first scan with resolved height']);
  const dnlPgm = await download('download', 'dnl.pgm');
  assert.deepEqual([...dnlPgm.subarray(-4)], [0, 3, 1, 2]);
  assert.match(await name('frame'), /4 × 1/);
  receipt.deferred = { stages, sha256: hash(dnlPgm), width: 4, height: 1 };

  assert.deepEqual(errors, []);
  receipt.assets = [...assetRequests].sort();
  assert.equal(receipt.assets.length, 2);
  receipt.status = 'passed';
} catch (error) {
  receipt.status = 'failed';
  receipt.error = error.stack;
  if (output) await page.screenshot({ path: join(output, 'failure.png'), fullPage: true }).catch(() => {});
  throw error;
} finally {
  if (output) await writeFile(join(output, 'browser-receipt.json'), JSON.stringify(receipt, null, 2) + '\n');
  await browser.close();
}
console.log(JSON.stringify(receipt));
