import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, open, readFile, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { platform, release } from 'node:os';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright-core';
import { serveWorkbench } from './smoke-serve.mjs';

const { values } = parseArgs({ options: {
  baseline: { type: 'string' }, candidate: { type: 'string' }, output: { type: 'string' },
  pairs: { type: 'string', default: '6' }, height: { type: 'string', default: '1536' },
} });
assert(values.baseline && values.output, 'Provide --baseline SOURCE --output NEW_DIR and optionally --candidate SOURCE');
const pairs = Number(values.pairs);
const width = 512;
const height = Number(values.height);
assert(Number.isInteger(pairs) && pairs >= 1 && pairs <= 12);
assert(Number.isInteger(height) && height >= 16 && height <= 3072, 'Keep fixture within buffered exchange');
const output = resolve(values.output);
await mkdir(output);
const fixture = join(output, 'relay.pgm');
const input = await open(fixture, 'wx');
try {
  await input.write(`P5\n${width} ${height}\n65535\n`);
  const row = Buffer.alloc(width * 2);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) row.writeUInt16BE((x * 173 + y * 47 + ((x ^ y) & 255) * 17) & 65535, x * 2);
    await input.write(row);
  }
} finally { await input.close(); }

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const inputSha256 = sha(await readFile(fixture));
const receipt = { environment: { platform: platform(), release: release(), node: process.version },
  fixture: { width, height, inputSha256 }, assets: {}, probes: [], timing: [] };

function observeTransfers() {
  const origin = new WeakSet();
  const workers = new WeakMap();
  const stats = { outputBytes: 0, outputChunks: 0, directBytes: 0, directChunks: 0, copiedBytes: 0, copiedChunks: 0,
    detachedBytes: 0, peakOutputChunkBytes: 0, terminal: {} };
  const Worker = globalThis.Worker;
  globalThis.Worker = class extends Worker {
    constructor(...args) {
      super(...args);
      this.addEventListener('message', ({ data }) => {
        const mode = workers.get(this);
        if (mode === 'encode' && data.type === 'bytes') {
          origin.add(data.chunk.buffer);
          stats.outputBytes += data.chunk.byteLength;
          stats.outputChunks++;
          stats.peakOutputChunkBytes = Math.max(stats.peakOutputChunkBytes, data.chunk.byteLength);
        } else if (mode && data.type === 'done') {
          const { inputQueueBytes, outputQueueBytes, inputPeakBytes, outputPeakBytes } = data.stats;
          stats.terminal[mode] = { inputQueueBytes, outputQueueBytes, inputPeakBytes, outputPeakBytes };
        }
      });
    }
    postMessage(data, ...rest) {
      if (data.type === 'start') workers.set(this, data.mode);
      const chunk = workers.get(this) === 'decode' && data.type === 'input' ? data.chunk : null;
      if (!chunk) return super.postMessage(data, ...rest);
      const buffer = chunk.buffer;
      const length = chunk.byteLength;
      const kind = origin.has(buffer) ? 'direct' : 'copied';
      stats[`${kind}Bytes`] += length;
      stats[`${kind}Chunks`]++;
      super.postMessage(data, ...rest);
      if (buffer.byteLength === 0) stats.detachedBytes += length;
    }
  };
  globalThis.relayTransferProbe = stats;
}

