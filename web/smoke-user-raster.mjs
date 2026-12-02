import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright-core';
import { serveWorkbench } from './smoke-serve.mjs';

const output = resolve(process.env.MOONJLS_USER_RASTER_RECEIPTS ?? 'web/.evidence/user-raster');
await mkdir(dirname(output), { recursive: true });
await mkdir(output);
const receipt = { status: 'running', systemPicker: 'not_run', dataset: 'pinned Lily original uint16 counts', cases: [] };
const ids = [11, 4, 19];
const independent = 'p-0-2-11_0-3-4_0-0-19';
const line = 'p-1-0-11-4-19';
const sample = 'p-2-0-11-4-19';
const mixed = 'p-2-2-11-4_0-0-19';
const expectedPlans = [independent, line, sample, mixed];
const assigned = [
  { id: 11, name: 'Lily page 0', scale: '-0.25', offset: '0', epsilon: '0.74999999999999', unit: 'count' },
  { id: 4, name: 'Lily page 1', scale: '0.5', offset: '0', epsilon: '1.50', unit: 'count' },
  { id: 19, name: 'Lily page 2', scale: '1.5', offset: '0', epsilon: '1.50', unit: 'count' },
];
const checksum = content => createHash('sha256').update(content).digest('hex');
const fileInfo = ({ bytes, sha256 }) => ({ bytes, sha256 });
const scans = value => value.map(({ componentIds, interleave, near, pointTransform }) =>
  ({ componentIds, interleave, near, pointTransform }));

