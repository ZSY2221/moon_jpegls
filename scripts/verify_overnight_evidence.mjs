import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../reports/overnight-20261201/', import.meta.url);
const read = async name => JSON.parse(await readFile(new URL(name + '.json', root), 'utf8'));
const hash = value => assert.match(value, /^[0-9a-f]{64}$/);
const passed = value => assert.equal(value.status, 'passed');

const spool = await read('g1-resources');
passed(spool);
hash(spool.binarySha256);
assert.deepEqual(spool.resources.cases.map(run => run.sourceBytes), [6, 24, 72].map(mib => mib * 1024 ** 2));
for (const run of spool.resources.cases) {
  hash(run.sourceSha256);
  hash(run.wireSha256);
  assert.equal(run.metrics.spool_disk_bytes, run.sourceBytes);
  assert.ok(run.metrics.spool_payload_peak_bytes <= 2 * spool.resources.chunk);
}

const small = await read('g2-native-small');
const expected = ['four', 'independent', 'line', 'mixed', 'sample', 'two-reversed-sos'];
assert.deepEqual(small.cases.map(run => run.case).sort(), expected);
const sdk = await read('g2-sdk-small');
for (const backend of ['js', 'wasm-gc']) {
  const cases = sdk.results.filter(run => run.backend === backend);
  assert.deepEqual(cases.map(run => run.case).sort(), expected);
  for (const run of cases) {
    passed(run);
    const native = small.cases.find(item => item.case === run.case);
    assert.equal(native.reconstruction.sha256, run.canonicalSha256);
    assert.equal(native.codestream.sha256, run.nativeCodestreamSha256);
    hash(run.codestreamSha256);
  }
}
assert.equal(sdk.results.length, 12);
const native = await read('g2-large');
passed(native);
passed(native.reference);
assert.equal(native.cases.length, 3);
const largest = native.cases.at(-1);
assert.ok(largest.sourceBytes >= 64 * 1024 ** 2);
assert.equal(largest.sourceBytes, 2 * native.reference.sampleCount);
assert.equal(native.reference.canonicalSha256, largest.restore.result.reconstruction.sha256);
hash(native.reference.canonicalSha256);
assert.equal(native.reference.sourceSha256, largest.encode.result.codestream.sha256);

const browser = await read('g3-browser');
passed(browser);
assert.deepEqual(browser.cases.map(run => [run.width, run.lang]), [[1440, 'en'], [390, 'zh']]);
for (const run of browser.cases) {
  assert.equal(run.samples, 12960);
  for (const file of run.files) hash(file.sha256);
}
const crash = await read('g4-crash');
passed(crash);
assert.equal(crash.powerLoss, 'not_run');
assert.equal(new Set(crash.cases.map(run => run.point)).size, 6);

const file = await read('g5-browser');
passed(file);
assert.equal(file.systemPicker, 'not_run');
assert.ok(file.success.original.bytes > 4 * 1024 ** 2);
for (const [name, comparison] of [['comparison', 'passed'], ['no-original', 'not_run']]) {
  const recovery = await read(`g5-native-${name}`);
  passed(recovery);
  assert.equal(recovery.originalComparison.status, comparison);
  assert.equal(recovery.codestreamSha256, file.success.codestream.sha256);
  assert.equal(recovery.reconstructionSha256, file.success.reconstruction.sha256);
  hash(recovery.reconstructionSha256);
}
console.log('Verified G1–G5 evidence identities, expected cases, and independent reference boundaries.');