const contextSettings = { acceptDownloads: true, viewport: { width: 1440, height: 900 } };
const servers = {};
let browser;
let reference;
try {
  for (const name of ['baseline', 'candidate']) {
    if (!values[name]) continue;
    const root = pathToFileURL(resolve(values[name]) + sep);
    servers[name] = await serveWorkbench(join(output, name), undefined, root);
    receipt.assets[name] = servers[name].build.assets;
  }
  if (values.candidate) {
    for (const [path, asset] of Object.entries(receipt.assets.baseline)) {
      if (['web/app.mjs', 'web/transport.mjs'].includes(path)) continue;
      assert.deepEqual(receipt.assets.candidate[path], asset, `Unexpected A/B difference in ${path}`);
    }
  }
  const executablePath = process.env.MOONJLS_CHROME;
  browser = await chromium.launch(executablePath ? { executablePath } : { channel: 'chrome' });
  receipt.environment.chrome = browser.version();

  async function run(variant, backend, probe) {
    const context = await browser.newContext(contextSettings);
    try {
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', error => errors.push(error.message));
      if (probe) await page.addInitScript(observeTransfers);
      const e = id => page.locator(`#${id}`);
      await page.goto(servers[variant].url);
      await e('file').setInputFiles(fixture);
      await page.locator('#run:enabled').waitFor();
      await page.locator('#settings-drawer, #advanced').evaluateAll(nodes => nodes.forEach(node => { node.open = true; }));
      await e('backend').selectOption(backend);
      await e('sink').selectOption('buffered');
      await e('chunk').fill('32768');
      await e('budget-enabled').check();
      await e('budget-scale').fill('-0.25');
      await e('budget-offset').fill('12.5');
      await e('budget-unit').fill('count');
      await e('budget-epsilon').fill('0.74999999999999');
      await page.evaluate(() => document.querySelector('#run').addEventListener('click', () => {
        const start = performance.now();
        const label = document.querySelector('#status');
        const observer = new MutationObserver(() => {
          if (label.dataset.state === 'complete') {
            globalThis.relayUiElapsed = performance.now() - start;
            observer.disconnect();
          }
        });
        observer.observe(label, { attributes: true, attributeFilter: ['data-state'] });
      }, { once: true, capture: true }));
      await e('run').click();
      await page.waitForFunction(() => ['complete', 'failed', 'cancelled'].includes(document.querySelector('#status').dataset.state));
      assert.equal(await e('status').getAttribute('data-state'), 'complete', await e('status').textContent());
      const uiElapsedMs = await page.evaluate(() => globalThis.relayUiElapsed);
      const firstCanvas = await e('first-canvas').textContent();
      const download = async id => {
        const [file] = await Promise.all([page.waitForEvent('download'), e(id).click()]);
        return readFile(await file.path());
      };
      const full = JSON.parse(await download('export-report'));
      const sidecar = await download('export-sidecar');
      const jls = await download('download');
      const meta = JSON.parse(sidecar);
      assert.deepEqual(errors, []);
      assert.equal(full.status, 'passed');
      assert.equal(full.samples.verified, width * height);
      assert.equal(full.stream.strictEoi, true);
      assert.equal(meta.original.sha256, inputSha256);
      assert.equal(meta.codestream.sha256, sha(jls));
      assert.equal(full.output.sha256, meta.codestream.sha256);
      assert.equal(full.rasterExchange.sidecar.sha256, sha(sidecar));
      assert.equal(full.frame.near, 2);
      assert.ok(Number.isFinite(uiElapsedMs) && uiElapsedMs > 0 && full.timing.elapsedMs > 0);
      const actual = { wire: meta.codestream, sidecarSha256: sha(sidecar), reconstruction: meta.reconstruction, samples: full.samples };
      reference ??= actual;
      assert.deepEqual(actual, reference);
      receipt.output = reference;
      if (!probe) return { variant, backend, uiElapsedMs, pipelineElapsedMs: full.timing.elapsedMs,
        firstRowMs: full.stream.firstRowMs, firstCanvas };
      const stats = await page.evaluate(() => globalThis.relayTransferProbe);
      assert.equal(stats.outputBytes, jls.byteLength);
      assert.equal(stats.outputBytes, stats.directBytes + stats.copiedBytes);
      assert.equal(stats.outputBytes, stats.detachedBytes);
      assert.equal(stats.peakOutputChunkBytes <= 32768, true);
      assert.equal(variant === 'baseline' ? stats.directBytes : stats.copiedBytes, 0);
      assert.deepEqual(Object.keys(stats.terminal).sort(), ['decode', 'encode']);
      for (const end of Object.values(stats.terminal)) {
        assert.equal(end.outputQueueBytes, 0);
        assert.equal(end.inputQueueBytes, 0);
      }
      return { variant, backend, ...stats };
    } finally { await context.close(); }
  }

  for (const backend of ['wasm-gc', 'js']) {
    for (const variant of Object.keys(servers)) receipt.probes.push(await run(variant, backend, true));
    if (!values.candidate) continue;
    for (let index = 0; index < pairs; index++) {
      const order = index % 2 ? ['candidate', 'baseline'] : ['baseline', 'candidate'];
      for (const variant of order) receipt.timing.push({ pair: index + 1, ...await run(variant, backend, false) });
    }
  }
  receipt.status = 'passed';
} catch (error) {
  receipt.status = 'failed';
  receipt.error = error.stack;
  throw error;
} finally {
  await browser?.close();
  for (const server of Object.values(servers)) server.close();
  await writeFile(join(output, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
}