let browser;
let server;
try {
  const inputDirectory = resolve(process.env.MOONJLS_USER_RASTER_FIXTURES ?? join(output, 'inputs'));
  if (!process.env.MOONJLS_USER_RASTER_FIXTURES) {
    const python = process.env.MOONJLS_PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3');
    await promisify(execFile)(python, [
      fileURLToPath(new URL('../scripts/verify_user_raster.py', import.meta.url)), 'prepare', inputDirectory,
    ]);
  }
  const fixtures = JSON.parse(await readFile(join(inputDirectory, 'sources.json'), 'utf8'));
  assert.equal(fixtures.pinnedPpm.sha256, '364565515c9623b242a02f92ce3dd6057fff898309c00acf6b9334cbca088239');
  assert.equal(fixtures.maxval, 65535);
  const planes = fixtures.planes.map(({ name }) => join(inputDirectory, name));
  assert.equal(planes.length, ids.length);
  for (const [index, file] of planes.entries()) {
    const content = await readFile(file);
    assert.deepEqual({ bytes: content.length, sha256: checksum(content) }, fileInfo(fixtures.planes[index]));
  }
  receipt.sources = fixtures;

  const observed = new Map();
  server = await serveWorkbench(output, (path, bytes) => {
    if (!observed.has(path)) observed.set(path, new Set());
    observed.get(path).add(checksum(bytes));
  });
  const build = server.build;
  receipt.buildId = build.buildId;
  receipt.method = 'real Chrome, ordinary file input and browser downloads';
  const executablePath = process.env.MOONJLS_CHROME;
  browser = await chromium.launch(executablePath ? { executablePath } : { channel: 'chrome' });
  receipt.browser = browser.version();

  for (const [width, lang, backend] of [[1440, 'en', 'wasm-gc'], [390, 'zh', 'js']]) {
    const page = await browser.newPage({ acceptDownloads: true, viewport: { width, height: width === 390 ? 844 : 960 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const e = id => page.locator(`#${id}`);
    const results = page.locator('#plane-plans > li[data-plan-id]');
    const candidate = id => page.locator(`#plane-plans > li[data-plan-id="${id}"]`);
    const field = (index, name) => page.locator('#plane-rows fieldset').nth(index).locator(`[data-field="${name}"]`);
    const selected = async (id) => {
      await page.waitForFunction(planId =>
        document.querySelector('#plane-status')?.dataset.state === 'failed' ||
        (document.querySelector(`#plane-plans > li[data-plan-id="${planId}"]`)?.dataset.selected === 'true'
          && !document.querySelector('#plane-compare').disabled && !document.querySelector('#download').hidden), id);
      assert.notEqual(await e('plane-status').getAttribute('data-state'), 'failed', await e('status').textContent());
    };
    const pathFor = name => join(output, backend, name);
    const fetchDownload = async (locator, folder) => {
      const [transfer] = await Promise.all([page.waitForEvent('download'), locator.click()]);
      const name = transfer.suggestedFilename();
      assert.equal(name, basename(name));
      const content = await readFile(await transfer.path());
      await writeFile(join(folder, name), content, { flag: 'wx' });
      return { name, content, bytes: content.length, sha256: checksum(content) };
    };

    try {
      await page.goto(server.url);
      await e('language').selectOption(lang);
      await e('settings-drawer').evaluate(details => { details.open = true; });
      await e('backend').selectOption(backend);
      const entrance = page.locator('a[href="#user-planes"]');
      await entrance.focus();
      await entrance.press('Enter');
      assert.equal(await e('user-planes').evaluate(details => details.open), true);
      await e('plane-files').setInputFiles(planes);
      for (const [index, item] of assigned.entries()) {
        for (const [key, value] of Object.entries(item)) await field(index, key).fill(String(value));
      }
      await e('plane-manual').fill('11,4/2 | 19/0');
      await e('plane-plan').focus();
      await e('plane-plan').press('Enter');
      await candidate('p-1-1-11-4-19').waitFor();
      assert.match(await candidate('p-1-1-11-4-19').textContent(), /ILV 1 · NEAR 1/);
      await field(2, 'epsilon').fill('0');
      await e('plane-plan').click();
      await candidate(line).waitFor();
      assert.match(await candidate(line).textContent(), /ILV 1 · NEAR 0/);
      assert.deepEqual(await results.evaluateAll(nodes => nodes.map(node => node.dataset.planId)), expectedPlans);
      assert.equal(await candidate(independent).getAttribute('data-status'), 'not_run');
      await e('plane-compare').focus();
      await e('plane-compare').press('Enter');
      await selected(independent);
      assert.equal(await candidate(independent).getAttribute('data-recommended'), 'true');
      assert.deepEqual(await results.evaluateAll(nodes => nodes.map(node => node.dataset.status)),
        expectedPlans.map(() => 'passed'));
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
        `viewport ${width} overflow`);

      async function exportSelected(planId, folderName) {
        const folder = pathFor(folderName);
        await mkdir(folder, { recursive: true });
        const jls = await fetchDownload(e('download'), folder);
        const sidecar = await fetchDownload(e('export-sidecar'), folder);
        const downloadedReport = await fetchDownload(e('export-report'), folder);
        const metadata = JSON.parse(sidecar.content);
        const report = JSON.parse(downloadedReport.content);
        assert.equal(report.status, 'passed');
        assert.equal(report.backend, backend);
        assert.equal(report.stream.strictEoi, true);
        assert.equal(report.samples.verified, 144 * 111 * 3);
        assert.equal(report.reference.status, 'not_run');
        assert.equal(report.assetBinding.buildId, build.buildId);
        assert.equal(report.assetBinding.status, 'version_pinned');
        assert.equal(report.planePlan.id, planId);
        assert.equal(report.planeComparison.selected, planId);
        assert.equal(report.planeComparison.recommended, independent);
        assert.match(report.planeComparison.inputSha256, /^[a-f0-9]{64}$/);
        assert.deepEqual(report.planeComparison.rows.map(row => row.id), expectedPlans);
        assert.ok(report.planeComparison.rows.every(row => row.status === 'passed'
          && row.bytes > 0 && Number.isFinite(row.elapsedMs) && row.elapsedMs >= 0));
        assert.ok(Number.isFinite(report.timing.elapsedMs) && report.timing.elapsedMs > 0);
        const best = report.planeComparison.rows.find(row => row.id === independent);
        assert.equal(best.bytes, Math.min(...report.planeComparison.rows.map(row => row.bytes)));
        assert.equal(report.planeComparison.rows.find(row => row.id === planId).bytes, jls.bytes);
        assert.deepEqual(fileInfo(report.output), fileInfo(jls));
        assert.deepEqual(report.rasterExchange.sidecar, fileInfo(sidecar));
        assert.deepEqual(report.rasterExchange.reconstruction, metadata.reconstruction);
        assert.deepEqual(metadata.codestream, fileInfo(jls));
        assert.deepEqual(metadata.codec.sofOrder, ids);
        assert.deepEqual(scans(metadata.codec.scans), scans(report.planePlan.scans));
        const expectedErrors = planId === mixed ? [2, 2, 0] : [2, 3, 0];
        for (const [index, id] of ids.entries()) {
          const component = metadata.components[id];
          assert.deepEqual(fileInfo(component.original), fileInfo(fixtures.planes[index]));
          assert.equal(component.calibration.scale, assigned[index].scale);
          assert.equal(component.calibration.source, 'user_declared');
          assert.equal(component.originalComparison.verifiedSamples, 144 * 111);
          assert.equal(component.originalComparison.maxSampleError, expectedErrors[index]);
        }
        const recovery = await e('restore-command').textContent();
        assert.match(recovery, /multiplane\.py.*restore/);
        assert.match(await e('restore-command-pwsh').textContent(), /multiplane\.py.*restore/);
        for (const { name } of fixtures.planes) assert.ok(recovery.includes(name));
        return { runId: report.runId, inputSha256: report.planeComparison.inputSha256,
          file: { jls: { name: jls.name, ...fileInfo(jls) }, sidecar: { name: sidecar.name, ...fileInfo(sidecar) },
            report: { name: downloadedReport.name, ...fileInfo(downloadedReport) } },
          reconstruction: metadata.reconstruction, comparison: report.planeComparison };
      }

      const recommended = await exportSelected(independent, 'recommended');
      const archive = e('raster-archive');
      if (!await archive.evaluate(details => details.open)) await archive.locator('summary').click();
      const sourceButtons = e('archive-files').locator('a[download]');
      assert.equal(await sourceButtons.count(), fixtures.planes.length);
      const originals = [];
      for (const [index, source] of fixtures.planes.entries()) {
        const downloaded = await fetchDownload(sourceButtons.nth(index), pathFor('recommended'));
        assert.equal(downloaded.name, source.name);
        assert.deepEqual(fileInfo(downloaded), fileInfo(source));
        originals.push({ name: downloaded.name, ...fileInfo(downloaded) });
      }
      await candidate(mixed).locator('button').click();
      await selected(mixed);
      const manual = await exportSelected(mixed, 'manual');
      assert.equal(manual.inputSha256, recommended.inputSha256);
      assert.notEqual(manual.file.jls.sha256, recommended.file.jls.sha256);
      assert.notEqual(manual.reconstruction.sha256, recommended.reconstruction.sha256);
      await page.screenshot({ path: pathFor('comparison.png') });
      await field(2, 'epsilon').fill('0.25');
      await page.locator('#plane-status[data-state="stale"]').waitFor();
      assert.equal(await e('download').isHidden(), true);
      assert.equal(await e('export-sidecar').isHidden(), true);
      await e('plane-draft').waitFor();
      let cancellation;
      if (backend === 'js') {
        // Hold an actual encoder input handoff while exercising the same real Worker.
        await page.evaluate(() => {
          const send = Worker.prototype.postMessage;
          const modes = new WeakMap();
          let held = false;
          Worker.prototype.postMessage = function(message, ...transfer) {
            if (message.type === 'start') modes.set(this, message.mode);
            if (!held && modes.get(this) === 'encode' && message.type === 'input') {
              held = true;
              window.releaseOldPlaneInput = () => {
                try { send.call(this, message, ...transfer); }
                catch (error) { if (error.name !== 'InvalidStateError') throw error; }
              };
              return;
            }
            return send.call(this, message, ...transfer);
          };
        });
        await e('plane-compare').click();
        await page.waitForFunction(() => typeof window.releaseOldPlaneInput === 'function');
        await e('pause').click();
        await page.locator('#status[data-state="paused"]').waitFor();
        await e('pause').click();
        await page.locator('#status[data-state="running"]').waitFor();
        await e('cancel').click();
        await page.locator('#plane-status[data-state="cancelled"]').waitFor();
        assert.deepEqual(await results.evaluateAll(nodes => nodes.map(node => node.dataset.status)),
          ['cancelled', 'not_run', 'not_run', 'not_run']);
        assert.equal(await e('export-sidecar').isHidden(), true);
        await e('plane-compare').click();
        await selected(independent);
        const newArchive = await e('archive-status').textContent();
        await page.evaluate(() => window.releaseOldPlaneInput());
        await selected(independent);
        assert.equal(await e('archive-status').textContent(), newArchive);
        cancellation = { status: 'passed', gate: 'first encoder input handoff', pauseResume: true, lateInputReleased: true };
      }
      assert.deepEqual(errors, []);
      receipt.cases.push({ viewportWidth: width, language: lang, backend, recommended, manual, originals,
        changedBudgetInvalidatedDownloads: true, maxCanonicalSampleError: [2, 3, 0], cancellation });
    } catch (error) {
      receipt.diagnostic = await page.evaluate(() => ({
        phase: document.querySelector('#status')?.textContent,
        planeStatus: document.querySelector('#plane-status')?.textContent,
        state: document.querySelector('#plane-status')?.dataset.state,
        rows: [...document.querySelectorAll('#plane-plans > li')].map(({ dataset, textContent }) => ({
          data: { ...dataset }, text: textContent,
        })),
        downloadHidden: document.querySelector('#download')?.hidden,
      })).catch(() => null);
      receipt.pageErrors = errors;
      throw error;
    } finally {
      await page.close();
    }
  }

  const [wasm, js] = receipt.cases;
  for (const selection of ['recommended', 'manual']) {
    assert.deepEqual(fileInfo(wasm[selection].file.jls), fileInfo(js[selection].file.jls));
    assert.deepEqual(fileInfo(wasm[selection].file.sidecar), fileInfo(js[selection].file.sidecar));
    assert.deepEqual(wasm[selection].reconstruction, js[selection].reconstruction);
  }
  receipt.assets = {};
  for (const module of ['web/app.mjs', 'web/plane-controls.mjs', 'web/multiplane.mjs', 'sdk/worker.mjs']) {
    const path = `/builds/${build.buildId}/${module}`;
    assert.deepEqual([...observed.get(path) ?? []], [build.assets[module].sha256]);
    receipt.assets[module] = build.assets[module];
  }
  receipt.status = 'passed';
} catch (error) {
  receipt.status = 'failed';
  receipt.error = error.stack;
  throw error;
} finally {
  await browser?.close();
  server?.close();
  await writeFile(join(output, 'browser-receipt.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' });
}
