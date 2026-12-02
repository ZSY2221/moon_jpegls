import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { mkdir, open, readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { serveWorkbench } from './smoke-serve.mjs';

const receiptPath = resolve(process.env.MOONJLS_FILE_EXCHANGE_DIR ?? 'web/.evidence/file-exchange');
await mkdir(dirname(receiptPath), { recursive: true });
await mkdir(receiptPath);
const input = join(receiptPath, 'synthetic-pgm.pgm');
const small = join(receiptPath, 'small.pgm');
const large = process.env.MOONJLS_FILE_EXCHANGE_SMALL !== '1';
const [width, height] = large ? [1536, 1500] : [160, 112];
const sha = data => createHash('sha256').update(data).digest('hex');
async function fileSha(path) {
  const digest = createHash('sha256');
  for await (const bytes of createReadStream(path)) digest.update(bytes);
  return digest.digest('hex');
}
const source = await open(input, 'wx');
try {
  await source.write(`P5\n# synthetic deterministic file exchange\n${width} ${height}\n65535\n`);
  const row = Buffer.alloc(width * 2);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) row.writeUInt16BE((x * 173 + y * 47 + ((x ^ y) & 255) * 17) & 65535, x * 2);
    await source.write(row);
  }
} finally {
  await source.close();
}
const tiny = Buffer.alloc(128);
for (let i = 0; i < 64; i++) tiny.writeUInt16BE(i * 811, i * 2);
await writeFile(small, Buffer.concat([Buffer.from('P5\n8 8\n65535\n'), tiny]), { flag: 'wx' });

const executablePath = process.env.MOONJLS_CHROME;
const browser = await chromium.launch(executablePath ? { executablePath } : { channel: 'chrome' });
const server = process.env.MOONJLS_WEB_URL ? null : await serveWorkbench(receiptPath);
const workbench = server?.url ?? new URL('/web/', process.env.MOONJLS_WEB_URL).href;
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
const receipt = { browser: browser.version(), width, height, large, source: 'deterministic uint16 PGM',
  systemPicker: 'not_run', method: 'real Chrome and codec with injected picker/writable backed by an actual disk file', outcomes: [] };
