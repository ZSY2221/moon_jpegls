
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { decodePlanarImage, decodeStream, encodePlanarImage, loadCore } from '../sdk/index.mjs';
import { createOracle } from './oracle.mjs';

const { values } = parseArgs({ options: {
  'native-exe': { type: 'string' }, 'native-wsl': { type: 'string' },
} });
const chunks = [1, 7, 4096];
const hex = text => Buffer.from(text, 'hex');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const one = hex('ffd8fff7000b020000000401011100ffda0008010100000000a780ffdc00040001ffd9');
const twoScan = hex('ffd8fff7000e020000000402011100021100ffda0008010100000000a7a7b0ffdc00040002ffda000801020000000068a6d2ffd9');
const zeros = hex('ffd8fff7000b080000000101011100ffda0008010100000000ff00');
const sampled = hex('ffd8fff70011080000000503012200021100031100ffda000c030100020003000001008014014014998c8e319264426fba64d908db71a21a6eab2ca8964b00ffdc00040005ffd9');
const smallerFirst = hex('ffd8fff70011080000000503012200021100031100ffda0008010200000000014014014c631908ffdc00040005ffda00080101000000008014014014998c8e319364236ddd2480ffda00080103000000000007005266318c8400ffd9');
assert.equal(hash(one), 'b29f939be6015f10143cebd82176d3fd795d0b7fa168c82ea9aaf28c8da55363');
assert.equal(hash(twoScan), 'ad8519c33cf05f7f0a462b566e92681bc6ae8cde087979659cd3ca0179924e36');
assert.equal(hash(sampled), '320a36356651895b5570f0609e120a3963dd3c5747be0da2e6b9302179bf56ae');
assert.equal(hash(smallerFirst), 'caa459c4cc6a002b9123896f8ac998ff29297e4c6a367943b46b82dc977067ab');

function join(first, last) {
  return Buffer.concat([first, last]);
}
const oneCase = { name: 'single DNL16', width: 4, height: 1, bits: 2, wire: one,
  samples: [0, 3, 1, 2], markerOffset: 27, markerLength: 6, encode: true };
const twoCase = { name: 'two-scan DNL16', width: 4, height: 2, bits: 2, components: [1,2], wire: twoScan,
  samples: [0,3,1,2,1,1,0,3,1,0,2,2,3,0,3,1], markerOffset: 31, markerLength: 6, encode: true };
const zeroCase = { width: 1, height: 8, bits: 8, samples: Array(8).fill(0), markerOffset: 27 };
const planes = [5,3,3].map((w, i) => Array.from({ length: w * w }, (_, n) => 13 * i + 19 * (n % w) + 5 * Math.floor(n / w)));
const sampledDelivered = [];
for (let mcu = 0; mcu < 3; mcu++) {
  sampledDelivered.push(...planes[0].slice(10 * mcu, 10 * mcu + 10), ...planes[1].slice(3 * mcu, 3 * mcu + 3),
    ...planes[2].slice(3 * mcu, 3 * mcu + 3));
}
const cases = [
  oneCase,
  twoCase,
  { ...twoCase, name: 'two-scan DNL24', encode: false, markerLength: 7,
    wire: Buffer.concat([twoScan.subarray(0, 31), hex('ffdc0005000002'), twoScan.subarray(37)]) },
  { ...twoCase, name: 'two-scan DNL32', encode: false, markerLength: 8,
    wire: Buffer.concat([twoScan.subarray(0, 31), hex('ffdc000600000002'), twoScan.subarray(37)]) },
  { ...zeroCase, name: 'stuffed zero then DNL24', markerLength: 7,
    wire: join(zeros, hex('ffdc0005000008ffd9')) },
  { ...zeroCase, name: 'marker fill then DNL32', markerLength: 8, fill: 1,
    wire: join(zeros, hex('ffffdc000600000008ffd9')) },
  { ...zeroCase, name: 'late LSE4 with known X', markerLength: 10, marker: 248,
    wire: join(zeros, hex('fff80008040200080001ffd9')) },
  { name: 'sampled ILV1 edge MCU', width: 5, height: 5, bits: 8, wire: sampled,
    samples: planes.flat(), delivered: sampledDelivered, markerOffset: 63, markerLength: 6 },
  { name: 'first scan uses a smaller component', width: 5, height: 5, bits: 8, wire: smallerFirst,
    samples: planes.flat(), delivered: [...planes[1], ...planes[0], ...planes[2]], markerOffset: 39, markerLength: 6 },
];
const normalize = item => {
  const head = Buffer.from(item.wire.subarray(0, item.markerOffset));
  head.writeUInt16BE(item.height, 7);
  return join(head, item.wire.subarray(item.markerOffset + item.markerLength + (item.fill ?? 0)));
};
const redefined = [[oneCase, 2], [twoCase, 1]].map(([item, provisionalHeight]) => {
  const wire = Buffer.from(item.wire);
  wire.writeUInt16BE(provisionalHeight, 7);
  return { ...item, provisionalHeight, wire };
});
const oracle = await createOracle();
for (const item of cases.slice(0, 7)) {
  assert.deepEqual([...oracle.decode(normalize(item)).pixels], item.samples, item.name);
}
oracle.close();

function checkMarkers(structure, item) {
  const marker = structure.markers.find(m =>
    m.code === (item.marker ?? 220) && m.offset === item.markerOffset + (item.fill ?? 0));
  assert.equal(marker?.length, item.markerLength, item.name);
  assert.equal(structure.scans[0].endOffset, item.markerOffset, item.name);
  assert.equal(structure.eoiOffset, item.wire.length - 2);
}

