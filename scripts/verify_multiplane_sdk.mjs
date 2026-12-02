import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { decodePlanarImage, encodePlanarImage, loadCore } from '../sdk/index.mjs';

const root = process.argv[2];
assert(root, 'usage: node scripts/verify_multiplane_sdk.mjs NATIVE_FIXTURES');
const decimal = (value) => {
  const [whole, fraction = ''] = value.replace(/^-/, '').split('.');
  return { numerator: BigInt(whole + fraction), denominator: 10n ** BigInt(fraction.length) };
};
const nearLimit = (calibration, maxval) => {
  const scale = decimal(calibration.scale);
  const epsilon = decimal(calibration.epsilon);
  return Math.min(255, Math.floor(maxval / 2), Number(
    (epsilon.numerator * scale.denominator) / (epsilon.denominator * scale.numerator),
  ));
};
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const scanFields = ({ componentIds, interleave, near, pointTransform, preset }) =>
  ({ componentIds, interleave, near, pointTransform, preset });
const results = [];

for (const backend of ['js', 'wasm-gc']) {
  const core = await loadCore({ backend });
  for (const label of (await readdir(root)).sort()) {
    const dir = join(root, label);
    const request = JSON.parse(await readFile(join(dir, 'request.json'), 'utf8'));
    const { sofOrder, width, height, maxval, bits } = request;
    const native = JSON.parse(await readFile(join(dir, 'image.raster.json'), 'utf8'));
    const limits = new Map();
    const budgets = new Map();
    const originals = sofOrder.map((id, index) => {
      const { calibration } = request.components[id];
      const budget = core.createPhysicalBudget(maxval, calibration.scale, calibration.offset, calibration.epsilon);
      const expected = nearLimit(calibration, maxval);
      assert.equal(budget.near, expected);
      assert.equal(native.components[id].nearLimit, expected);
      assert.equal(budget.physicalError(native.components[id].actualNear), native.components[id].physicalErrorBound);
      limits.set(id, expected);
      budgets.set(id, budget);
      return Uint16Array.from({ length: width * height }, (_, k) => (
        31 * index + k * (index + 11) + Math.floor(k * k / 5) + 10 * (k % 11 > 4)
      ) % (maxval + 1));
    });
    const scans = request.scans.map(({ componentIds, interleave }) => ({
      componentIds, interleave, near: Math.min(...componentIds.map(id => limits.get(id))),
      pointTransform: 0, preset: { maxval },
    }));
    const encoded = await encodePlanarImage(core, { width, height, bits, components: sofOrder, scans }, originals,
      { inputChunkSize: 7, outputChunkSize: 1 });
    const fromNative = await readFile(join(dir, 'image.jls'));
    const reconstructed = await decodePlanarImage(core, fromNative, { inputChunkSize: 7, trailing: 'reject' });
    const fromSdk = await decodePlanarImage(core, encoded.bytes, { inputChunkSize: 7, trailing: 'reject' });
    const canonical = await readFile(join(dir, 'recovered.u16le'));
    assert.deepEqual(reconstructed.structure.scans.map(scanFields), native.codec.scans);
    assert.deepEqual(fromSdk.structure.scans.map(scanFields), native.codec.scans, `${backend}/${label}`);
    assert.deepEqual(fromSdk.planes, reconstructed.planes, `${backend}/${label}`);
    assert.equal(reconstructed.planes.length, sofOrder.length);
    sofOrder.forEach((id, c) => {
      const plane = reconstructed.planes[c];
      let maximum = 0;
      assert.equal(plane.length, width * height);
      for (let i = 0; i < plane.length; i++) {
        assert.equal(plane[i], canonical.readUInt16LE((c * plane.length + i) * 2));
        maximum = Math.max(maximum, Math.abs(plane[i] - originals[c][i]));
      }
      const comparison = native.components[id].originalComparison;
      assert.equal(maximum, comparison.maxSampleError);
      assert.equal(budgets.get(id).physicalError(maximum), comparison.maxPhysicalError);
    });
    const differingByte = fromNative.findIndex((value, index) => value !== encoded.bytes[index]);
    const difference = differingByte < 0 && fromNative.length !== encoded.bytes.length
      ? Math.min(fromNative.length, encoded.bytes.length) : differingByte;
    results.push({ case: label, backend, status: 'passed', samples: width * height * sofOrder.length,
      codestreamSha256: sha(encoded.bytes), nativeCodestreamSha256: native.codestream.sha256,
      sameWire: sha(encoded.bytes) === native.codestream.sha256,
      firstWireDifference: difference < 0 ? null : { offset: difference,
        nativeByte: fromNative[difference] ?? null, sdkByte: encoded.bytes[difference] ?? null },
      canonicalSha256: sha(canonical) });
  }
}
console.log(JSON.stringify({ status: 'passed', node: process.version, results }, null, 2));
