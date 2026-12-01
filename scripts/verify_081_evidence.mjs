import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { dnlTableFixtures } from './dnl_table_worker_probe.mjs';

const releaseDirectory = new URL('../reports/080-audit-20261201/', import.meta.url);
const controlsDirectory = new URL('../reports/081-evidence-closeout-20261201/', import.meta.url);
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const isSha256 = /^[a-f0-9]{64}$/;
const backends = ['js', 'native', 'wasm-gc'];
const hashFields = (object, fields) => fields.forEach((key) => assert.match(object[key], isSha256, key));

function requireCases(runs, expected, label) {
  assert.ok(Array.isArray(runs), `${label} must list its cases`);
  // Comparing the complete lists also rejects duplicate IDs.
  assert.deepEqual(runs.map(({ id }) => id).sort(), [...expected].sort(), label);
}

export function verifyTableReceipt(receipt) {
  assert.equal(receipt.reference, '@team-charls/charls-wasm@0.10.0');
  assert.match(receipt.standard, /T\.87/);
  const table = Buffer.from(dnlTableFixtures.tableHex, 'hex');
  assert.equal(receipt.tableSha256, sha256(table));
  const definitions = {
    'external-4x1': { wire: dnlTableFixtures.externalHex, indices: [0, 3, 1, 2] },
    'local-4x1': { wire: dnlTableFixtures.localHex, indices: [0, 3, 1, 2] },
    'worker-4x2': { wire: dnlTableFixtures.workerHex, indices: [0, 3, 1, 2, 1, 1, 0, 3] },
  };
  requireCases(receipt.runs, Object.keys(definitions), 'CharLS DNL/C.4 cases');
  for (const { id, direct, originalSha256, normalized, independentTableLookup } of receipt.runs) {
    const { wire: hex, indices } = definitions[id];
    const wire = Buffer.from(hex, 'hex');
    const local = id === 'local-4x1';
    const sofEnd = 15;
    const sos = local ? 26 : sofEnd;
    const dnl = wire.length - 8;
    const height = indices.length / 4;
    assert.equal(originalSha256, sha256(wire), id);
    assert.equal(direct.status, 'reference_unsupported', `${id} original stream`);
    assert.equal(direct.code, 24, id);
    assert.match(direct.message, /^errorCode: 24,/);
    assert.equal(normalized.status, 'passed', `${id} adapted stream`);
    assert.deepEqual(normalized.frame, { width: 4, height, bits: 2, near: 0 }, id);
    assert.deepEqual(normalized.indices, indices, id);
    assert.deepEqual(normalized.changes, [
      'fill SOF height', 'clear SOS mapping selector', 'remove DNL', ...(local ? ['remove LSE2'] : []),
    ], id);
    const adapted = Buffer.concat([wire.subarray(0, sofEnd), wire.subarray(sos, dnl), wire.subarray(-2)]);
    adapted.writeUInt16BE(height, 7);
    adapted[sofEnd + 6] = 0;
    assert.equal(normalized.sha256, sha256(adapted), id);
    assert.equal(normalized.unchangedEntropySha256, sha256(wire.subarray(sos + 10, dnl)), id);
    assert.deepEqual(adapted.subarray(sofEnd + 10, -2), wire.subarray(sos + 10, dnl), id);
    const entries = local ? wire.subarray(sofEnd + 7, sos) : table.subarray(9, -2);
    assert.deepEqual(independentTableLookup, indices.map((index) => entries[index]), id);
  }
}