const saved = join(receiptPath, 'chosen-sensor-raster.jls');
const file = await open(saved, 'wx');
let accepted = 0;
let maxWrite = 0;
let closed = false;
try {
  await page.exposeFunction('acceptFileBytes', async (bytes) => {
    const chunk = Buffer.from(bytes);
    accepted += chunk.byteLength;
    maxWrite = Math.max(maxWrite, chunk.byteLength);
    assert.equal((await file.write(chunk)).bytesWritten, chunk.byteLength);
  });
  await page.exposeFunction('closeDiskFile', async () => {
    await file.sync();
    await file.close();
    closed = true;
  });
  await page.addInitScript(() => {
    const read = Blob.prototype.arrayBuffer;
    Blob.prototype.arrayBuffer = function (...args) {
      if (this.size > 1024 * 1024) throw new Error('Whole raster Blob read detected');
      return read.apply(this, args);
    };
    window.exchangeMode = 'record';
    window.activation = [];
    globalThis.showSaveFilePicker = async (options) => {
      window.activation.push({ active: navigator.userActivation.isActive, suggestedName: options.suggestedName });
      const mode = window.exchangeMode;
      if (mode === 'deny') throw new DOMException('injected permission rejection', 'NotAllowedError');
      if (mode === 'cancel-picker') throw new DOMException('injected picker cancellation', 'AbortError');
      return { name: 'chosen-sensor-raster.jls', async createWritable() {
        let first = true;
        return {
          async write(bytes) {
            if (mode === 'write-failure') throw new Error('injected write failure');
            if (mode === 'record' && first) {
              first = false;
              const size = bytes.byteLength;
              window.heldWriteBuffer = bytes.buffer;
              await new Promise(resolve => { window.releaseWrite = resolve; });
              if (bytes.byteLength !== size) throw new Error('Write buffer detached before the sink acknowledged it');
            }
            if (mode === 'record') await window.acceptFileBytes([...bytes]);
          },
          async close() {
            if (mode === 'close-failure') throw new Error('injected close failure');
            if (mode === 'record') {
              await new Promise(resolve => { window.releaseClose = resolve; });
              await window.closeDiskFile();
            }
            if (mode === 'hold-close') {
              await new Promise(resolve => { window.releaseCancelledClose = resolve; });
              window.cancelledCloseReleased = true;
            }
          },
          async abort() { window.writerAborted = true; },
        };
      } };
    };
  });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const e = id => page.locator(`#${id}`);
  const wait = () => page.waitForFunction(() => ['complete', 'failed', 'cancelled'].includes(document.querySelector('#status').dataset.state));
  async function choose(path, mode) {
    await page.evaluate(value => { window.exchangeMode = value; window.writerAborted = false; }, mode);
    await e('file').setInputFiles(path);
    await e('run:enabled').waitFor();
    await page.locator('#settings-drawer, #advanced').evaluateAll(nodes => nodes.forEach(node => { node.open = true; }));
    await e('sink').selectOption('file');
    await e('backend').selectOption('wasm-gc');
    await e('budget-enabled').check();
    await e('budget-scale').fill('-0.25');
    await e('budget-offset').fill('12.5');
    await e('budget-unit').fill('count');
    await e('budget-epsilon').fill('0.74999999999999');
  }
  async function download(id) {
    const [transfer] = await Promise.all([page.waitForEvent('download'), e(id).click()]);
    const bytes = await readFile(await transfer.path());
    const filename = transfer.suggestedFilename();
    await writeFile(join(receiptPath, filename), bytes, { flag: 'wx' });
    return { filename, bytes, decoded: JSON.parse(bytes) };
  }
  await page.goto(workbench);
  await choose(input, 'record');
  await e('run').click();
  await page.waitForFunction(() => typeof window.releaseWrite === 'function');
  assert.equal(accepted, 0);
  assert.ok(await page.evaluate(() => window.heldWriteBuffer.byteLength > 0));
  assert.equal(await e('export-sidecar').isHidden(), true);
  await page.evaluate(() => window.releaseWrite());
  await page.waitForFunction(() => typeof window.releaseClose === 'function', null, { timeout: 60_000 });
  assert.equal(await page.evaluate(() => window.heldWriteBuffer.byteLength), 0);
  assert.equal(await e('export-sidecar').isHidden(), true);
  assert.ok(accepted > 0 && !closed);
  await page.evaluate(() => window.releaseClose());
  await wait();
  assert.equal(await e('status').getAttribute('data-state'), 'complete', await e('status').textContent());
  assert.equal(await e('download').isHidden(), true);
  const sidecar = await download('export-sidecar');
  const report = await download('export-report');
  await e('raster-archive').locator('summary').click();
  const command = await e('restore-command').textContent();
  assert.match(command, /exchange\.py restore[\s\S]*chosen-sensor-raster\.jls/);
  const { original, codestream, reconstruction, codec } = sidecar.decoded;
  assert.ok(!large || original.bytes > 4 * 1024 ** 2);
  assert.equal(reconstruction.bytes, width * height * 2);
  assert.equal(original.sha256, await fileSha(input));
  assert.equal(codestream.sha256, await fileSha(saved));
  assert.equal(codestream.bytes, accepted);
  assert.equal(codec.near, 2);
  assert.equal(report.decoded.output.name, 'chosen-sensor-raster.jls');
  assert.equal(report.decoded.rasterExchange.sidecar.sha256, sha(sidecar.bytes));
  assert.equal(report.decoded.rasterExchange.savedFileReadback, 'not_run');
  assert.equal(report.decoded.rasterExchange.hostCaptureBytes, width * 2);
  assert.equal(report.decoded.samples.verified, width * height);
  receipt.success = { original, codestream, reconstruction, maxWrite, sidecar: sidecar.filename, report: report.filename,
    backpressure: 'passed', firstWriteBufferTransferredAfterAcknowledgement: true,
    archiveWaitedForClose: true, physical: report.decoded.rasterExchange.physical };

  for (const [mode, status] of [['deny', 'failed'], ['cancel-picker', 'cancelled'], ['write-failure', 'failed'], ['close-failure', 'failed']]) {
    await choose(small, mode);
    await e('run').click();
    await wait();
    assert.equal(await e('status').getAttribute('data-state'), status, await e('status').textContent());
    assert.equal(await e('export-sidecar').isHidden(), true);
    assert.equal(await e('raster-archive').isHidden(), true);
    if (mode.endsWith('failure')) await page.waitForFunction(() => window.writerAborted === true);
    receipt.outcomes.push({ mode, status, archiveWithheld: true });
  }
  await choose(small, 'hold-close');
  await e('run').click();
  await page.waitForFunction(() => typeof window.releaseCancelledClose === 'function');
  await e('cancel').click();
  assert.equal(await e('status').getAttribute('data-state'), 'cancelled');
  assert.equal(await e('export-sidecar').isHidden(), true);
  await choose(small, 'discard');
  await e('run').click();
  await wait();
  assert.equal(await e('status').getAttribute('data-state'), 'complete');
  const nextArchive = await e('archive-status').textContent();
  await page.evaluate(() => window.releaseCancelledClose());
  await page.waitForFunction(() => window.cancelledCloseReleased === true);
  assert.equal(await e('archive-status').textContent(), nextArchive);
  receipt.retry = 'passed';
  receipt.cancelDuringClose = { status: 'passed', ownArchiveSuppressed: true, nextRunArchiveRetained: true };
  receipt.pickerActivations = await page.evaluate(() => window.activation);
  assert.ok(receipt.pickerActivations.length > 4 && receipt.pickerActivations.every(event => event.active));
  assert.deepEqual(errors, []);
  receipt.status = 'passed';
} catch (error) {
  receipt.status = 'failed';
  receipt.error = error.stack;
  throw error;
} finally {
  if (!closed) await file.close();
  await browser.close();
  server?.close();
  await writeFile(join(receiptPath, 'browser-receipt.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
}
