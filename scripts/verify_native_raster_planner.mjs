import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { loadCore } from '../sdk/index.mjs';

assert(process.argv[2], 'Usage: node scripts/verify_native_raster_planner.mjs NATIVE_EXE');
const binary = resolve(process.argv[2]);
const directory = mkdtempSync(join(tmpdir(), 'moonjls-native-plan-'));
const files = [];
const cases = [];
const failures = [];
const sourceSchema = 'moonjls.raster-exchange-request/v2';
const planSchema = 'moonjls.raster-scan-plans/v1';
const request = {
  schema: sourceSchema, width: 144, height: 111, bits: 16, maxval: 65535,
  sofOrder: [11, 4, 19],
  // Record insertion order differs from SOF order and paths intentionally do not exist.
  components: {
    19: component('Count', 'raw-u16le', '1.5', '0'),
    4: component('高度 "Height"', 'raw-u16be', '0.5', '1.50'),
    11: component('温度', 'pgm', '-0.25', '0.74999999999999'),
  },
  scans: [{ componentIds: [11, 4], interleave: 2 }, { componentIds: [19], interleave: 0 }],
};

function component(name, format, scale, epsilon) {
  return { name, path: `missing dir/${name}.raw`, format,
    calibration: { source: 'user_declared', scale, offset: '1.25', epsilon, unit: 'count' } };
}

function fixture(id, body) {
  const file = join(directory, `${id}.json`);
  writeFileSync(file, typeof body === 'string' ? body : JSON.stringify(body), { flag: 'wx' });
  files.push(file);
  return file;
}

function native(file) {
  const child = spawnSync(binary, ['plan-raster-scans', file], { encoding: 'utf8', timeout: 5000 });
  if (child.error) throw child.error;
  return child;
}

function reject(id, file, message) {
  const child = native(file);
  assert.equal(child.status, 1, id);
  assert.equal(child.stdout, '', id);
  assert.match(child.stderr, message, id);
  failures.push(id);
}

function compare(id, value, targets, file = fixture(id, value)) {
  const child = native(file);
  assert.equal(child.status, 0, child.stderr);
  assert.equal(child.stderr, '');
  const { width, height, bits, maxval, sofOrder } = value;
  const input = {
    width, height, bits, maxval, manual: value.scans,
    components: sofOrder.map((id) => {
      const { scale, offset, epsilon } = value.components[id].calibration;
      return { id, scale, offset, epsilon };
    }),
  };
  const result = JSON.parse(child.stdout);
  for (const core of targets) {
    assert.deepEqual(result, { schema: planSchema, width, height, bits, maxval, sofOrder,
      plans: core.planRasterScans(input) }, `${id}/${core.backend}`);
  }
  cases.push({ id, plans: result.plans.map(({ id, scans }) => ({ id, near: scans.map(({ near }) => near) })) });
  return result.plans;
}

try {
  const targets = await Promise.all(['js', 'wasm-gc'].map(backend => loadCore({ backend })));
  const plans = compare('ordinary-sources-are-not-opened', request, targets);
  assert.deepEqual(plans.map(({ scans }) => scans.map(({ near }) => near)), [[2, 3, 0], [0], [0], [2, 0]]);
  assert.deepEqual(plans.at(-1).components.map(({ physicalErrorBound }) => physicalErrorBound), ['0.5', '1', '0']);

  const reordered = {
    ...request, width: 4096, height: 2731, sofOrder: [4, 19, 11, 0],
    components: { ...request.components,
      0: component('No error', 'raw-u16le', '1', '0'),
      11: component('Temperature', 'pgm', '-0.25', '0.75'),
    },
    scans: [{ componentIds: [4, 11], interleave: 2 }, { componentIds: [19, 0], interleave: 2 }],
  };
  const five = compare('four-planes-and-manual-deduplication', reordered, targets);
  assert.equal(five.length, 5);
  assert.deepEqual(five.at(-1).scans.map(({ limitingComponentIds }) => limitingComponentIds), [[4, 11], [19, 0]]);

  const plain = JSON.stringify(request);
  assert(Buffer.byteLength(plain, 'utf8') > plain.length);
  const exactBytes = plain.padEnd(16384 - (Buffer.byteLength(plain, 'utf8') - plain.length), ' ');
  compare('exact-request-byte-limit', request, targets, fixture('exact-limit', exactBytes));
  reject('request-byte-limit', fixture('one-past-limit', exactBytes + ' '), /exceeds 16 KiB/);
  reject('duplicate-json-key', fixture('duplicate-key', `{"width":144,${plain.slice(1)}`), /duplicate/i);
  reject('request-directory', directory, /regular file/);
  reject('stdin-is-not-a-request-file', '-', /regular file/);
  for (const [id, changes, message] of [
    ['wrong-schema', { schema: 'moonjls.raster-exchange-request/v1' }, /request v2/],
    ['duplicate-sof-id', { sofOrder: [4, 4, 19] }, /unique/],
    ['unknown-component-record', { sofOrder: [11, 4, 17] }, /match SOF IDs/],
    ['unknown-selector', { scans: [{ componentIds: [11, 4, 17], interleave: 1 }] }, /undeclared component/],
    ['omitted-selector', { scans: [{ componentIds: [11, 4], interleave: 2 }] }, /cover every/],
    ['wrong-sos-order', { scans: [{ componentIds: [4, 11, 19], interleave: 2 }] }, /frame order/],
    ['explicit-near', { scans: [{ componentIds: [11, 4, 19], interleave: 2, near: 0 }] }, /unknown v2 scan field near/],
    ['numeric-epsilon', { components: { ...request.components, 4: component('Height', 'raw-u16be', '1', 0) } }, /invalid config field epsilon/],
    ['oversized-layout', { width: 65535, height: 65535 }, /frame dimensions exceed limits/],
  ]) reject(id, fixture(id, { ...request, ...changes }), message);
  console.log(JSON.stringify({ status: 'passed', cases, failures, comparedBackends: ['native', 'js', 'wasm-gc'] }, null, 2));
} finally {
  for (const file of files) unlinkSync(file);
  rmdirSync(directory);
}