export function verifyReleaseReceipt(receipt) {
  const tested = 'dda7d97e8be5c4fe59cd37f24ea5bf07c46cea7c';
  const delivered = '62e75284df727b7688f7bf7f6d0d25847673164d';
  const version = '0.8.1';
  const { package: pkg, ci, pages, lily, sourceReceipts } = receipt;
  assert.equal(receipt.schema, 'moonjls.release-evidence/v1');
  assert.equal(receipt.kind, 'read_only_projection');
  assert.equal(receipt.status, 'passed');
  assert.equal(receipt.tested_source_sha, tested);
  assert.equal(receipt.package_source_sha, tested);
  assert.equal(receipt.delivery_sha, delivered);
  assert.equal(receipt.tree, 'aef98f0d037804e808e49a276370f26a69d9f4c4');
  for (const [run, revision] of [[ci.pr, tested], [ci.main, delivered]]) {
    assert.ok(Number.isSafeInteger(run.runId) && run.runId > 0);
    assert.ok(Number.isSafeInteger(run.artifactId) && run.artifactId > 0);
    assert.equal(run.conclusion, 'success');
    assert.equal(run.artifact, `verification-${revision}`);
    hashFields(run, ['artifactSha256']);
  }
  assert.equal(ci.main.pagesDeployment, 'success');
  assert.equal(ci.main.pagesArtifact, 'github-pages');
  hashFields(ci.main, ['pagesArtifactSha256']);

  assert.equal(pkg.module, 'ZSY2221/moon_jpegls');
  assert.equal(pkg.version, version);
  assert.equal(pkg.visibility, 'PUBLIC');
  assert.equal(pkg.yanked, false);
  assert.equal(pkg.bytes, 779470);
  assert.equal(pkg.sha256, '688a7b293243947c01d6b18ab96c4278f9217e877fca79e376331ba00f061dc5');
  const install = pkg.onlineConsumption;
  assert.equal(install.status, 'passed');
  for (const graph of [install.probe, install.restore]) {
    assert.equal(graph.version, version);
    assert.equal(graph.source.kind, 'registry');
    assert.equal(graph.workspace_member, false);
  }
  hashFields(install.installedSourceSha256, ['moon.mod', 'core/decoder.mbt', 'raster/budget.mbt', 'raster/recover.mbt']);
  assert.deepEqual(Object.keys(install.backends).sort(), backends);
  for (const result of Object.values(install.backends)) {
    assert.equal(result.status, 'passed');
    assert.equal(result.exitCode, 0);
    assert.match(result.stdout, /diagnostic_marker=211 offset=33/);
  }

  assert.deepEqual(pages.source, { revision: delivered, dirty: false });
  hashFields(pages, ['buildId']);
  assert.equal(pages.checkedAssets, 24);
  assert.equal(Object.keys(pages.assets).length, pages.checkedAssets);
  for (const asset of Object.values(pages.assets)) {
    assert.ok(Number.isSafeInteger(asset.bytes) && asset.bytes > 0);
    hashFields(asset, ['sha256']);
  }
  assert.equal(pages.chrome.status, 'passed');
  assert.equal(pages.chrome.networkAssetCount, 20);
  assert.equal(new Set(pages.chrome.networkAssets).size, 20);
  assert.equal(pages.chrome.networkAssets.length, 20);
  assert.ok(pages.chrome.networkAssets.every((path) => Object.hasOwn(pages.assets, path)));
  assert.deepEqual(pages.chrome.runs.map(({ backend }) => backend).sort(), ['js', 'wasm-gc']);
  for (const run of pages.chrome.runs) {
    assert.equal(run.reportedStatus, 'passed');
    assert.equal(run.assetBinding.buildId, pages.buildId);
    assert.equal(run.assetBinding.integrity, 'not_run');
  }

  assert.deepEqual(lily.hostedRuns.map(({ width }) => width).sort((a, b) => a - b), [390, 1440]);
  const withOriginal = lily.pagesRecovery['with-original'];
  const withoutOriginal = lily.pagesRecovery['without-original'];
  assert.equal(withOriginal.originalComparison.status, 'passed');
  assert.equal(withOriginal.originalComparison.verifiedSamples, 15984);
  assert.equal(withOriginal.originalComparison.maxSampleError, 2);
  assert.equal(withoutOriginal.originalComparison.status, 'not_run');
  assert.equal(withoutOriginal.originalComparison.maxSampleError, null);
  for (const recovery of [withOriginal, withoutOriginal]) {
    assert.equal(recovery.status, 'passed');
    assert.equal(recovery.samples, 15984);
    assert.equal(recovery.rawBytes, 31968);
    assert.equal(recovery.physicalErrorBound, '0.5');
    assert.equal(recovery.reference.status, 'not_run');
    hashFields(recovery, ['codestreamSha256', 'sidecarSha256', 'reconstructionSha256', 'reportSha256']);
    assert.equal(recovery.reconstructionSha256, withOriginal.reconstructionSha256);
  }
  for (const run of lily.hostedRuns) {
    assert.equal(run.status, 'passed');
    assert.equal(run.samples.verified, 15984);
    assert.equal(run.samples.maxError, 2);
    assert.equal(run.physical.errorBound, '0.5');
    assert.equal(run.physical.maxError, '0.5');
    assert.equal(run.reference.status, 'not_run');
    assert.equal(run.assetBinding.buildId, pages.buildId);
    assert.equal(run.assetBinding.integrity, 'not_run');
    hashFields(run.sha256, ['jls', 'sidecar', 'report', 'original']);
    assert.equal(run.sha256.jls, withOriginal.codestreamSha256);
    assert.equal(run.sha256.sidecar, withOriginal.sidecarSha256);
  }
  const sameStream = lily.independentCharLS;
  assert.equal(sameStream.sourceReceipt, 'lily-charls-final.json');
  assert.equal(sameStream.status, 'passed');
  assert.equal(sameStream.samples, 15984);
  assert.equal(sameStream.maxIntegerError, 2);
  assert.equal(sameStream.maxPhysicalError, '0.5');
  assert.equal(sameStream.codestreamSha256, withOriginal.codestreamSha256);
  assert.equal(sameStream.rawSha256, withOriginal.reconstructionSha256);
  for (const name of ['delivery.json', 'release/public-0.8.1-01.json', 'pages-online-assets.json',
    'pages-online-chrome.json', sameStream.sourceReceipt]) {
    hashFields(sourceReceipts[name], ['sha256']);
  }
}