const keyBytes = new Map([
  ['InvalidData', join(zeros, hex('ffdc00040009ffd9'))],
  ['Truncated', join(zeros, hex('ffdc00050000'))],
  ['ResourceLimit', join(zeros, hex('ffdc000600010000ffd9'))],
  ['TrailingData', join(one, hex('00'))],
]);
for (const backend of ['js', 'wasm-gc']) {
  const core = await loadCore({ backend });
  for (const item of cases) {
    for (const chunk of chunks) {
      const capacities = { inputChunkSize: chunk, outputChunkSize: chunk };
      const decoded = await decodePlanarImage(core, item.wire, capacities);
      assert.equal(decoded.frame.height, item.height);
      assert.equal(decoded.stats.inputConsumed, item.wire.length);
      assert.equal(decoded.stats.outputProduced, item.samples.length);
      assert.equal(decoded.stats.firstRowInputConsumed, item.markerOffset + item.markerLength + (item.fill ?? 0));
      assert.deepEqual([...decoded.samples], item.samples, item.name);
      if (item.name === 'sampled ILV1 edge MCU') assert.equal(decoded.stats.rows, 11);
      checkMarkers(decoded.structure, item);
      if (item.encode) {
        const frame = { width: item.width, height: item.height, bits: item.bits, near: 0,
          ...(item.components ? { components: item.components } : {}) };
        const encoded = await encodePlanarImage(core, frame, Uint16Array.from(item.samples),
          { ...capacities, deferHeight: true });
        assert.deepEqual(Buffer.from(encoded.bytes), item.wire);
      }
    }
  }
  for (const [code, wire] of keyBytes) {
    let at = 0;
    await assert.rejects(decodeStream(core, {
      inputChunkSize: 1,
      read() { return at < wire.length ? wire.subarray(at, ++at) : null; },
      onRow() {},
    }), { code });
  }
  for (const item of redefined) {
    for (const inputChunkSize of chunks) {
      const actual = await decodePlanarImage(core, item.wire, { allowHeightRedefinition: true, inputChunkSize });
      assert.equal(actual.frame.height, item.height);
      assert.equal(actual.stats.inputConsumed, item.wire.length);
      assert.equal(actual.stats.firstRowInputConsumed, item.markerOffset + item.markerLength);
      assert.deepEqual([...actual.samples], item.samples);
    }
  }
  const ordinary = await decodePlanarImage(core, normalize(oneCase), { allowHeightRedefinition: true, inputChunkSize: 1 });
  assert.equal(ordinary.frame.height, oneCase.height);
  assert.deepEqual([...ordinary.samples], oneCase.samples);
}

if (values['native-exe']) {
  const distro = values['native-wsl'];
  const prefix = distro ? ['--distribution', distro, '--exec'] : [];
  const absolute = resolve(values['native-exe']);
  let command = absolute;
  if (distro) {
    const converted = spawnSync('wsl.exe', [...prefix, 'wslpath', '-a', '-u', absolute], { encoding: 'utf8' });
    assert.equal(converted.status, 0, converted.stderr);
    prefix.push(converted.stdout.trim());
    command = 'wsl.exe';
  }
  const launch = (args, input) => {
    const result = spawnSync(command, [...prefix, ...args.map(String)], { input, timeout: 45000 });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr.toString());
    return result.stdout;
  };
  for (const item of cases) {
    for (const chunk of chunks) {
      const output = launch(['decode', '-', '-', 'raw-le', chunk], item.wire);
      assert.deepEqual([...output], item.delivered ?? item.samples, item.name);
      if (item.encode) {
        const coded = launch(['encode-planar', item.width, item.height, item.bits, item.components?.length ?? 1,
          0, '-', '-', 'raw-le', chunk, '--dnl'], Buffer.from(item.samples));
        assert.deepEqual(coded, item.wire);
      }
    }
    const report = JSON.parse(launch(['inspect', '-', 7, '--json'], item.wire));
    assert.equal(report.height, item.height);
    assert.equal(report.inputBytes, item.wire.length);
    assert.equal(report.firstRowInputConsumed, item.markerOffset + item.markerLength + (item.fill ?? 0));
    assert.ok(report.deferredScanPeakBytes >= item.markerLength);
    checkMarkers(report, item);
  }
  for (const item of redefined) {
    for (const chunk of chunks) {
      const output = launch(['decode', '-', '-', 'raw-le', chunk, '--allow-height-redefinition'], item.wire);
      assert.deepEqual([...output], item.samples);
    }
    const parsed = JSON.parse(launch(['inspect', '-', 7, '--json', '--allow-height-redefinition'], item.wire));
    assert.equal(parsed.height, item.height);
    assert.equal(parsed.firstRowInputConsumed, item.markerOffset + item.markerLength);
    checkMarkers(parsed, item);
  }
}

console.log(JSON.stringify({
  status: 'passed',
  backends: values['native-exe'] ? ['js', 'wasm-gc', 'native'] : ['js', 'wasm-gc'],
  chunks,
  independentReference: 'CharLS Wasm 0.10.0 on normalized Wt=0 scans. Sampled entropy from the official-E.2-7/8-calibrated Python reference.',
  deferredBufferCapBytes: 32 * 1024 * 1024,
  redefined: redefined.map(item => ({ provisionalHeight: item.provisionalHeight, height: item.height, sha256: hash(item.wire) })),
  cases: cases.map(item => ({ name: item.name, height: item.height, samples: item.samples.length,
    markerOffset: item.markerOffset + (item.fill ?? 0), markerLength: item.markerLength, sha256: hash(item.wire), encoded: !!item.encode })),
}));