export function verifyRestartControls(receipt, fixtureBytes) {
  const expected = {
    'even-rst': { height: 4, rst: 1, hp: 'samples_mismatch', pixels: 'samples_mismatch',
      observed: [[9, 4, 36], [9, 2, 18]], mismatch: { componentId: 1, x: 3, y: 2, expected: 33, observed: 0 } },
    'even-no-rst': { height: 4, rst: 0, hp: 'passed', pixels: 'passed',
      observed: [[9, 4, 36], [9, 2, 18]], mismatch: null },
    'odd-no-rst': { height: 5, rst: 0, hp: 'samples_mismatch', pixels: 'passed',
      observed: [[9, 5, 54], [9, 2, 27]], mismatch: null },
  };
  assert.equal(receipt.status, 'completed');
  assert.equal(receipt.packageVersion, '0.8.1');
  assert.equal(receipt.testedProductSourceSha, '62e75284df727b7688f7bf7f6d0d25847673164d');
  assert.equal(receipt.inputFixtureSha256, sha256(fixtureBytes));
  assert.match(receipt.toolchain.hp.version, /1\.00N$/);
  hashFields(receipt.toolchain.hp, ['executableSha256', 'sourceArchiveSha256']);
  assert.equal(receipt.attribution.category, 'reference_implementation_limitation');
  assert.equal(receipt.attribution.fullStreamReferenceStatus, 'samples_mismatch');
  assert.equal(receipt.attribution.additionalControl, 'not_run');
  requireCases(receipt.results, Object.keys(expected), 'HP restart controls');

  const fixture = JSON.parse(fixtureBytes);
  const original = fixture.cases.find((item) => item.restartInterval === 1);
  const originalWire = Buffer.from(original.deferredHex, 'hex');
  for (const { id, parameters, sourcePlanes, stream, reference, hp, moonJls } of receipt.results) {
    const control = expected[id];
    const sizes = [[9, control.height], [9, Math.ceil(control.height / 2)]];
    const samples = sizes.reduce((total, [w, h]) => total + w * h, 0);
    assert.equal(parameters.height, control.height, id);
    assert.equal(parameters.restartInterval, control.rst, id);
    assert.deepEqual(parameters.components, fixture.frame.components, id);
    assert.deepEqual([parameters.width, parameters.bits, parameters.interleave, parameters.near, parameters.reset],
      [9, 8, 1, 1, 4], id);
    assert.deepEqual(sourcePlanes, fixture.sourcePlanes.map((plane, i) => plane.slice(0, sizes[i][0] * sizes[i][1])), id);
    assert.equal(reference.status, 'passed', id);
    assert.deepEqual(reference.sizes, sizes, id);
    assert.deepEqual(reference.planes.map((plane) => plane.length), sizes.map(([w, h]) => w * h), id);
    assert.ok(reference.maxError >= 0 && reference.maxError <= parameters.near, id);

    assert.match(stream.hex, /^(?:[a-f0-9]{2})+$/);
    const wire = Buffer.from(stream.hex, 'hex');
    const { markers } = stream;
    const entropy = wire.subarray(markers.entropy, markers.EOI);
    assert.equal(stream.bytes, wire.length, id);
    assert.equal(stream.sha256, sha256(wire), id);
    assert.equal(wire.readUInt16BE(markers.SOF55 + 5), control.height, id);
    assert.equal(wire.readUInt16BE(markers.SOS), 0xffda, id);
    assert.equal(wire.readUInt16BE(markers.EOI), 0xffd9, id);
    assert.equal(stream.entropyAndRestartSha256, sha256(entropy), id);
    assert.equal(stream.normalizationPreservedEntropy, true, id);
    assert.equal(stream.preservedOriginalVectorEntropy, Boolean(control.rst), id);
    assert.ok(Array.isArray(stream.changes) && stream.changes.every((item) => typeof item === 'string' && item.length > 0) && stream.changes.length > 0, id);
    if (control.rst) {
      assert.equal(wire.readUInt16BE(markers.DRI), 0xffdd, id);
      assert.equal(wire.readUInt16BE(markers.DRI + 4), control.rst, id);
      assert.deepEqual(markers.restarts.map(({ name, offset }) => [name, wire.readUInt16BE(offset)]), [['RST0', 0xffd0]], id);
      assert.deepEqual(entropy, originalWire.subarray(original.entropyOffset, original.restartOffsets[1]), id);
    } else {
      assert.equal(markers.DRI, undefined, id);
      assert.deepEqual(markers.restarts, [], id);
    }

    assert.equal(hp.status, control.hp, id);
    assert.equal(hp.realSamplesStatus, control.pixels, id);
    assert.equal(hp.geometryStatus, control.height === 5 ? 'mismatch' : 'passed', id);
    assert.deepEqual(hp.firstMismatch, control.mismatch, id);
    assert.equal(hp.exit, 0, id);
    assert.equal(hp.argv[0], 'nlocod.exe', id);
    assert.equal(typeof hp.stderr, 'string', id);
    assert.match(hp.stdout, /Near-lossless mode/);
    assert.deepEqual(hp.planes.map(({ width, height, payloadBytes }) => [width, height, payloadBytes]), control.observed, id);
    hp.planes.forEach((plane) => hashFields(plane, ['sha256', 'payloadSha256']));
    assert.deepEqual(Object.keys(moonJls).sort(), backends, id);
    for (const backend of Object.values(moonJls)) {
      assert.equal(backend.status, 'passed', id);
      assert.equal(backend.samples, samples, id);
      assert.equal(backend.consumed, wire.length, id);
    }
  }
}

async function json(directory, name) {
  const bytes = await readFile(new URL(name, directory), 'utf8');
  try {
    return JSON.parse(bytes);
  } catch (error) {
    throw new Error(`${name}: ${error.message}`, { cause: error });
  }
}

async function main() {
  const file = process.argv[2];
  if (file !== undefined) {
    // Validate a staged C.4 receipt before replacing the tracked copy.
    verifyTableReceipt(JSON.parse(await readFile(file, 'utf8')));
  } else {
    verifyTableReceipt(await json(releaseDirectory, 'dnl-c4-charls-normalized.json'));
    verifyReleaseReceipt(await json(releaseDirectory, 'release-0.8.1.json'));
    verifyRestartControls(await json(controlsDirectory, 'sampled-restart-controls.json'),
      await readFile(new URL('../tests/fixtures/dnl-restart-sampling.json', import.meta.url)));
  }
  console.log('0.8.1 evidence validated');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
